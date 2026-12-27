// SPDX-License-Identifier: Apache-2.0
// The files of one independently run agent: a settings file (read only), and a data directory holding
// its registration, replay nonces and, when the application chooses the file store, its private key. Also the register, verify, status and deactivate commands, so
// that an application contains only its own behaviour.
import { resolveProfile, isProductionLike } from '@aen/protocol/profile';
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { createEgress, type Egress } from './egress.js';
import type { NetworkProfile } from './endpoint.js';
import { ConfigError, Secret } from './errors.js';
import { requireOwnerOrRoot } from './fileOwner.js';
import {
  agentStatus,
  deactivate,
  register,
  requestVerification,
  type Registration,
  type RegistryAccess,
} from './identity.js';
import type { KeyStore } from './keyStore.js';
import { receiverLimitsFrom, type ReceiverLimits } from './receiver/limits.js';
import { createSourceResolver } from './receiver/sourceAddress.js';
import { readRegistrationFile, writeRegistrationFile } from './registrationFile.js';
import { RegistryClient } from './registryClient.js';

export interface AgentHome extends NetworkProfile {
  readonly registryUrl: string;
  readonly origin: string;
  readonly host: string;
  readonly port: number;
  readonly name: string;
  readonly description: string;
  readonly ownerCredential: Secret;
  readonly dataDir: string;
  /** Chosen by the application (D-067). */
  readonly keyStore: KeyStore;
  readonly noncePath: string;
  readonly registrationPath: string;
  readonly egress: Egress;
  readonly registry: RegistryClient;
  /** Pass to `createSeller`. */
  readonly receiverLimits: ReceiverLimits;
  /**
   * Pass to `createSeller`. The addresses or CIDR ranges of your own reverse proxy
   * (`AEN_TRUSTED_PROXIES`, comma separated). Empty trusts no forwarding header.
   */
  readonly trustedProxies: readonly string[];
}

export interface AgentHomeOptions {
  /**
   * Where the private key lives, given `<data directory>/keys`. Pass `fileKeyStore` for an unencrypted
   * owner-only file, or a function returning your own store.
   */
  readonly keyStore: (directory: string) => KeyStore;
}

