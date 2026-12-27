// SPDX-License-Identifier: Apache-2.0
// T048: DNS TXT ownership proof and the Simulated adapter (FR-016, FR-022, R-07).
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../../src/config/config.js';
import { hashChallengeValue } from '../../../src/domain/challenges/issue.js';
import { SimulatedDnsZone, createSimulatedTxtResolve } from '../../../src/dns/simulatedDns.js';
import { createDnsTxtResolve, verifyTxtChallenge } from '../../../src/dns/txtVerifier.js';
import { TestResolver } from '../../support/testResolver.js';

const VALUE = 'aen-verification=QmFzZTY0VXJsVG9rZW5Gb3JUZXN0c09ubHkxMjM0NTY3ODk';
const NAME = '_aen-verification.agent.shop-demo.net';
const hash = hashChallengeValue(VALUE);

describe('verifyTxtChallenge', () => {
  it('accepts a matching record, joining character-strings', async () => {
    const r = new TestResolver().setTxt(NAME, [
      ['unrelated=1'],
      [VALUE.slice(0, 20), VALUE.slice(20)],
    ]);
    await expect(verifyTxtChallenge((n) => r.resolveTxt(n), NAME, hash)).resolves.toEqual({
      ok: true,
    });
  });

  it('reports a mismatch, a missing record and a lookup failure with bounded codes', async () => {
    const mismatch = new TestResolver().setTxt(NAME, [['aen-verification=wrong']]);
    await expect(verifyTxtChallenge((n) => mismatch.resolveTxt(n), NAME, hash)).resolves.toEqual({
      ok: false,
      code: 'DNS_VALUE_MISMATCH',
    });
    await expect(
      verifyTxtChallenge((n) => new TestResolver().resolveTxt(n), NAME, hash),
    ).resolves.toEqual({ ok: false, code: 'DNS_RECORD_NOT_FOUND' });
    await expect(
      verifyTxtChallenge(
        () => Promise.reject(Object.assign(new Error('x'), { code: 'ENOTFOUND' })),
        NAME,
        hash,
      ),
    ).resolves.toEqual({ ok: false, code: 'DNS_RECORD_NOT_FOUND' });
    await expect(
      verifyTxtChallenge(
        () => Promise.reject(Object.assign(new Error('x'), { code: 'ETIMEOUT' })),
        NAME,
        hash,
      ),
    ).resolves.toEqual({ ok: false, code: 'DNS_LOOKUP_FAILED' });
    await expect(verifyTxtChallenge(() => Promise.resolve([]), NAME, hash)).resolves.toEqual({
      ok: false,
      code: 'DNS_RECORD_NOT_FOUND',
    });
  });
});

describe('createDnsTxtResolve', () => {
  it('creates a fresh resolver for every lookup (no in-process caching)', async () => {
    const resolveTxt = vi.fn(async () => [[VALUE]]);
    const factory = vi.fn(() => ({ resolveTxt, setServers: vi.fn() }));
    const resolve = createDnsTxtResolve({
      resolverFactory: factory as never,
      servers: ['192.0.2.53'],
    });
    await resolve(NAME);
    await resolve(NAME);
    expect(factory).toHaveBeenCalledTimes(2);
    expect(resolveTxt).toHaveBeenCalledTimes(2);
  });
});

describe('Simulated DNS adapter', () => {
  it('serves explicitly seeded records only', async () => {
    const zone = new SimulatedDnsZone();
    const resolve = createSimulatedTxtResolve(
      loadConfig({ AEN_ENVIRONMENT_PROFILE: 'test', AEN_DNS_SIMULATED_ENABLED: 'true' }),
      zone,
    );
    await expect(verifyTxtChallenge(resolve, NAME, hash)).resolves.toEqual({
      ok: false,
      code: 'DNS_RECORD_NOT_FOUND',
    });
    zone.setTxt(NAME, [VALUE]);
    await expect(verifyTxtChallenge(resolve, NAME, hash)).resolves.toEqual({ ok: true });
  });

  it('cannot be constructed in production/staging or when not enabled', () => {
    const zone = new SimulatedDnsZone();
    for (const profile of ['production', 'staging']) {
      expect(() =>
        createSimulatedTxtResolve(
          loadConfig({ AEN_ENVIRONMENT_PROFILE: profile, AEN_DNS_SIMULATED_ENABLED: 'true' }),
          zone,
        ),
      ).toThrow();
    }
    expect(() =>
      createSimulatedTxtResolve(loadConfig({ AEN_ENVIRONMENT_PROFILE: 'local' }), zone),
    ).toThrow();
  });
});
