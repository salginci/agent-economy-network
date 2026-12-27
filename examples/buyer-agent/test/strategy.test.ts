// SPDX-License-Identifier: Apache-2.0
// The example buyer's own bargaining rule (EXT-01): it never agrees above its maximum.
import type { Buyer, Session } from '@aen/agent-sdk';
import { describe, expect, it } from 'vitest';
import { MAX_CENTS, negotiate, TARGET_CENTS } from '../strategy.js';

/** A seller that offers `price(round)` and makes its third counter-round final. */
function run(price: (round: number) => number) {
  const calls: string[] = [];
  const offer = (session: Session, round: number): Session => ({
    ...session,
    round,
    offer: {
      unitPrice: { amountCents: price(round), currency: 'USD' },
      isFinal: round === 3,
    } as NonNullable<Session['offer']>,
  });
  const end = (session: Session, outcome: string): Session => ({
    ...session,
    outcome: { outcome } as NonNullable<Session['outcome']>,
  });
  const buyer = {
    accept: async (s: Session) => (calls.push('accept'), end(s, 'AGREED')),
    reject: async (s: Session) => (calls.push('reject'), end(s, 'REJECTED')),
    counter: async (s: Session, cents: number) => (
      calls.push(`counter ${cents}`),
      offer(s, s.round + 1)
    ),
  } as unknown as Buyer;
  const done = negotiate(buyer, offer({} as Session, 0), () => undefined);
  return { calls, done };
}

describe('buyer strategy', () => {
  it('accepts an offer at its target without bargaining', async () => {
    const { calls, done } = run(() => TARGET_CENTS);
    expect((await done).outcome?.outcome).toBe('AGREED');
    expect(calls).toEqual(['accept']);
  });

  it('counters three times, never above its maximum, and declines a final offer above it', async () => {
    const { calls, done } = run(() => MAX_CENTS + 200);
    expect((await done).outcome?.outcome).toBe('REJECTED');
    expect(calls).toHaveLength(4);
    for (const call of calls.slice(0, 3))
      expect(Number(call.split(' ')[1])).toBeLessThanOrEqual(MAX_CENTS);
    expect(calls[3]).toBe('reject');
  });

  it('accepts a final offer within its maximum', async () => {
    const { calls, done } = run(() => MAX_CENTS);
    expect((await done).outcome?.outcome).toBe('AGREED');
    expect(calls.at(-1)).toBe('accept');
  });
});