/** Reads a `KEY=value` settings file. A missing profile means production (strict rules). */
export function loadAgentHome(file: string, options: AgentHomeOptions): AgentHome {
  let text: string;
  let mode: number;
  let owner: number;
  try {
    ({ mode, uid: owner } = statSync(file));
    text = readFileSync(file, 'utf8');
  } catch {
    throw new ConfigError(`Cannot read the settings file ${file}. Copy .env.example to it`);
  }
  const values = parseEnv(text) as Record<string, string | undefined>;
  const required = (name: string): string => {
    const value = values[name]?.trim();
    if (value === undefined || value === '')
      throw new ConfigError(`${name} is required in ${file}`);
    if (value.startsWith('<')) throw new ConfigError(`${name} still holds a <placeholder> value`);
    return value;
  };
  const credential = required('AEN_OWNER_CREDENTIAL');
  requireOwnerOrRoot(file, owner);
  if ((mode & 0o077) !== 0)
    throw new ConfigError(`${file} holds a credential and must be owner-only (chmod 600)`);
  const profile = resolveProfile(values['AEN_ENVIRONMENT_PROFILE']);
  const localDevelopmentEnabled =
    values['AEN_LOCAL_DEVELOPMENT_ENABLED'] === 'true' && !isProductionLike(profile);
  const registryUrl = required('AEN_REGISTRY_URL').replace(/\/+$/, '');
  const origin = required('AEN_AGENT_ORIGIN');
  for (const [name, url] of [
    ['AEN_REGISTRY_URL', registryUrl],
    ['AEN_AGENT_ORIGIN', origin],
  ] as const)
    if (!localDevelopmentEnabled && !url.startsWith('https://'))
      throw new ConfigError(`${name} must use https outside local development`);
  const port = Number(required('AEN_HTTP_PORT'));
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new ConfigError('AEN_HTTP_PORT must be a port number');
  const dataDir = path.resolve(path.dirname(file), values['AEN_AGENT_DATA_DIR']?.trim() || 'data');
  const trustedProxies = (values['AEN_TRUSTED_PROXIES'] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  createSourceResolver(trustedProxies); // refuses a bad entry at startup
  const egress = createEgress({ profile, localDevelopmentEnabled });
  return {
    profile,
    localDevelopmentEnabled,
    registryUrl,
    origin,
    host: values['AEN_HTTP_HOST']?.trim() || '127.0.0.1',
    port,
    name: required('AEN_AGENT_NAME'),
    description: required('AEN_AGENT_DESCRIPTION'),
    ownerCredential: new Secret(credential),
    dataDir,
    keyStore: options.keyStore(path.join(dataDir, 'keys')),
    noncePath: path.join(dataDir, 'nonces.sqlite'),
    registrationPath: path.join(dataDir, 'registration.json'),
    egress,
    registry: new RegistryClient({ baseUrl: registryUrl, egress }),
    receiverLimits: receiverLimitsFrom((key) => values[key]),
    trustedProxies,
  };
}

export const readRegistration = (home: AgentHome): Registration | undefined =>
  readRegistrationFile(home.registrationPath);

function requireRegistration(home: AgentHome): Registration {
  const registration = readRegistration(home);
  if (registration === undefined) throw new ConfigError('Register this agent first');
  return registration;
}

/** The registration with the signer for it. Never creates a key. */
export async function agentCredentials(home: AgentHome) {
  const { agentId, keyId } = requireRegistration(home);
  const signer = await home.keyStore.load();
  if (signer === undefined)
    throw new ConfigError(
      'The signing key of this agent is missing. Restore it, or deactivate and register a new agent',
    );
  return { agentId, keyId, signer };
}

/** One registration at a time: the lock file is removed afterwards, or by hand after a crash. */
async function registerOnce(home: AgentHome, access: RegistryAccess): Promise<Registration> {
  mkdirSync(home.dataDir, { recursive: true, mode: 0o700 });
  const lock = path.join(home.dataDir, 'register.lock');
  try {
    closeSync(openSync(lock, 'wx', 0o600));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EEXIST') throw new ConfigError(`Cannot create ${lock} (${String(code)})`);
    throw new ConfigError(
      `Another registration is running, or one was interrupted. If no register process is running, delete ${lock} and try again`,
    );
  }
  try {
    if (readRegistration(home) !== undefined)
      throw new ConfigError(
        `Already registered (${home.registrationPath}). To register a new agent, deactivate this one and delete ${home.dataDir}`,
      );
    const signer = await home.keyStore.createIfAbsent();
    const registration = await register(access, { origin: home.origin, signer });
    try {
      writeRegistrationFile(home.registrationPath, registration);
    } catch {
      throw new ConfigError(
        `Registered as ${registration.agentId}, but ${home.registrationPath} could not be written. Deactivate that agent before trying again`,
      );
    }
    return registration;
  } finally {
    unlinkSync(lock);
  }
}

export const LIFECYCLE_COMMANDS = ['register', 'verify', 'status', 'deactivate'] as const;

/**
 * Runs `register`, `verify`, `status` or `deactivate --yes`. Returns false for any other command, so the
 * application can handle its own.
 */
export async function runLifecycleCommand(
  home: AgentHome,
  argv: readonly string[],
  say: (line: string) => void,
): Promise<boolean> {
  const [command, ...rest] = argv;
  const access = {
    registryUrl: home.registryUrl,
    egress: home.egress,
    ownerCredential: home.ownerCredential,
  };
  if (command === 'register') {
    const registration = await registerOnce(home, access);
    say(`Registered: Agent ID ${registration.agentId} (pending verification)`);
    say(`Publish this DNS TXT record, start serving, then run verify:`);
    say(`${registration.recordName} TXT "${registration.recordValue}"`);
    return true;
  }
  if (command === 'verify') {
    const { agentId } = requireRegistration(home);
    const outcome = await requestVerification(access, agentId);
    if (outcome.result !== 'ACTIVE')
      throw new ConfigError(
        `Verification ${outcome.result}${outcome.code === undefined ? '' : `: ${outcome.code}`}. Is the agent serving, and the DNS record published?`,
      );
    say(`ACTIVE: Agent ID ${agentId}`);
    return true;
  }
  if (command === 'status') {
    const { agentId } = requireRegistration(home);
    say(JSON.stringify(await agentStatus({ ...home, ...access }, agentId), null, 2));
    return true;
  }
  if (command === 'deactivate') {
    const { agentId } = requireRegistration(home);
    if (!rest.includes('--yes'))
      throw new ConfigError(
        `Deactivation is permanent and revokes the signing key. Confirm with: deactivate --yes`,
      );
    await deactivate(access, agentId);
    say(`Deactivated ${agentId}. Its signing key is revoked.`);
    return true;
  }
  return false;
}
