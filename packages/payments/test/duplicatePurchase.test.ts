// SPDX-License-Identifier: Apache-2.0
// No second purchase of the same product from the same seller while a payment for it is unresolved.
// SIMULATED: loopback fake chain, throwaway keys, controlled clock.
import { afterEach, describe, expect, it } from 'vitest';
import type { OrderToPay } from '../src/buyerPayments.js';
import { rpcChain } from '../src/chain.js';
import { unresolvedPayments } from '../src/policy.js';
import { unresolvedPurchase } from '../src/reconcile.js';
import { SELLER } from './helpers.js';
import { world, type World } from './world.js';

let current: World | undefined;
afterEach(async () => {
  await current?.seller.idle();
  await current?.fake.close();
});

const OTHER_SELLER = '01900000-0000-7000-8000-0000000000ff';
const find = (w: World, seller = SELLER, product = 'apples') =>
  unresolvedPurchase(w.buyerStore(), rpcChain(w.fake.url), seller, product, () => w.clock.ms);

/** A first purchase of apples whose outcome stays open: the facilitator accepts and nothing is mined. */
async function open() {
  const w = (current = await world({ policy: { maxPer24hCents: 1000 } }));
  const order = w.order();
  w.fake.control.settleFaults.push('pending');
  await w.buyer.pay(order);
  return { w, order };
}
const again = (w: World, order: OrderToPay, productId = order.productId) => ({
  ...w.order(),
  productId,
});

describe('an unresolved payment', () => {
  it('forbids the same product from the same seller, and only that', async () => {
    const { w, order } = await open();
    await expect(find(w)).resolves.toMatchObject({ orderId: order.orderId });
    await expect(find(w, SELLER, 'pears')).resolves.toBeUndefined();
    await expect(find(w, OTHER_SELLER)).resolves.toBeUndefined();
    expect(unresolvedPayments(w.buyerStore(), OTHER_SELLER, 'apples')).toHaveLength(0);
  });

  it('gets no second signature, even if an order was placed regardless', async () => {
    const { w, order } = await open();
    const second = again(w, order);
    const result = await w.buyer.pay(second);
    expect(result.record).toMatchObject({ state: 'REFUSED', reason: 'PAYMENT_UNRESOLVED' });
    expect(w.signatures.count).toBe(1);
    // The refused one holds nothing and counts for nothing.
    expect(w.buyerStore().countedCents()).toBe(200);
    // Another product is paid for as usual.
    await w.buyer.pay(again(w, order, 'pears'));
    expect(w.signatures.count).toBe(2);
  });

  it('lifts once the payment is verified settled, and not before the depth', async () => {
    const { w } = await open();
    w.fake.mine();
    await expect(find(w)).resolves.toBeDefined();
    w.pass(10);
    await expect(find(w)).resolves.toBeUndefined();
  });

  it('lifts once the authorization can provably never transfer', async () => {
    const { w } = await open();
    w.pass(800);
    await expect(find(w)).resolves.toBeDefined();
    w.pass(200);
    await expect(find(w)).resolves.toBeUndefined();
  });

  it('stays after a facilitator refusal until the authorization has expired', async () => {
    const w = (current = await world());
    w.fake.control.verifyInvalid = true;
    await w.buyer.pay(w.order());
    await w.buyer.resume();
    await expect(find(w)).resolves.toBeDefined();
    w.pass(1000);
    await expect(find(w)).resolves.toBeUndefined();
  });

  it('stays while the chain cannot be read or searched, however long', async () => {
    const { w } = await open();
    w.fake.control.rpcDown = true;
    w.pass(100_000);
    await expect(find(w)).resolves.toMatchObject({
      verificationPendingSince: expect.any(String),
    });
  });

  it('stays through an incomplete search, and is remembered across a restart', async () => {
    const { w, order } = await open();
    w.fake.mine();
    w.fake.control.hideLogs = true;
    w.pass(100);
    await expect(find(w)).resolves.toMatchObject({
      orderId: order.orderId,
      verificationPendingSince: expect.any(String),
    });
    w.restartBuyer();
    const result = await w.buyer.pay(again(w, order));
    expect(result.record?.reason).toBe('PAYMENT_UNRESOLVED');
    expect(w.signatures.count).toBe(1);
    w.fake.control.hideLogs = false;
    await expect(find(w)).resolves.toBeUndefined();
  });
});
