// SPDX-License-Identifier: Apache-2.0
// T009: profile resolution and the startup guard (R-12, FR-022, C-001).
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, resolveProfile, type Env } from '../../../src/config/config.js';
import {
  StartupRefusedError,
  assertStartupAllowed,
  startupRefusalReasons,
} from '../../../src/config/startupGuard.js';

const key = (): string => randomBytes(32).toString('base64');

/** A complete production configuration that the guard accepts. */
function productionEnv(overrides: Env = {}): Env {
  return {
    AEN_ENVIRONMENT_PROFILE: 'production',
    DATABASE_URL: 'postgres://placeholder@127.0.0.1:5432/registry',
    AEN_AUTH_ISSUER_ALLOWLIST: 'https://issuer.placeholder.invalid',
    AEN_AUTH_AUDIENCE: 'aen-registry',
    AEN_AUTH_JWKS_URL: 'https://issuer.placeholder.invalid/jwks',
    AEN_REPLAY_SECRET_KEYS: `k1:${key()}`,
    AEN_REPLAY_SECRET_ACTIVE_KEY_ID: 'k1',
    AEN_CURSOR_SIGNING_KEY: key(),
    ...overrides,
  };
}

describe('resolveProfile', () => {
  it('resolves known profiles case-insensitively', () => {
    expect(resolveProfile('production')).toBe('production');
    expect(resolveProfile(' Staging ')).toBe('staging');
    expect(resolveProfile('LOCAL')).toBe('local');
    expect(resolveProfile('test')).toBe('test');
  });

  it('treats a missing or unknown profile as production', () => {
    expect(resolveProfile(undefined)).toBe('production');
    expect(resolveProfile('')).toBe('production');
    expect(resolveProfile('dev')).toBe('production');
    expect(resolveProfile('prod')).toBe('production');
  });
});

describe('loadConfig', () => {
  it('defaults every local-only switch to disabled', () => {
    const config = loadConfig({});
    expect(config.profile).toBe('production');
    expect(config.localDevelopmentEnabled).toBe(false);
    expect(config.mockPrincipalEnabled).toBe(false);
    expect(config.simulatedDnsEnabled).toBe(false);
  });

  it('rejects ambiguous boolean values instead of guessing', () => {
    expect(() => loadConfig({ AEN_LOCAL_DEVELOPMENT_ENABLED: 'yes' })).toThrow(ConfigError);
    expect(() => loadConfig({ AEN_DNS_SIMULATED_ENABLED: '1' })).toThrow(ConfigError);
  });

  it('parses replay-secret keys and requires the active key to exist', () => {
    const config = loadConfig(
      productionEnv({
        AEN_REPLAY_SECRET_KEYS: `old:${key()},new:${key()}`,
        AEN_REPLAY_SECRET_ACTIVE_KEY_ID: 'new',
      }),
    );
    expect(config.replaySecret?.activeKeyId).toBe('new');
    expect([...(config.replaySecret?.keys.keys() ?? [])]).toEqual(['old', 'new']);
    expect(() => loadConfig(productionEnv({ AEN_REPLAY_SECRET_ACTIVE_KEY_ID: 'missing' }))).toThrow(
      ConfigError,
    );
    expect(() => loadConfig(productionEnv({ AEN_REPLAY_SECRET_KEYS: 'k1:dG9vLXNob3J0' }))).toThrow(
      ConfigError,
    );
  });
});

describe('startup guard', () => {
  it('allows a complete production configuration', () => {
    expect(startupRefusalReasons(loadConfig(productionEnv()))).toEqual([]);
    expect(() => assertStartupAllowed(loadConfig(productionEnv()))).not.toThrow();
  });

  for (const profile of ['production', 'staging']) {
    for (const flag of [
      'AEN_LOCAL_DEVELOPMENT_ENABLED',
      'AEN_AUTH_MOCK_PRINCIPAL_ENABLED',
      'AEN_DNS_SIMULATED_ENABLED',
    ]) {
      it(`refuses ${profile} with ${flag}=true`, () => {
        const config = loadConfig(
          productionEnv({ AEN_ENVIRONMENT_PROFILE: profile, [flag]: 'true' }),
        );
        expect(() => assertStartupAllowed(config)).toThrow(StartupRefusedError);
      });
    }
  }

  it('refuses a missing profile with local mode enabled (missing means production)', () => {
    const config = loadConfig(
      productionEnv({ AEN_ENVIRONMENT_PROFILE: undefined, AEN_LOCAL_DEVELOPMENT_ENABLED: 'true' }),
    );
    expect(config.profile).toBe('production');
    expect(() => assertStartupAllowed(config)).toThrow(StartupRefusedError);
  });

  it('refuses production without secrets or identity configuration', () => {
    const reasons = startupRefusalReasons(loadConfig({ AEN_ENVIRONMENT_PROFILE: 'production' }));
    expect(reasons).toEqual(
      expect.arrayContaining([
        'no OIDC issuer allowlist is configured',
        'no replay-secret encryption key is configured',
        'no cursor signing key is configured',
        'no database URL is configured',
      ]),
    );
  });

  it('allows local and test profiles with the local-only switches enabled', () => {
    for (const profile of ['local', 'test']) {
      const config = loadConfig({
        AEN_ENVIRONMENT_PROFILE: profile,
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
        AEN_AUTH_MOCK_PRINCIPAL_ENABLED: 'true',
        AEN_DNS_SIMULATED_ENABLED: 'true',
      });
      expect(() => assertStartupAllowed(config)).not.toThrow();
    }
  });
});

describe('simulated sign-in stays on loopback (D-068)', () => {
  const local = (overrides: Env) =>
    loadConfig({
      AEN_ENVIRONMENT_PROFILE: 'local',
      AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
      AEN_AUTH_MOCK_PRINCIPAL_ENABLED: 'true',
      ...overrides,
    });

  it.each(['127.0.0.1', '::1', 'localhost'])('allows %s', (host) => {
    expect(startupRefusalReasons(local({ AEN_HTTP_HOST: host }))).toEqual([]);
  });

  it.each(['0.0.0.0', '::', '192.168.1.10', '127.evil.example'])('refuses %s', (host) => {
    expect(() => assertStartupAllowed(local({ AEN_HTTP_HOST: host }))).toThrow(/loopback/);
  });

  it('requires signing keys unless the old behaviour is asked for', () => {
    expect(loadConfig({}).agentSigningKeys).toBe('required');
    expect(loadConfig({ AEN_AGENT_SIGNING_KEYS: 'optional' }).agentSigningKeys).toBe('optional');
  });

  it('trusts no proxy by default and refuses a bad entry', () => {
    expect(loadConfig({}).trustedProxies).toEqual([]);
    expect(() => loadConfig({ AEN_TRUSTED_PROXIES: '0.0.0.0/0' })).toThrow(ConfigError);
  });
});
