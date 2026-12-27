// SPDX-License-Identifier: Apache-2.0
// T091: the startup guard refuses production and staging (and a missing or unknown profile, which
// means production) whenever local mode, the mock principal or Simulated DNS is enabled, in both the
// API and the worker entry points, before any socket is opened (FR-022, R-12, D-020).
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type Env } from '../../src/config/config.js';
import {
  StartupRefusedError,
  simulationNotices,
  startupRefusalReasons,
} from '../../src/config/startupGuard.js';
import { main as apiMain } from '../../src/main.js';
import { main as workerMain } from '../../src/worker/main.js';

const key = (): string => randomBytes(32).toString('base64');

/** A configuration the guard accepts in production, so each switch is the only reason to refuse. */
function completeEnv(profile: string | undefined, extra: Env = {}): Env {
  return {
    ...(profile === undefined ? {} : { AEN_ENVIRONMENT_PROFILE: profile }),
    // Never contacted: the guard runs before any pool, socket or fetch is created.
    DATABASE_URL: 'postgres://placeholder@127.0.0.1:1/registry',
    AEN_AUTH_ISSUER_ALLOWLIST: 'https://issuer.placeholder.invalid',
    AEN_AUTH_AUDIENCE: 'aen-registry',
    AEN_AUTH_JWKS_URL: 'https://issuer.placeholder.invalid/jwks',
    AEN_REPLAY_SECRET_KEYS: `k1:${key()}`,
    AEN_REPLAY_SECRET_ACTIVE_KEY_ID: 'k1',
    AEN_CURSOR_SIGNING_KEY: key(),
    ...extra,
  };
}

const SWITCHES = [
  ['AEN_LOCAL_DEVELOPMENT_ENABLED', 'local development mode is enabled'],
  ['AEN_AUTH_MOCK_PRINCIPAL_ENABLED', 'the mock principal adapter is enabled'],
  ['AEN_DNS_SIMULATED_ENABLED', 'the Simulated DNS adapter is enabled'],
] as const;
// undefined = no profile set; 'prod' = an unknown value. Both are treated as production.
const PRODUCTION_LIKE = ['production', 'staging', undefined, 'prod', ' PRODUCTION '] as const;
const ENTRY_POINTS = [
  ['API', (env: Env) => apiMain(env)],
  ['worker', (env: Env) => workerMain(env)],
] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(ENTRY_POINTS)('%s entry point', (_name, start) => {
  for (const profile of PRODUCTION_LIKE) {
    for (const [variable, reason] of SWITCHES) {
      it(`refuses ${String(profile)} with ${variable}=true, before opening any socket`, async () => {
        const listen = vi.spyOn(net.Server.prototype, 'listen');
        const connect = vi.spyOn(net.Socket.prototype, 'connect');
        const signalHandlers = process.listenerCount('SIGTERM');
        const error = await start(completeEnv(profile, { [variable]: 'true' })).then(
          () => null,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(StartupRefusedError);
        expect((error as StartupRefusedError).reasons).toEqual([reason]);
        expect(listen).not.toHaveBeenCalled();
        expect(connect).not.toHaveBeenCalled();
        expect(process.listenerCount('SIGTERM')).toBe(signalHandlers);
      });
    }

    it(`refuses ${String(profile)} with all three switches, naming each`, async () => {
      const env = completeEnv(profile, Object.fromEntries(SWITCHES.map(([v]) => [v, 'true'])));
      await expect(start(env)).rejects.toMatchObject({ reasons: SWITCHES.map(([, r]) => r) });
    });
  }
});

describe('the guard decision itself', () => {
  it('treats a missing or unknown profile exactly like production', () => {
    for (const [variable] of SWITCHES) {
      const asProduction = startupRefusalReasons(
        loadConfig(completeEnv('production', { [variable]: 'true' })),
      );
      expect(
        startupRefusalReasons(loadConfig(completeEnv(undefined, { [variable]: 'true' }))),
      ).toEqual(asProduction);
      expect(
        startupRefusalReasons(loadConfig(completeEnv('unknown-profile', { [variable]: 'true' }))),
      ).toEqual(asProduction);
    }
    // And a missing profile also requires the production configuration.
    expect(startupRefusalReasons(loadConfig({}))).toEqual(
      startupRefusalReasons(loadConfig({ AEN_ENVIRONMENT_PROFILE: 'production' })),
    );
    expect(startupRefusalReasons(loadConfig({})).length).toBeGreaterThan(0);
  });

  it('allows the local-only switches only in the local and test profiles', () => {
    for (const profile of ['local', 'test']) {
      const env = completeEnv(profile, Object.fromEntries(SWITCHES.map(([v]) => [v, 'true'])));
      expect(startupRefusalReasons(loadConfig(env))).toEqual([]);
    }
  });

  it('accepts a complete production or staging configuration with every switch off', () => {
    expect(startupRefusalReasons(loadConfig(completeEnv('production')))).toEqual([]);
    expect(startupRefusalReasons(loadConfig(completeEnv('staging')))).toEqual([]);
  });
});

describe('simulation boundaries (M1)', () => {
  it('refuses a production key set served over plain http, as a local test issuer would be', () => {
    for (const profile of PRODUCTION_LIKE) {
      const env = completeEnv(profile, { AEN_AUTH_JWKS_URL: 'http://127.0.0.1:9999/jwks' });
      expect(startupRefusalReasons(loadConfig(env))).toEqual(['the JWKS URL does not use https']);
    }
  });

  it('refuses an http public URL in production, and allows it on loopback in local and test', () => {
    const url = { AEN_REGISTRY_PUBLIC_URL: 'http://localhost:8080' };
    for (const profile of PRODUCTION_LIKE) {
      expect(() => loadConfig(completeEnv(profile, url))).toThrow(/https origin/);
    }
    for (const profile of ['local', 'test']) {
      expect(loadConfig(completeEnv(profile, url)).publicOrigin).toBe('http://localhost:8080');
    }
  });

  it('announces every active simulation and nothing in production', () => {
    const all = Object.fromEntries(SWITCHES.map(([v]) => [v, 'true']));
    const notices = simulationNotices(loadConfig(completeEnv('local', all)));
    expect(notices).toHaveLength(2);
    expect(notices.join(' ')).toMatch(/sign-in is SIMULATED.*DNS ownership proof is SIMULATED/);
    expect(simulationNotices(loadConfig(completeEnv('production')))).toEqual([]);
  });
});
