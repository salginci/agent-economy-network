// SPDX-License-Identifier: Apache-2.0
// The assistant as seller (FR-011, FR-012, FR-014, FR-017): floor, rounds, stock, ownership.
import type { BuyerPayload, OrderBuyerPayload, SellerPayload } from '@aen/agent-sdk';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForSaleItem } from '../items.js';
import { createShop } from '../shop.js';

const laptop: ForSaleItem = {
  productId: 'laptop-old',
  name: 'Used laptop',
  unit: 'item',
  tag: 'laptops-used',
  listCents: 45000,
  floorCents: 35000,
  stock: 1,
};
let said: string[];
let shop: ReturnType<typeof createShop>;
beforeEach(() => {
  said = [];
  shop = createShop({
    sellerAgentId: 'me',
    forSale: [laptop],
    say: (line) => said.push(line),
  });
});
afterEach(() => vi.useRealTimers());

const context = (callerAgentId = 'ann') => ({
  callerAgentId,
  assertFresh: () => undefined,
});
const envelope = (negotiationId: string) =>
  ({
    contract: 'aen.negotiation',
    version: '1.0',
    negotiationId,
    truthLabel: 'LIVE',
  }) as const;
const usd = (amountCents: number) => ({ amountCents, currency: 'USD' }) as const;

async function send(payload: BuyerPayload, taskId?: string, caller?: string) {
  return shop.negotiate(context(caller), {
    payload,
    messageId: randomUUID(),
    ...(taskId === undefined ? {} : { taskId }),
  } as never);
}

async function quote(caller = 'ann', productId = 'laptop-old', quantity = 1) {
  const negotiationId = randomUUID();
  const reply = await send(
    { ...envelope(negotiationId), type: 'QUOTE_REQUEST', productId, quantity },
    undefined,
    caller,
  );
  return { negotiationId, caller, ...reply };
}
type Quoted = Awaited<ReturnType<typeof quote>>;
type Offer = Extract<SellerPayload, { type: 'OFFER' }>;

async function counter(q: Quoted, offer: Offer, cents: number) {
  const now = Date.now();
  return send(
    {
      ...envelope(q.negotiationId),
      type: 'COUNTER_OFFER',
      counterOfferId: randomUUID(),
      inResponseTo: offer.offerId,
      round: offer.round + 1,
      unitPrice: usd(cents),
      totalPrice: usd(cents),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 300_000).toISOString(),
    },
    q.taskId,
    q.caller,
  );
}

async function accept(q: Quoted, offer: Offer = q.payload as Offer) {
  return send(
    {
      ...envelope(q.negotiationId),
      type: 'ACCEPT',
      acceptsOfferId: offer.offerId,
    },
    q.taskId,
    q.caller,
  );
}

async function order(
  q: Quoted,
  request: { type: 'PLACE_ORDER' | 'GET_ORDER' } | { type: 'CANCEL_ORDER'; orderId: string },
  caller = q.caller,
) {
  const payload = {
    contract: 'aen.order',
    version: '1.0',
    negotiationId: q.negotiationId,
    truthLabel: 'LIVE',
    ...request,
  } as OrderBuyerPayload;
  return shop.order(context(caller), {
    payload,
    messageId: randomUUID(),
    contextId: q.contextId,
    negotiationTaskId: q.taskId,
  } as never);
}

const price = (p: SellerPayload) => (p as Offer).unitPrice.amountCents;

describe('quotes', () => {
  it('asks the list price', async () => {
    expect((await quote()).payload).toMatchObject({
      type: 'OFFER',
      unitPrice: usd(45000),
    });
  });

  it.each([
    ['an unknown product', 'gold', 1],
    ['more than one', 'laptop-old', 2],
  ])('rejects %s', async (_, productId, quantity) => {
    expect((await quote('ann', productId, quantity)).payload).toMatchObject({
      outcome: 'REJECTED',
      reason: 'PRODUCT_NOT_AVAILABLE',
    });
  });
});

