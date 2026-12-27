// SPDX-License-Identifier: Apache-2.0
// D-066 (CFG-01, CFG-02): the limits are configuration of the Market Agent, validated at start-up.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/shared/config.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-limits-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function market(extra: Record<string, string>) {
  const file = path.join(dir, 'market.env');
  const entries = {
    AEN_ENVIRONMENT_PROFILE: 'test',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_REGISTRY_URL: 'http://localhost:8080',
    AEN_AGENT_ID: '01900000-0000-7000-8000-00000000000b',
    AEN_AGENT_ORIGIN: 'http://localhost:8081',
    AEN_AGENT_STORE_PATH: 'market.sqlite',
    AEN_AGENT_NAME: 'Market',
    AEN_AGENT_DESCRIPTION: 'Market',
    AEN_AGENT_VERSION: '0.1.0',
    ...extra,
  };
  writeFileSync(
    file,
    Object.entries(entries)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n'),
  );
  chmodSync(file, 0o600);
  return loadConfig('market', { argv: ['--config', file], shellEnv: {} });
}

// D-069: local development accepts the Registry's SIMULATED sign-in on the owner routes.
describe('listen address', () => {
  it.each(['127.0.0.1', '127.0.0.2', '::1', 'localhost'])(
    'allows %s in local development',
    (host) => {
      expect(market({ AEN_HTTP_HOST: host }).httpHost).toBe(host);
    },
  );

  it.each(['0.0.0.0', '::', '192.168.1.20', 'agent.example'])(
    'refuses %s in local development',
    (host) => {
      expect(() => market({ AEN_HTTP_HOST: host })).toThrow('AEN_HTTP_HOST must be a loopback');
    },
  );

  it('allows any address outside local development', () => {
    const config = market({
      AEN_ENVIRONMENT_PROFILE: 'production',
      AEN_LOCAL_DEVELOPMENT_ENABLED: 'false',
      AEN_REGISTRY_URL: 'https://registry.example',
      AEN_AGENT_ORIGIN: 'https://market.example',
      AEN_HTTP_HOST: '0.0.0.0',
    });
    expect(config.httpHost).toBe('0.0.0.0');
  });
});

describe('configurable limits', () => {
  it('defaults to the approved values', () => {
    const config = market({});
    expect(config.receiverLimits).toEqual({
      maxCachedCallers: 1000,
      cacheIdleSeconds: 900,
      maxSourceAddresses: 10_000,
      callsPerOwnerPerSecond: 2,
      reservePercent: 50,
    });
    expect(config.httpLogRecordsPerMinute).toBe(120);
  });

  it('reads an operator’s values', () => {
    const config = market({
      AEN_RECEIVER_MAX_CACHED_CALLERS: '10',
      AEN_RECEIVER_CACHE_IDLE_SECONDS: '60',
      AEN_RECEIVER_MAX_SOURCES: '20',
      AEN_HTTP_LOG_RECORDS_PER_MINUTE: '30',
    });
    expect(config.receiverLimits).toEqual({
      maxCachedCallers: 10,
      cacheIdleSeconds: 60,
      maxSourceAddresses: 20,
      callsPerOwnerPerSecond: 2,
      reservePercent: 50,
    });
    expect(config.httpLogRecordsPerMinute).toBe(30);
  });

  it.each([
    ['AEN_RECEIVER_MAX_CACHED_CALLERS', '10001'],
    ['AEN_RECEIVER_CACHE_IDLE_SECONDS', '0'],
    ['AEN_RECEIVER_MAX_SOURCES', 'unlimited'],
    ['AEN_HTTP_LOG_RECORDS_PER_MINUTE', '0'],
  ])('refuses to start with %s=%s', (key, value) => {
    expect(() => market({ [key]: value })).toThrow(key);
  });
});
