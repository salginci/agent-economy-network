// SPDX-License-Identifier: Apache-2.0
// The owner's limits, at the bound and one cent beyond (FR-013, FR-014).
import { describe, expect, it } from 'vitest';
import { buyerMayPay, buyerStep, sellerMayAccept, sellerStep } from '../limits.js';

const want = {
  productId: 'p',
  tag: 't',
  quantity: 1 as const,
  targetCents: 1000,
  maxCents: 2000,
};
const sale = {
  productId: 'p',
  name: 'n',
  unit: 'item',
  tag: 't',
  listCents: 9000,
  floorCents: 5000,
  stock: 1,
};

describe('buyer', () => {
  it('never pays above the maximum', () => {
    expect(buyerMayPay(want, 2000)).toBe(true);
    expect(buyerMayPay(want, 2001)).toBe(false);
  });

  it('accepts at the target, counters in between, never above the maximum', () => {
    expect(buyerStep(want, 1000, false)).toEqual({ action: 'accept' });
    expect(buyerStep(want, 1501, false)).toEqual({
      action: 'counter',
      cents: 1250,
    });
    expect(buyerStep(want, 9000, false)).toEqual({
      action: 'counter',
      cents: 2000,
    });
  });

  it('takes a final offer only up to the maximum', () => {
    expect(buyerStep(want, 2000, true)).toEqual({ action: 'accept' });
    expect(buyerStep(want, 2001, true)).toEqual({ action: 'decline' });
  });
});

describe('seller', () => {
  it('never accepts below the floor', () => {
    expect(sellerMayAccept(sale, 5000)).toBe(true);
    expect(sellerMayAccept(sale, 4999)).toBe(false);
    expect(sellerStep(sale, 5000, 4999)).toEqual({
      action: 'offer',
      cents: 5000,
    });
  });

  it('agrees at the floor or within a step of its offer', () => {
    expect(sellerStep(sale, 5000, 5000)).toEqual({
      action: 'agree',
      cents: 5000,
    });
    expect(sellerStep(sale, 9000, 8000)).toEqual({
      action: 'agree',
      cents: 8000,
    });
    expect(sellerStep(sale, 9000, 7999)).toEqual({
      action: 'offer',
      cents: 8500,
    });
  });

  it('never offers below the floor', () => {
    expect(sellerStep(sale, 6000, 1)).toEqual({ action: 'offer', cents: 5000 });
  });
});
