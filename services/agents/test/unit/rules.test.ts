// SPDX-License-Identifier: Apache-2.0
// T021: deterministic pricing rules (FR-016, FR-019, FR-020; C-013, C-015, I-1, R-13;
// data-model.md §4). Pure functions; property tests use a seeded generator (no new dependency).
import { describe, expect, it } from 'vitest';
import {
  RuleError,
  buyerDecide,
  checkCounterAllowed,
  initialQuoteUnitPrice,
  sellerRespond,
  simulateNegotiation,
} from '../../src/shared/negotiation/rules.js';

const limits = (targetCents: number, maxCents: number) => ({ targetCents, maxCents });

describe('seller initial quote (C-015)', () => {
  it('is the current list price', () => {
    expect(initialQuoteUnitPrice({ listPriceCents: 499, floorPriceCents: 300 })).toBe(499);
  });
});

describe('buyer decisions', () => {
  it('accepts the round-0 quote only at or below target (C-013)', () => {
    expect(
      buyerDecide({
        offerUnitCents: 400,
        isFinal: false,
        roundsUsed: 0,
        previousCounterCents: null,
        limits: limits(400, 450),
      }),
    ).toEqual({
      action: 'ACCEPT',
      rule: 'BUYER_ACCEPT_QUOTE_AT_OR_BELOW_TARGET',
    });
    // Between target and max at round 0: counters at target, does not accept.
    expect(
      buyerDecide({
        offerUnitCents: 420,
        isFinal: false,
        roundsUsed: 0,
        previousCounterCents: null,
        limits: limits(400, 450),
      }),
    ).toEqual({
      action: 'COUNTER',
      unitPriceCents: 400,
      round: 1,
      rule: 'BUYER_COUNTER_AT_TARGET',
    });
  });

  it('counters a later offer halfway with floor rounding, capped at its maximum (R-13)', () => {
    expect(
      buyerDecide({
        offerUnitCents: 501,
        isFinal: false,
        roundsUsed: 1,
        previousCounterCents: 400,
        limits: limits(400, 470),
      }),
    ).toEqual({
      action: 'COUNTER',
      unitPriceCents: 450, // floor((400 + 501) / 2)
      round: 2,
      rule: 'BUYER_COUNTER_HALFWAY',
    });
    expect(
      buyerDecide({
        offerUnitCents: 600,
        isFinal: false,
        roundsUsed: 2,
        previousCounterCents: 450,
        limits: limits(400, 470),
      }),
    ).toEqual({
      action: 'COUNTER',
      unitPriceCents: 470, // capped
      round: 3,
      rule: 'BUYER_COUNTER_HALFWAY_CAPPED_AT_MAX',
    });
  });

  it('accepts any later offer at or below its maximum', () => {
    expect(
      buyerDecide({
        offerUnitCents: 470,
        isFinal: false,
        roundsUsed: 2,
        previousCounterCents: 440,
        limits: limits(400, 470),
      }),
    ).toEqual({
      action: 'ACCEPT',
      rule: 'BUYER_ACCEPT_AT_OR_BELOW_MAX',
    });
    expect(
      buyerDecide({
        offerUnitCents: 460,
        isFinal: true,
        roundsUsed: 3,
        previousCounterCents: 450,
        limits: limits(400, 470),
      }),
    ).toMatchObject({
      action: 'ACCEPT',
    });
  });

  it('declines the final offer above its maximum with ROUNDS_EXHAUSTED (I-1)', () => {
    expect(
      buyerDecide({
        offerUnitCents: 471,
        isFinal: true,
        roundsUsed: 3,
        previousCounterCents: 470,
        limits: limits(400, 470),
      }),
    ).toEqual({
      action: 'DECLINE',
      reason: 'ROUNDS_EXHAUSTED',
      rule: 'BUYER_DECLINE_FINAL_ABOVE_MAX',
    });
  });

  it('refuses inconsistent inputs', () => {
    expect(() =>
      buyerDecide({
        offerUnitCents: 500,
        isFinal: false,
        roundsUsed: 3,
        previousCounterCents: 450,
        limits: limits(400, 470),
      }),
    ).toThrow(RuleError); // after round 3 the seller's response is always final
    expect(() =>
      buyerDecide({
        offerUnitCents: 500,
        isFinal: false,
        roundsUsed: 1,
        previousCounterCents: null,
        limits: limits(400, 470),
      }),
    ).toThrow(RuleError);
    expect(() =>
      buyerDecide({
        offerUnitCents: 500,
        isFinal: false,
        roundsUsed: 0,
        previousCounterCents: null,
        limits: limits(480, 470),
      }),
    ).toThrow(RuleError);
  });
});

