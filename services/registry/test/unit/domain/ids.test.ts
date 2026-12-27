// SPDX-License-Identifier: Apache-2.0
// T020: UUIDv7 generator and opaque ID helpers (FR-001, D-010).
import { describe, expect, it } from 'vitest';
import { isUuidV7, parseAgentId, uuidv7 } from '../../../src/domain/ids.js';

describe('uuidv7', () => {
  it('produces lowercase RFC 9562 version-7 UUIDs with the correct variant', () => {
    for (let i = 0; i < 100; i++) {
      const id = uuidv7();
      expect(isUuidV7(id)).toBe(true);
      expect(id).toBe(id.toLowerCase());
    }
  });

  it('encodes the millisecond timestamp in the first 48 bits', () => {
    // Use a timestamp later than any earlier call: the generator never moves backwards.
    const ms = Date.now() + 365 * 24 * 3600 * 1000;
    const id = uuidv7(() => ms);
    expect(parseInt(id.replaceAll('-', '').slice(0, 12), 16)).toBe(ms);
  });

  it('is strictly increasing within one process, including within the same millisecond', () => {
    const ids = Array.from({ length: 5000 }, () => uuidv7());
    const sorted = [...ids].sort();
    expect(ids).toEqual(sorted);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('parseAgentId', () => {
  it('accepts canonical lowercase UUIDs and rejects everything else', () => {
    const id = uuidv7();
    expect(parseAgentId(id)).toBe(id);
    expect(parseAgentId(id.toUpperCase())).toBeNull();
    expect(parseAgentId(`${id} `)).toBeNull();
    expect(parseAgentId('not-a-uuid')).toBeNull();
    expect(parseAgentId(undefined)).toBeNull();
    expect(parseAgentId(42)).toBeNull();
  });
});
