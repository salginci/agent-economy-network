// SPDX-License-Identifier: Apache-2.0
// Per-process configuration (Feature 002 T012; D-043, D-044, FR-013, plan.md §5).
// - Every process and command takes `--config <file>`, parsed with Node's built-in util.parseEnv.
//   There is no configuration dependency.
// - Process-specific (P) keys are read only from that file. If one is also exported in the shell,
//   the process refuses to start and names the key, never its value.
// - Shared (S) keys may come from the file or the shell; conflicting values are refused.
// - Keys that do not belong to the process are refused, so retired names are never silently used.
// - A file holding AEN_OWNER_CREDENTIAL must have mode 0600.
// - Feature 001 startup-guard rules: a missing or unknown profile means production. Production-like
//   profiles refuse local development and every http:// URL or origin. Plain HTTP is allowed only
//   to loopback hosts, and only in an enabled local or test profile.
import { readFileSync, statSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import path from 'node:path';
import { parseEnv } from 'node:util';
import {
  isProductionLike,
  resolveProfile,
  type EnvironmentProfile,
} from '@aen/registry/config/config';
import { normalizeOrigin } from '@aen/registry/origin/normalize';
import { ConfigError, Secret } from '@aen/agent-sdk/errors';
import {
  LIMITS,
  parseLimit,
  receiverLimitsFrom,
  type ReceiverLimits,
} from '@aen/agent-sdk/receiver/limits';
import { createSourceResolver } from '@aen/agent-sdk/receiver/sourceAddress';

export { ConfigError, Secret };

export type ProcessKind = 'market' | 'personal' | 'catalog' | 'register';
export type Env = Readonly<Record<string, string | undefined>>;

const S_COMMON = [
  'AEN_ENVIRONMENT_PROFILE',
  'AEN_LOCAL_DEVELOPMENT_ENABLED',
  'AEN_REGISTRY_URL',
  'AEN_LOG_LEVEL',
] as const;
const P_AGENT = [
  'AEN_HTTP_HOST',
  'AEN_HTTP_PORT',
  'AEN_AGENT_ID',
  'AEN_AGENT_ORIGIN',
  'AEN_AGENT_STORE_PATH',
  'AEN_AGENT_NAME',
  'AEN_AGENT_DESCRIPTION',
  'AEN_AGENT_VERSION',
] as const;

/** Shared (S) keys per process (plan.md §5). */
export const SHARED_KEYS: Readonly<Record<ProcessKind, readonly string[]>> = {
  market: S_COMMON,
  personal: S_COMMON,
  // Owner command: register an agent with a signing key.
  register: S_COMMON,
  // The catalog CLI talks only to its Market Agent; it needs the profile for the egress guard.
  catalog: ['AEN_ENVIRONMENT_PROFILE', 'AEN_LOCAL_DEVELOPMENT_ENABLED', 'AEN_LOG_LEVEL'],
};

/** Process-specific (P) keys per process (plan.md §5). */
export const PROCESS_KEYS: Readonly<Record<ProcessKind, readonly string[]>> = {
  market: [
    ...P_AGENT,
    'AEN_EXPIRY_SWEEP_INTERVAL_SECONDS',
    'AEN_TRUSTED_PROXIES',
    LIMITS.maxCachedCallers.env,
    LIMITS.cacheIdleSeconds.env,
    LIMITS.maxSourceAddresses.env,
    LIMITS.logRecordsPerMinute.env,
  ],
  personal: [
    ...P_AGENT,
    LIMITS.logRecordsPerMinute.env,
    'AEN_OWNER_CREDENTIAL',
    'AEN_AGENT_SIGNING_KEY_PATH',
    'AEN_AGENT_SIGNING_KEY_ID',
  ],
  register: ['AEN_AGENT_ORIGIN', 'AEN_AGENT_SIGNING_KEY_PATH', 'AEN_OWNER_CREDENTIAL'],
  catalog: ['AEN_MARKET_AGENT_URL', 'AEN_OWNER_CREDENTIAL'],
};

const DEFAULT_PORTS: Readonly<Record<ProcessKind, number>> = {
  market: 8081,
  personal: 8082,
  catalog: 0,
  register: 0,
};

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface BaseConfig {
  readonly kind: ProcessKind;
  readonly configPath: string;
  readonly profile: EnvironmentProfile;
  readonly localDevelopmentEnabled: boolean;
  readonly logLevel: LogLevel;
}

interface ServiceUrls {
  readonly registryUrl: string;
}

interface Listener {
  readonly httpHost: string;
  readonly httpPort: number;
}

export interface AgentIdentityConfig extends BaseConfig, ServiceUrls, Listener {
  readonly agentId: string;
  /** Canonical origin (Feature 001 normalization). */
  readonly agentOrigin: string;
  /** Absolute path; a relative value is resolved against the config file's directory. */
  readonly storePath: string;
  readonly agentName: string;
  readonly agentDescription: string;
  readonly agentVersion: string;
  /** Senders only: the private key file and the key ID the Registry assigned. */
  readonly signingKeyPath?: string;
  readonly signingKeyId?: string;
  /** HTTP request log records per minute (D-066). */
  readonly httpLogRecordsPerMinute?: number;
}

export interface RegisterConfig extends BaseConfig, ServiceUrls {
  readonly agentOrigin: string;
  readonly signingKeyPath: string;
  readonly ownerCredential: Secret;
}
export interface MarketConfig extends AgentIdentityConfig {
  /** CIDR ranges whose X-Forwarded-For is believed (D-065). Empty: the socket address is used. */
  readonly trustedProxies?: readonly string[];
  /** Receiver resource limits (D-066). */
  readonly receiverLimits?: ReceiverLimits;
  readonly expirySweepIntervalSeconds: number;
}
export interface PersonalConfig extends AgentIdentityConfig {
  /** Required by `negotiate`; optional for `serve`, `limits` and `events`. */
  readonly ownerCredential: Secret | undefined;
}
export interface CatalogConfig extends BaseConfig {
  readonly marketAgentUrl: string;
  readonly ownerCredential: Secret;
}

export interface ConfigByKind {
  register: RegisterConfig;
  market: MarketConfig;
  personal: PersonalConfig;
  catalog: CatalogConfig;
}

export interface LoadOptions {
  /** Command-line arguments (without node and script). Must contain `--config <file>`. */
  readonly argv: readonly string[];
  /** The process environment (shell). Defaults to process.env. */
  readonly shellEnv?: Env;
}

/** Extracts `--config <file>` (or `--config=<file>`) and returns the other arguments. */
export function parseConfigArgument(argv: readonly string[]): {
  configPath: string;
  rest: string[];
} {
  const rest: string[] = [];
  let configPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (arg === '--config') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new ConfigError('--config requires a file path', 2);
      }
      configPath = value;
      i++;
    } else if (arg.startsWith('--config=')) {
      configPath = arg.slice('--config='.length);
    } else {
      rest.push(arg);
    }
  }
  if (configPath === undefined || configPath === '') {
    throw new ConfigError('--config <file> is required (D-043)', 2);
  }
  return { configPath, rest };
}

