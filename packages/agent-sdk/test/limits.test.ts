// SPDX-License-Identifier: Apache-2.0
// D-066 (CFG-01, CFG-02): the approved defaults, their ranges, and that they govern the receiver state.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createAdmissionController, DEFAULT_ADMISSION_LIMITS } from '../src/receiver/admission.js';
import { createKeyCache } from '../src/receiver/keyCache.js';
import {
  LIMITS,
  parseLimit,
  receiverLimitsFrom,
  resolveReceiverLimits,
  type LimitName,
} from '../src/receiver/limits.js';

const names = Object.keys(LIMITS) as LimitName[];
const JWK = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } as const;

describe('receiver limits', () => {
  it('has the approved defaults', () => {
    expect(resolveReceiverLimits()).toEqual({
      maxCachedCallers: 1000,
      cacheIdleSeconds: 900,
      maxSourceAddresses: 10_000,
      callsPerOwnerPerSecond: 2,
      reservePercent: 50,
    });
    expect(parseLimit('logRecordsPerMinute', undefined)).toBe(120);
  });

  it.each(names)('%s accepts its range and refuses anything else', (name) => {
    const { min, max, env } = LIMITS[name];
    expect(parseLimit(name, String(min))).toBe(min);
    expect(parseLimit(name, ` ${max} `)).toBe(max);
    for (const bad of [String(min - 1), String(max + 1), '-5', '1.5', '1e3', 'all', 'Infinity'])
      expect(() => parseLimit(name, bad)).toThrow(env);
  });

  it('reads settings by name, and validates values passed in code', () => {
    const read = (key: string) => (key === 'AEN_RECEIVER_MAX_CACHED_CALLERS' ? '5' : undefined);
    expect(receiverLimitsFrom(read).maxCachedCallers).toBe(5);
    expect(() => resolveReceiverLimits({ maxSourceAddresses: Infinity })).toThrow(
      'AEN_RECEIVER_MAX_SOURCES',
    );
  });
});

describe('bounded and deterministic state', () => {
  it('evicts the least recently stored caller first, the same way every time', () => {
    const survivors = () => {
      const cache = createKeyCache({ maxEntries: 3 }, () => 0);
      const callers = ['a', 'b', 'c', 'd', 'e'];
      for (const c of callers.slice(0, 3)) cache.put(c, 'k', JWK);
      cache.put('a', 'k', JWK); // accepted again: now the most recent
      for (const c of callers.slice(3)) cache.put(c, 'k', JWK);
      return callers.filter((c) => cache.get(c, 'k') !== undefined);
    };
    expect(survivors()).toEqual(['a', 'd', 'e']);
    expect(survivors()).toEqual(['a', 'd', 'e']);
  });

  it('a lookup of a held key does not extend its idle time', () => {
    let ms = 0;
    const cache = createKeyCache({ ttlMs: 60_000 }, () => ms);
    cache.put('a', 'k', JWK);
    ms = 59_999;
    expect(cache.get('a', 'k')).toBeDefined();
    ms = 60_000;
    expect(cache.get('a', 'k')).toBeUndefined();
    expect(cache.size()).toBe(0);
  });

  it('never keeps more source or caller buckets than configured, under a flood', () => {
    const admission = createAdmissionController(
      { ...DEFAULT_ADMISSION_LIMITS, maxSources: 50, maxCallers: 5 },
      () => 0,
    );
    for (let i = 0; i < 5000; i++) {
      for (const established of [false, true]) {
        const result = admission.admit({ established, caller: randomUUID(), source: `s${i}` });
        if (result.ok) result.release();
      }
    }
    const sizes = admission.sizes();
    expect(sizes.sources).toBeLessThanOrEqual(50);
    expect(sizes.callers).toBeLessThanOrEqual(5);
  });
});