describe('seller responses', () => {
  it('accepts a counter at or above its floor', () => {
    expect(
      sellerRespond({
        counterUnitCents: 400,
        counterRound: 1,
        previousOfferCents: 500,
        floorPriceCents: 400,
      }),
    ).toEqual({
      action: 'ACCEPT',
      rule: 'SELLER_ACCEPT_AT_OR_ABOVE_FLOOR',
    });
  });

  it('otherwise counters halfway with ceiling rounding, raised to its floor', () => {
    expect(
      sellerRespond({
        counterUnitCents: 301,
        counterRound: 1,
        previousOfferCents: 500,
        floorPriceCents: 420,
      }),
    ).toEqual({
      action: 'COUNTER',
      unitPriceCents: 420, // ceil((500 + 301) / 2) = 401 → raised to the floor 420
      isFinal: false,
      rule: 'SELLER_COUNTER_HALFWAY_RAISED_TO_FLOOR',
    });
    expect(
      sellerRespond({
        counterUnitCents: 351,
        counterRound: 2,
        previousOfferCents: 500,
        floorPriceCents: 400,
      }),
    ).toEqual({
      action: 'COUNTER',
      unitPriceCents: 426, // ceil(851 / 2)
      isFinal: false,
      rule: 'SELLER_COUNTER_HALFWAY',
    });
  });

  it('makes exactly one final response after round 3 (I-1)', () => {
    expect(
      sellerRespond({
        counterUnitCents: 351,
        counterRound: 3,
        previousOfferCents: 500,
        floorPriceCents: 400,
      }),
    ).toMatchObject({
      action: 'COUNTER',
      isFinal: true,
      rule: 'SELLER_FINAL_OFFER',
    });
  });

  it('allows counters only in rounds 1–3 and never after the final offer', () => {
    expect(
      checkCounterAllowed({ roundsUsed: 0, finalResponseSent: false, counterRound: 1 }),
    ).toEqual({ ok: true });
    expect(
      checkCounterAllowed({ roundsUsed: 2, finalResponseSent: false, counterRound: 3 }),
    ).toEqual({ ok: true });
    expect(
      checkCounterAllowed({ roundsUsed: 3, finalResponseSent: true, counterRound: 4 }),
    ).toEqual({
      ok: false,
      reason: 'ROUND_LIMIT_EXCEEDED',
    });
    expect(
      checkCounterAllowed({ roundsUsed: 3, finalResponseSent: true, counterRound: 3 }),
    ).toEqual({
      ok: false,
      reason: 'ROUND_LIMIT_EXCEEDED',
    });
    expect(
      checkCounterAllowed({ roundsUsed: 1, finalResponseSent: false, counterRound: 1 }),
    ).toEqual({
      ok: false,
      reason: 'NEGOTIATION_CONTRACT_INVALID',
    });
  });
});

describe('whole negotiations', () => {
  it('ends in NO_AGREEMENT when the buyer maximum is below the seller floor', () => {
    const r = simulateNegotiation({
      listPriceCents: 1000,
      floorPriceCents: 800,
      targetCents: 500,
      maxCents: 700,
    });
    expect(r.outcome).toBe('NO_AGREEMENT');
    expect(r.steps.filter((s) => s.actor === 'BUYER' && s.action === 'COUNTER')).toHaveLength(3);
    expect(r.steps.at(-2)).toMatchObject({ actor: 'SELLER', isFinal: true });
    expect(r.steps.at(-1)).toMatchObject({
      actor: 'BUYER',
      action: 'DECLINE',
      reason: 'ROUNDS_EXHAUSTED',
    });
  });

  it('agrees immediately when the list price is at or below target', () => {
    const r = simulateNegotiation({
      listPriceCents: 400,
      floorPriceCents: 300,
      targetCents: 450,
      maxCents: 500,
    });
    expect(r).toMatchObject({ outcome: 'AGREED', agreedUnitCents: 400 });
    expect(r.steps).toHaveLength(2);
  });

  it('agrees on the buyer counter when it reaches the floor', () => {
    const r = simulateNegotiation({
      listPriceCents: 500,
      floorPriceCents: 400,
      targetCents: 400,
      maxCents: 450,
    });
    expect(r).toMatchObject({ outcome: 'AGREED', agreedUnitCents: 400 });
  });

  it('is deterministic: identical inputs give an identical sequence', () => {
    const input = { listPriceCents: 1299, floorPriceCents: 951, targetCents: 700, maxCents: 990 };
    expect(simulateNegotiation(input)).toEqual(simulateNegotiation(input));
  });
});

/** Mulberry32: a tiny seeded PRNG so property tests are reproducible. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('properties over generated ranges', () => {
  it('buyer never offers or accepts above its maximum; seller never offers below its floor', () => {
    const rand = prng(20261210);
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
    for (let i = 0; i < 5000; i++) {
      const listPriceCents = int(1, 100_000);
      const floorPriceCents = int(1, listPriceCents);
      const targetCents = int(1, 120_000);
      const maxCents = int(targetCents, 150_000);
      const input = { listPriceCents, floorPriceCents, targetCents, maxCents };
      const r = simulateNegotiation(input);
      for (const s of r.steps) {
        if (s.actor === 'BUYER' && s.action === 'COUNTER')
          expect(s.unitPriceCents).toBeLessThanOrEqual(maxCents);
        if (s.actor === 'SELLER' && s.action === 'OFFER' && s.round > 0) {
          expect(s.unitPriceCents).toBeGreaterThanOrEqual(floorPriceCents);
        }
      }
      if (r.outcome === 'AGREED') {
        expect(r.agreedUnitCents).toBeLessThanOrEqual(maxCents);
        expect(r.agreedUnitCents).toBeGreaterThanOrEqual(floorPriceCents);
      }
      expect(
        r.steps.filter((s) => s.actor === 'BUYER' && s.action === 'COUNTER').length,
      ).toBeLessThanOrEqual(3);
      expect(r.steps.filter((s) => s.actor === 'SELLER' && s.isFinal).length).toBeLessThanOrEqual(
        1,
      );
      if (maxCents < floorPriceCents) expect(r.outcome).toBe('NO_AGREEMENT');
      expect(simulateNegotiation(input)).toEqual(r);
    }
  });
});