function readConfigFile(configPath: string): Record<string, string> {
  let text: string;
  let mode: number;
  try {
    mode = statSync(configPath).mode;
    text = readFileSync(configPath, 'utf8');
  } catch {
    throw new ConfigError('The --config file cannot be read');
  }
  const parsed = parseEnv(text) as Record<string, string>;
  if (parsed['AEN_OWNER_CREDENTIAL'] !== undefined && (mode & 0o777) !== 0o600) {
    throw new ConfigError(
      'A config file containing AEN_OWNER_CREDENTIAL must have mode 0600 (chmod 600 <file>)',
    );
  }
  return parsed;
}

class Reader {
  public constructor(
    private readonly kind: ProcessKind,
    private readonly file: Record<string, string>,
    private readonly shell: Env,
  ) {}

  public value(key: string): string | undefined {
    const value = this.lookup(key);
    if (value !== undefined && /^<.*>$/.test(value.trim()))
      throw new ConfigError(
        `${key} still holds the <placeholder> from the example file; replace it`,
      );
    return value;
  }

  private lookup(key: string): string | undefined {
    const isShared = SHARED_KEYS[this.kind].includes(key);
    const fromFile = this.file[key];
    if (!isShared) return fromFile;
    const fromShell = this.shell[key];
    if (fromFile !== undefined && fromShell !== undefined && fromFile !== fromShell) {
      throw new ConfigError(
        `${key} is set in both the shell and the config file with different values`,
      );
    }
    return fromFile ?? fromShell;
  }

  public required(key: string): string {
    const v = this.value(key)?.trim();
    if (v === undefined || v === '') throw new ConfigError(`${key} is required`);
    return v;
  }
}

function parseBoolean(key: string, raw: string | undefined): boolean {
  if (raw === undefined || raw.trim() === '') return false;
  const v = raw.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new ConfigError(`${key} must be true or false`);
}