describe('the floor', () => {
  it('is never offered or agreed below, and the refusal says why', async () => {
    const q = await quote();
    let offer = q.payload as Offer;
    for (let round = 1; round <= 3; round++) {
      offer = (await counter(q, offer, 100)).payload as Offer;
      expect(offer.type).toBe('OFFER');
      expect(price(offer)).toBeGreaterThanOrEqual(35000);
      expect(offer.isFinal).toBe(round === 3);
    }
    await expect(async () => counter(q, offer, 100)).rejects.toThrow();
    expect(said.join('\n')).toContain('1.00 USD is below your minimum 350.00 USD');
    expect(said.every((line) => line.startsWith('SIMULATED as seller:'))).toBe(true);
  });

  it('is agreed exactly when asked for while the offer is at the floor', async () => {
    const q = await quote();
    const atFloor = (await counter(q, q.payload as Offer, 1)).payload as Offer;
    expect(price(atFloor)).toBe(35000);
    expect((await counter(q, atFloor, 35000)).payload).toMatchObject({
      outcome: 'AGREED',
      agreedTerms: { unitPrice: usd(35000) },
    });
  });

  it('agrees nothing on an expired offer', async () => {
    vi.useFakeTimers();
    const q = await quote();
    vi.advanceTimersByTime(3_600_000);
    expect((await accept(q)).payload).toMatchObject({ outcome: 'EXPIRED' });
    expect((await order(q, { type: 'PLACE_ORDER' })).result).toBe('REFUSED');
  });
});

describe('orders and stock', () => {
  it('sells one unit once, to the first of two buyers', async () => {
    const [ann, bob] = [await quote('ann'), await quote('bob')];
    await accept(ann);
    await accept(bob);
    const first = await order(ann, { type: 'PLACE_ORDER' });
    expect(first).toMatchObject({
      result: 'PLACED',
      order: { sellerAgentId: 'me', buyerAgentId: 'ann' },
    });
    expect((await order(ann, { type: 'PLACE_ORDER' })).result).toBe('ALREADY_ORDERED');
    expect(await order(bob, { type: 'PLACE_ORDER' })).toMatchObject({
      result: 'REFUSED',
      reason: 'INSUFFICIENT_STOCK',
    });
    expect((await quote('cat')).payload).toMatchObject({
      reason: 'PRODUCT_NOT_AVAILABLE',
    });
    expect(said.filter((line) => line.includes('order PLACED'))).toHaveLength(1);
  });

  it('returns the unit when an order is canceled', async () => {
    const q = await quote();
    await accept(q);
    const orderId = (await order(q, { type: 'PLACE_ORDER' })).order?.orderId as string;
    expect((await order(q, { type: 'CANCEL_ORDER', orderId })).result).toBe('CANCELED');
    expect((await order(q, { type: 'CANCEL_ORDER', orderId })).result).toBe('ALREADY_CANCELED');
    expect((await order(q, { type: 'GET_ORDER' })).order?.status).toBe('CANCELED');
    expect((await quote('bob')).payload.type).toBe('OFFER');
  });

  it('refuses an order after the order window', async () => {
    vi.useFakeTimers();
    const q = await quote();
    await accept(q);
    vi.advanceTimersByTime(25 * 3_600_000);
    expect(await order(q, { type: 'PLACE_ORDER' })).toMatchObject({
      result: 'REFUSED',
      reason: 'AGREEMENT_ORDER_WINDOW_EXPIRED',
    });
  });

  it('shows another caller nothing', async () => {
    const q = await quote('ann');
    expect(await shop.getTask(context('eve'), q.taskId)).toBeUndefined();
    await expect(async () => send(q.payload as never, q.taskId, 'eve')).rejects.toThrow();
    await expect(async () => shop.cancel(context('eve'), q.taskId)).rejects.toThrow();
    await expect(async () => order(q, { type: 'GET_ORDER' }, 'eve')).rejects.toThrow();
  });
});
