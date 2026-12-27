// SPDX-License-Identifier: Apache-2.0
// T075: tamper-proof, filter-bound discovery cursor (R-09, D-017).
import { createHmac, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ProblemError } from '../../../src/api/problems.js';
import { decodeCursor, encodeCursor } from '../../../src/domain/agents/cursor.js';
import { uuidv7 } from '../../../src/domain/ids.js';

const key = randomBytes(32);
const id = uuidv7();
const filters = { skillId: 'grocery-search', tag: 'groceries' };

function expectInvalid(fn: () => unknown): void {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ProblemError);
    expect((e as ProblemError).code).toBe('INVALID_CURSOR');
    expect((e as ProblemError).options).toEqual({});
    return;
  }
  throw new Error('expected INVALID_CURSOR');
}

describe('discovery cursor', () => {
  it('round-trips the agent id for the same filters and is opaque', () => {
    const cursor = encodeCursor(id, filters, key);
    expect(decodeCursor(cursor, filters, key)).toBe(id);
    expect(cursor).not.toContain(id);
    expect(cursor).not.toContain('grocery');
  });

  it('rejects use with different filters, including tag case variants normalized differently', () => {
    const cursor = encodeCursor(id, filters, key);
    expectInvalid(() => decodeCursor(cursor, { skillId: 'grocery-search' }, key));
    expectInvalid(() => decodeCursor(cursor, { ...filters, tag: 'other' }, key));
    expectInvalid(() => decodeCursor(cursor, {}, key));
  });

  it('rejects tampering, a wrong key, truncation and garbage uniformly', () => {
    const cursor = encodeCursor(id, filters, key);
    const [body, sig] = cursor.split('.') as [string, string];
    const forgedBody = Buffer.from(
      JSON.stringify({
        v: 1,
        a: uuidv7(),
        f: JSON.parse(Buffer.from(body, 'base64url').toString()).f,
      }),
    ).toString('base64url');
    // Flip a character in the middle (every bit there is significant).
    const mid = Math.floor(sig.length / 2);
    const flipped = sig.slice(0, mid) + (sig[mid] === 'A' ? 'B' : 'A') + sig.slice(mid + 1);
    // Same bytes, non-canonical spelling: change only the unused low bits of the last character.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const last = alphabet.indexOf(sig.at(-1) as string);
    const nonCanonical = sig.slice(0, -1) + (alphabet[last ^ 1] as string);
    expect(Buffer.from(nonCanonical, 'base64url').equals(Buffer.from(sig, 'base64url'))).toBe(true);
    for (const bad of [
      `${forgedBody}.${sig}`,
      `${body}.${flipped}`,
      `${body}.${nonCanonical}`,
      body,
      `${body}.`,
      '.',
      'not-a-cursor',
      `${body}.${sig}.x`,
      '%%%.%%%',
      'a'.repeat(600),
    ]) {
      expectInvalid(() => decodeCursor(bad, filters, key));
    }
    expectInvalid(() => decodeCursor(cursor, filters, randomBytes(32)));
  });

  it('rejects a correctly signed payload with an unknown version or a non-UUID id', () => {
    const forge = (payload: object): string => {
      const b = Buffer.from(JSON.stringify(payload)).toString('base64url');
      return `${b}.${createHmac('sha256', key).update(b).digest('base64url')}`;
    };
    const f = JSON.parse(
      Buffer.from(encodeCursor(id, filters, key).split('.')[0] as string, 'base64url').toString(),
    ).f as string;
    expectInvalid(() => decodeCursor(forge({ v: 2, a: id, f }), filters, key));
    expectInvalid(() => decodeCursor(forge({ v: 1, a: "x' OR 1=1 --", f }), filters, key));
    expect(decodeCursor(forge({ v: 1, a: id, f }), filters, key)).toBe(id);
  });
});
