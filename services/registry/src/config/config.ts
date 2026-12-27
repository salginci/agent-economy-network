// SPDX-License-Identifier: Apache-2.0
// Typed configuration loading (T010; R-12, D-017).
// Key names follow the R-12 proposal (plan.md OI-3) and may still change. Every local-only switch
// defaults to disabled. Secrets (replay-secret keys, cursor key) come from the environment or a
// secret store, never from the database or source control.

import {
  ENVIRONMENT_PROFILES,
  isProductionLike,
  resolveProfile,
  type EnvironmentProfile,
} from '@aen/protocol/profile';
import { createSourceResolver } from '@aen/protocol/sourceAddress';
export { ENVIRONMENT_PROFILES, isProductionLike, resolveProfile, type EnvironmentProfile };
export class ConfigError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface AuthConfig {
  readonly issuers: readonly string[];
  readonly audience: string | undefined;
  readonly jwksUrl: string | undefined;
}

export interface ReplaySecretKeyConfig {
  readonly activeKeyId: string;
  readonly keys: ReadonlyMap<string, Buffer>;
}

export interface RegistryConfig {
  readonly profile: EnvironmentProfile;
  readonly localDevelopmentEnabled: boolean;
  readonly mockPrincipalEnabled: boolean;
  readonly simulatedDnsEnabled: boolean;
  readonly databaseUrl: string | undefined;
  readonly http: { readonly host: string; readonly port: number };
  readonly logLevel: string;
  readonly auth: AuthConfig;
  readonly replaySecret: ReplaySecretKeyConfig | undefined;
  readonly cursorSigningKey: Buffer | undefined;
  /** AEN_AGENT_SIGNING_KEYS (D-064). */
  readonly agentSigningKeys: 'optional' | 'required';
  /** AEN_TRUSTED_PROXIES: proxies whose X-Forwarded-For names the client. Default none. */
  readonly trustedProxies?: readonly string[];
  /** AEN_REGISTRY_PUBLIC_URL: this Registry's own origin, named in key proofs. */
  readonly publicOrigin: string | undefined;
}

export type Env = Readonly<Record<string, string | undefined>>;

function parseBoolean(env: Env, name: string): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return false;
  const value = raw.trim().toLowerCase();
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new ConfigError(`${name} must be "true" or "false"`);
}

function parseKey(name: string, raw: string): Buffer {
  const key = Buffer.from(raw.trim(), 'base64');
  if (key.length !== 32) throw new ConfigError(`${name} must be a base64-encoded 256-bit key`);
  return key;
}

function parseReplaySecretKeys(env: Env): ReplaySecretKeyConfig | undefined {
  const rawKeys = env['AEN_REPLAY_SECRET_KEYS'];
  const activeKeyId = env['AEN_REPLAY_SECRET_ACTIVE_KEY_ID']?.trim();
  if (rawKeys === undefined || rawKeys.trim() === '') {
    if (activeKeyId) throw new ConfigError('AEN_REPLAY_SECRET_ACTIVE_KEY_ID set without keys');
    return undefined;
  }
  const keys = new Map<string, Buffer>();
  for (const entry of rawKeys.split(',')) {
    const separator = entry.indexOf(':');
    if (separator <= 0)
      throw new ConfigError('AEN_REPLAY_SECRET_KEYS entries must be keyId:base64Key');
    const id = entry.slice(0, separator).trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(id)) throw new ConfigError('Invalid replay-secret key id');
    if (keys.has(id)) throw new ConfigError('Duplicate replay-secret key id');
    keys.set(id, parseKey('AEN_REPLAY_SECRET_KEYS', entry.slice(separator + 1)));
  }
  if (!activeKeyId || !keys.has(activeKeyId)) {
    throw new ConfigError(
      'AEN_REPLAY_SECRET_ACTIVE_KEY_ID must name one of AEN_REPLAY_SECRET_KEYS',
    );
  }
  return { activeKeyId, keys };
}

function parseSigningKeys(env: Env): 'optional' | 'required' {
  const value = env['AEN_AGENT_SIGNING_KEYS']?.trim() || 'required';
  if (value !== 'optional' && value !== 'required')
    throw new ConfigError('AEN_AGENT_SIGNING_KEYS must be "optional" or "required"');
  return value;
}

/** An origin only: https, or (local and test profiles only) http to loopback. */
function parsePublicOrigin(env: Env, profile: EnvironmentProfile): string | undefined {
  const raw = env['AEN_REGISTRY_PUBLIC_URL']?.trim();
  if (raw === undefined || raw === '') return undefined;
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  const loopback =
    !isProductionLike(profile) &&
    url !== undefined &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    url === undefined ||
    !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) ||
    url.href !== `${url.origin}/`
  )
    throw new ConfigError(
      'AEN_REGISTRY_PUBLIC_URL must be an https origin (http://localhost is allowed only in the local and test profiles)',
    );
  return url.origin;
}

function parseTrustedProxies(env: Env): string[] {
  const list = (env['AEN_TRUSTED_PROXIES'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  try {
    createSourceResolver(list);
  } catch (error) {
    throw new ConfigError(`AEN_TRUSTED_PROXIES: ${(error as Error).message}`);
  }
  return list;
}

function parsePort(env: Env): number {
  const raw = env['AEN_HTTP_PORT'] ?? '8080';
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError('AEN_HTTP_PORT must be an integer between 1 and 65535');
  }
  return port;
}

/**
 * Loads configuration from environment variables. It does not decide whether startup is allowed;
 * that is the startup guard's job (startupGuard.ts), which must run immediately afterwards.
 */
export function loadConfig(env: Env): RegistryConfig {
  const cursorRaw = env['AEN_CURSOR_SIGNING_KEY'];
  const issuers = (env['AEN_AUTH_ISSUER_ALLOWLIST'] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const agentSigningKeys = parseSigningKeys(env);
  const profile = resolveProfile(env['AEN_ENVIRONMENT_PROFILE']);
  const publicOrigin = parsePublicOrigin(env, profile);
  // Only an explicit setting fails here: the worker needs no public URL. The API checks the default.
  if (env['AEN_AGENT_SIGNING_KEYS']?.trim() === 'required' && publicOrigin === undefined)
    throw new ConfigError('AEN_REGISTRY_PUBLIC_URL is required when signing keys are required');
  return {
    agentSigningKeys,
    publicOrigin,
    trustedProxies: parseTrustedProxies(env),
    profile,
    localDevelopmentEnabled: parseBoolean(env, 'AEN_LOCAL_DEVELOPMENT_ENABLED'),
    mockPrincipalEnabled: parseBoolean(env, 'AEN_AUTH_MOCK_PRINCIPAL_ENABLED'),
    simulatedDnsEnabled: parseBoolean(env, 'AEN_DNS_SIMULATED_ENABLED'),
    databaseUrl: env['DATABASE_URL']?.trim() || undefined,
    http: { host: env['AEN_HTTP_HOST']?.trim() || '127.0.0.1', port: parsePort(env) },
    logLevel: env['AEN_LOG_LEVEL']?.trim() || 'info',
    auth: {
      issuers,
      audience: env['AEN_AUTH_AUDIENCE']?.trim() || undefined,
      jwksUrl: env['AEN_AUTH_JWKS_URL']?.trim() || undefined,
    },
    replaySecret: parseReplaySecretKeys(env),
    cursorSigningKey:
      cursorRaw === undefined || cursorRaw.trim() === ''
        ? undefined
        : parseKey('AEN_CURSOR_SIGNING_KEY', cursorRaw),
  };
}
