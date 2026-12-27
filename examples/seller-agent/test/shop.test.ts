// SPDX-License-Identifier: Apache-2.0
// The example seller's own behaviour (EXT-01, EXT-02): prices, ownership, rounds, expiry, orders, stock.
import type { BuyerPayload, OrderBuyerPayload, SellerPayload } from '@aen/agent-sdk';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ShopModule from '../shop.js';

type Shop = typeof ShopModule;
let shop: Shop;
beforeEach(async () => {
  vi.resetModules(); // a fresh process: empty memory
  shop = await import('../shop.js');
  shop.setSellerId('seller');
});
afterEach(() => vi.useRealTimers());

const context = (callerAgentId = 'buyer') => ({ callerAgentId, assertFresh: () => undefined });
const envelope = (negotiationId: string) =>
  ({ contract: 'aen.negotiation', version: '1.0', negotiationId, truthLabel: 'LIVE' }) as const;
const usd = (amountCents: number) => ({ amountCents, currency: 'USD' }) as const;

async function send(payload: BuyerPayload, taskId?: string, caller?: string) {
  return shop.handlers.negotiate(context(caller), {
    payload,
    messageId: randomUUID(),
    ...(taskId === undefined ? {} : { taskId }),
  } as never);
}

async function quote(quantity = 2, productId = 'oat-milk') {
  const negotiationId = randomUUID();
  const reply = await send({
    ...envelope(negotiationId),
    type: 'QUOTE_REQUEST',
    productId,
    quantity,
  });
  return { negotiationId, ...reply };
}

type Offer = Extract<SellerPayload, { type: 'OFFER' }>;
const offerOf = (p: SellerPayload) => p as Offer;

async function counter(q: Awaited<ReturnType<typeof quote>>, offer: Offer, cents: number) {
  const now = Date.now();
  return send(
    {
      ...envelope(q.negotiationId),
      type: 'COUNTER_OFFER',
      counterOfferId: randomUUID(),
      inResponseTo: offer.offerId,
      round: offer.round + 1,
      unitPrice: usd(cents),
      totalPrice: usd(cents * offer.quantity),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 300_000).toISOString(),
    },
    q.taskId,
  );
}

const accept = async (q: Awaited<ReturnType<typeof quote>>) =>
  send(
    { ...envelope(q.negotiationId), type: 'ACCEPT', acceptsOfferId: offerOf(q.payload).offerId },
    q.taskId,
  );

type OrderRequest = 'PLACE_ORDER' | 'GET_ORDER' | { cancel: string };
async function order(q: Awaited<ReturnType<typeof quote>>, request: OrderRequest, caller?: string) {
  const payload = {
    contract: 'aen.order',
    version: '1.0',
    negotiationId: q.negotiationId,
    truthLabel: 'LIVE',
    ...(typeof request === 'string'
      ? { type: request }
      : { type: 'CANCEL_ORDER', orderId: request.cancel }),
  } as OrderBuyerPayload;
  return shop.handlers.order(context(caller), {
    payload,
    contextId: q.contextId,
    negotiationTaskId: q.taskId,
  } as never);
}

describe('negotiation', () => {
  it('offers the list price, meets half way, and never goes below its floor', async () => {
    const q = await quote();
    expect(offerOf(q.payload).unitPrice.amountCents).toBe(400);
    const second = await counter(q, offerOf(q.payload), 100);
    expect(offerOf(second.payload).unitPrice.amountCents).toBe(300);
  });

  it('agrees to a price close to its offer', async () => {
    const q = await quote();
    const reply = await counter(q, offerOf(q.payload), 390);
    expect(reply.payload).toMatchObject({
      outcome: 'AGREED',
      agreedTerms: { unitPrice: usd(390) },
    });
  });

  it('refuses a product it does not sell', async () => {
    const q = await quote(1, 'gold');
    expect(q.payload).toMatchObject({ outcome: 'REJECTED', reason: 'PRODUCT_NOT_AVAILABLE' });
  });

  it('hides a negotiation from every other caller', async () => {
    const q = await quote();
    expect(await shop.handlers.getTask(context('intruder'), q.taskId)).toBeUndefined();
    expect(() => shop.handlers.cancel(context('intruder'), q.taskId)).toThrow();
    await expect(
      send(
        {
          ...envelope(q.negotiationId),
          type: 'ACCEPT',
          acceptsOfferId: offerOf(q.payload).offerId,
        },
        q.taskId,
        'intruder',
      ),
    ).rejects.toThrow();
  });

  it('refuses an answer to a superseded offer, and a fourth counteroffer', async () => {
    const q = await quote();
    let offer = offerOf(q.payload);
    const first = offer;
    for (let round = 1; round <= 3; round++)
      offer = offerOf((await counter(q, offer, 100)).payload);
    expect(offer.isFinal).toBe(true);
    await expect(counter(q, offer, 100)).rejects.toThrow();
    await expect(counter(q, first, 100)).rejects.toThrow();
  });

  it('expires an offer after five minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const q = await quote();
    vi.setSystemTime(Date.now() + 301_000);
    expect((await accept(q)).payload).toMatchObject({ outcome: 'EXPIRED' });
  });

  it('cancels an open negotiation once', async () => {
    const q = await quote();
    const canceled = await shop.handlers.cancel(context(), q.taskId);
    expect(canceled.payload).toMatchObject({ outcome: 'CANCELED' });
    expect(() => shop.handlers.cancel(context(), q.taskId)).toThrow();
  });
});

describe('orders', () => {
  it('places one order per agreement, shows it and cancels it', async () => {
    const q = await quote();
    expect(await order(q, 'PLACE_ORDER')).toMatchObject({
      result: 'REFUSED',
      reason: 'NEGOTIATION_NOT_AGREED',
    });
    await accept(q);
    const placed = await order(q, 'PLACE_ORDER');
    expect(placed.result).toBe('PLACED');
    expect((await order(q, 'PLACE_ORDER')).result).toBe('ALREADY_ORDERED');
    expect((await order(q, 'GET_ORDER')).order?.status).toBe('PLACED');
    const orderId = placed.order?.orderId as string;
    expect((await order(q, { cancel: orderId })).result).toBe('CANCELED');
    expect((await order(q, { cancel: orderId })).result).toBe('ALREADY_CANCELED');
  });

  it('never oversells, and returns stock on cancellation', async () => {
    const agreed = async () => {
      const q = await quote(15);
      await accept(q);
      return q;
    };
    const first = await agreed();
    const second = await agreed();
    const placed = await order(first, 'PLACE_ORDER');
    expect((await order(second, 'PLACE_ORDER')).reason).toBe('INSUFFICIENT_STOCK');
    await order(first, { cancel: placed.order?.orderId as string });
    expect((await order(second, 'PLACE_ORDER')).result).toBe('PLACED');
  });

  it('refuses another caller and an agreement older than 24 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const q = await quote();
    await accept(q);
    await expect(async () => order(q, 'PLACE_ORDER', 'intruder')).rejects.toThrow();
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    expect((await order(q, 'PLACE_ORDER')).reason).toBe('AGREEMENT_ORDER_WINDOW_EXPIRED');
  });

  it('forgets everything on restart: the documented in-memory limitation', async () => {
    const q = await quote();
    await accept(q);
    await order(q, 'PLACE_ORDER');
    vi.resetModules();
    shop = await import('../shop.js');
    await expect(async () => order(q, 'GET_ORDER')).rejects.toThrow();
  });
});