function parseInteger(
  key: string,
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim();
  if (!/^\d+$/.test(v))
    throw new ConfigError(`${key} must be an integer between ${min} and ${max}`);
  const n = Number(v);
  if (n < min || n > max)
    throw new ConfigError(`${key} must be an integer between ${min} and ${max}`);
  return n;
}

function boundedText(key: string, raw: string, max: number): string {
  if (raw.length > max) throw new ConfigError(`${key} must be at most ${max} characters`);
  return raw;
}

/**
 * Validates a configured service URL. HTTPS is always allowed. Plain HTTP only to loopback, only
 * with local development enabled in a non-production-like profile. No credentials, query or fragment.
 * Returns the URL without a trailing slash.
 */
function serviceUrl(key: string, raw: string, base: BaseConfig): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`${key} must be an absolute URL`);
  }
  if (url.username !== '' || url.password !== '' || raw.includes('#') || url.search !== '') {
    throw new ConfigError(`${key} must not contain credentials, a query or a fragment`);
  }
  if (url.protocol === 'http:') {
    const localAllowed = base.localDevelopmentEnabled && !isProductionLike(base.profile);
    if (!localAllowed || !LOOPBACK_HOSTS.has(url.hostname)) {
      throw new ConfigError(
        `${key} must use https:// (http:// is allowed only to localhost with local development enabled in a local or test profile)`,
      );
    }
  } else if (url.protocol !== 'https:') {
    throw new ConfigError(`${key} must use https://`);
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

function baseConfig(kind: ProcessKind, configPath: string, r: Reader): BaseConfig {
  const profile = resolveProfile(r.value('AEN_ENVIRONMENT_PROFILE'));
  const localDevelopmentEnabled = parseBoolean(
    'AEN_LOCAL_DEVELOPMENT_ENABLED',
    r.value('AEN_LOCAL_DEVELOPMENT_ENABLED'),
  );
  if (localDevelopmentEnabled && isProductionLike(profile)) {
    throw new ConfigError(
      'AEN_LOCAL_DEVELOPMENT_ENABLED=true is refused in production-like profiles (production, staging)',
    );
  }
  const level = (r.value('AEN_LOG_LEVEL')?.trim() || 'info').toLowerCase();
  if (!(LOG_LEVELS as readonly string[]).includes(level)) {
    throw new ConfigError(`AEN_LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`);
  }
  return { kind, configPath, profile, localDevelopmentEnabled, logLevel: level as LogLevel };
}

const isLoopbackAddress = (host: string): boolean =>
  host === 'localhost' || host === '::1' || (isIPv4(host) && host.startsWith('127.'));

/**
 * In local development the owner routes accept whatever the local Registry accepts, including its
 * SIMULATED sign-in, so they are served on loopback only (D-069).
 */
function listener(kind: ProcessKind, base: BaseConfig, r: Reader): Listener {
  const httpHost = r.value('AEN_HTTP_HOST')?.trim() || '127.0.0.1';
  if (base.localDevelopmentEnabled && !isLoopbackAddress(httpHost))
    throw new ConfigError(
      'AEN_HTTP_HOST must be a loopback address (127.0.0.1, ::1 or localhost) with local development enabled',
    );
  return {
    httpHost,
    httpPort: parseInteger(
      'AEN_HTTP_PORT',
      r.value('AEN_HTTP_PORT'),
      DEFAULT_PORTS[kind],
      1,
      65_535,
    ),
  };
}

function canonicalOrigin(base: BaseConfig, r: Reader): string {
  const origin = normalizeOrigin(r.required('AEN_AGENT_ORIGIN'), {
    localDevelopmentEnabled: base.localDevelopmentEnabled && !isProductionLike(base.profile),
  });
  if (!origin.ok)
    throw new ConfigError(`AEN_AGENT_ORIGIN is not a valid origin (${origin.reason})`);
  return origin.origin.canonicalOrigin;
}

/** A path from the config file, resolved against its directory. */
const filePath = (base: BaseConfig, value: string): string =>
  path.resolve(path.dirname(path.resolve(base.configPath)), value);

/** Comma-separated; validated at start-up, so a typing mistake never widens what is trusted. */
function parseTrustedProxies(value: string | undefined): readonly string[] {
  const list = (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  createSourceResolver(list);
  return list;
}

function agentIdentity(kind: ProcessKind, base: BaseConfig, r: Reader): AgentIdentityConfig {
  const agentId = r.required('AEN_AGENT_ID');
  if (!UUID.test(agentId))
    throw new ConfigError('AEN_AGENT_ID must be a canonical AEN Agent ID (lowercase UUID)');
  const storePath = filePath(base, r.required('AEN_AGENT_STORE_PATH'));
  return {
    ...base,
    registryUrl: serviceUrl('AEN_REGISTRY_URL', r.required('AEN_REGISTRY_URL'), base),
    ...listener(kind, base, r),
    agentId,
    agentOrigin: canonicalOrigin(base, r),
    storePath,
    agentName: boundedText('AEN_AGENT_NAME', r.required('AEN_AGENT_NAME'), 200),
    agentDescription: boundedText(
      'AEN_AGENT_DESCRIPTION',
      r.required('AEN_AGENT_DESCRIPTION'),
      1000,
    ),
    agentVersion: boundedText('AEN_AGENT_VERSION', r.required('AEN_AGENT_VERSION'), 64),
    httpLogRecordsPerMinute: parseLimit(
      'logRecordsPerMinute',
      r.value(LIMITS.logRecordsPerMinute.env),
    ),
  };
}

/** Loads and validates the configuration of one process. Throws ConfigError (never echoing values). */
export function loadConfig<K extends ProcessKind>(kind: K, options: LoadOptions): ConfigByKind[K] {
  const shell = options.shellEnv ?? process.env;
  const { configPath } = parseConfigArgument(options.argv);
  const file = readConfigFile(configPath);

  const allowed = new Set([...SHARED_KEYS[kind], ...PROCESS_KEYS[kind]]);
  for (const key of Object.keys(file)) {
    if (!allowed.has(key))
      throw new ConfigError(`${key} is not a configuration key of the ${kind} process`);
  }
  for (const key of PROCESS_KEYS[kind]) {
    if (shell[key] !== undefined) {
      throw new ConfigError(
        `${key} is process-specific and must be set only in the --config file; unset it in the shell (D-043)`,
      );
    }
  }

  const r = new Reader(kind, file, shell);
  const base = baseConfig(kind, configPath, r);
  const credential = (): Secret | undefined => {
    const v = r.value('AEN_OWNER_CREDENTIAL')?.trim();
    return v === undefined || v === '' ? undefined : new Secret(v);
  };

  switch (kind) {
    case 'market': {
      const c: MarketConfig = {
        ...agentIdentity(kind, base, r),
        trustedProxies: parseTrustedProxies(r.value('AEN_TRUSTED_PROXIES')),
        receiverLimits: receiverLimitsFrom((key) => r.value(key)),
        expirySweepIntervalSeconds: parseInteger(
          'AEN_EXPIRY_SWEEP_INTERVAL_SECONDS',
          r.value('AEN_EXPIRY_SWEEP_INTERVAL_SECONDS'),
          30,
          1,
          3600,
        ),
      };
      return c as ConfigByKind[K];
    }
    case 'personal': {
      const keyPath = r.value('AEN_AGENT_SIGNING_KEY_PATH')?.trim();
      const keyId = r.value('AEN_AGENT_SIGNING_KEY_ID')?.trim();
      if (keyId !== undefined && keyId !== '' && !UUID.test(keyId))
        throw new ConfigError('AEN_AGENT_SIGNING_KEY_ID must be the key ID the Registry assigned');
      const c: PersonalConfig = {
        ...agentIdentity(kind, base, r),
        ownerCredential: credential(),
        ...(keyPath ? { signingKeyPath: filePath(base, keyPath) } : {}),
        ...(keyId ? { signingKeyId: keyId } : {}),
      };
      return c as ConfigByKind[K];
    }
    case 'register': {
      const ownerCredential = credential();
      if (ownerCredential === undefined) throw new ConfigError('AEN_OWNER_CREDENTIAL is required');
      const c: RegisterConfig = {
        ...base,
        registryUrl: serviceUrl('AEN_REGISTRY_URL', r.required('AEN_REGISTRY_URL'), base),
        agentOrigin: canonicalOrigin(base, r),
        signingKeyPath: filePath(base, r.required('AEN_AGENT_SIGNING_KEY_PATH')),
        ownerCredential,
      };
      return c as ConfigByKind[K];
    }
    case 'catalog': {
      const ownerCredential = credential();
      if (ownerCredential === undefined) throw new ConfigError('AEN_OWNER_CREDENTIAL is required');
      const c: CatalogConfig = {
        ...base,
        marketAgentUrl: serviceUrl(
          'AEN_MARKET_AGENT_URL',
          r.required('AEN_MARKET_AGENT_URL'),
          base,
        ),
        ownerCredential,
      };
      return c as ConfigByKind[K];
    }
    default:
      throw new ConfigError('Unknown process kind', 2);
  }
}
