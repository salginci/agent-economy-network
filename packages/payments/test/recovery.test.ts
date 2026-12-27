// SPDX-License-Identifier: Apache-2.0
// T017: both sides converge after any interruption, and nothing uncertain is ever submitted again. SIMULATED.
import type { PaymentRecord } from '../src/store.js';
import { MAX_AUTOMATIC_CHECKS } from '../src/sellerPayments.js';
import type { PaymentPayload } from '@aen/agent-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { world, type World } from './world.js';

let current: World | undefined;
afterEach(async () => {
  await current?.seller.idle();
  await current?.fake.close();
});
const start = async () => (current = await world());

/** Let a few blocks pass and have both sides look again. */
async function settleDown(w: World) {
  await w.seller.idle();
  w.pass(10);
  await w.seller.reconcileAll();
  await w.buyer.resume();
  // The seller's own timer, after the buyer's last request.
  await w.seller.idle();
  w.pass(10);
  await w.seller.reconcileAll();
}
const states = (w: World, orderId: string) => [
  w.buyerStore().get('buyer', orderId)?.state,
  w.sellerStore().get('seller', orderId)?.state,
];
/** After the window has passed by more than the confirmation depth. */
const expire = (w: World) => w.pass(920);

describe('a lost answer or a restart', () => {
  it('AC-04: reuses the same authorization and ends with exactly one transfer', async () => {
    const w = await start();
    const order = w.order();
    w.faults.SUBMIT_PAYMENT = ['lose-answer'];
    const first = await w.buyer.pay(order);
    expect(first.record?.state).toBe('UNKNOWN');
    const stored = w.buyerStore().get('buyer', order.orderId)?.authorization;
    w.restartBuyer();
    await settleDown(w);
    expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
    for (const request of w.sent)
      if (request.type === 'SUBMIT_PAYMENT') expect(request.paymentPayload).toEqual(stored);
    expect([w.signatures.count, w.fake.control.transfers.length]).toEqual([1, 1]);
  });

  it('sends the stored payload again when the seller never received it', async () => {
    const w = await start();
    const order = w.order();
    w.faults.SUBMIT_PAYMENT = ['lose-request'];
    await w.buyer.pay(order);
    w.restartBuyer();
    await settleDown(w);
    expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
    expect([w.signatures.count, w.fake.control.transfers.length]).toEqual([1, 1]);
  });

  it('finishes after the seller restarts, from its durable record', async () => {
    const w = await start();
    const order = w.order();
    w.fake.control.settleFaults.push('pending');
    await w.buyer.pay(order);
    w.orders.clear();
    w.restartSeller();
    w.fake.mine();
    await settleDown(w);
    expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
    expect(w.fake.control.submissions).toHaveLength(1);
  });
});

describe('a late check', () => {
  it('settles both records when first looked at long after the log limit', async () => {
    const w = await start();
    const order = w.order();
    w.fake.control.settleFaults.push('pending');
    await w.buyer.pay(order);
    w.fake.mine();
    // Thousands of fake blocks later, after restarts on both sides.
    w.pass(850);
    w.restartBuyer();
    w.restartSeller();
    await settleDown(w);
    expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
    for (const [from, to] of w.fake.control.logQueries)
      expect(to - from + 1n).toBeLessThanOrEqual(200n);
    expect(w.fake.control.logQueries.length).toBeGreaterThan(2);
  });
});

describe('a search that stays incomplete', () => {
  it('is retried ever more slowly, then stops, with everything still held', async () => {
    const w = await start();
    const order = w.order();
    w.fake.control.settleFaults.push('pending');
    await w.buyer.pay(order);
    w.fake.mine();
    w.fake.control.hideLogs = true;
    w.pass(2000);
    w.restartSeller();
    w.fake.control.stateReads.length = 0;
    const attempts: number[] = [];
    // A timer every five seconds for an hour and a half.
    for (let tick = 0; tick < 1080; tick++) {
      const before = w.fake.control.logQueries.length;
      await w.seller.reconcileAll();
      expect(await w.seller.release(order.orderId)).toBe(false);
      if (w.fake.control.logQueries.length > before) attempts.push(w.clock.ms);
      w.clock.ms += 5000;
    }
    expect(attempts).toHaveLength(MAX_AUTOMATIC_CHECKS);
    const gaps = attempts.slice(1).map((at, i) => at - (attempts[i] as number));
    expect(gaps).toEqual([...gaps].sort((a, b) => a - b));
    expect(Math.max(...gaps)).toBeLessThanOrEqual(5 * 60_000);
    // Held, not "not paid": no release, no cancellation, no second signature.
    expect(states(w, order.orderId)[1]).not.toBe('EXPIRED');
    expect(w.seller.cancelOrder(order.orderId)).toBe(false);
    await w.buyer.resume();
    expect(states(w, order.orderId)[0]).not.toBe('EXPIRED');
    expect(w.signatures.count).toBe(1);
    // The owner can see which payment needs attention, on both sides.
    const [mine] = w.buyer.status();
    const [theirs] = w.seller.status() as [PaymentRecord];
    for (const line of [mine?.message ?? '', w.seller.describe(theirs)]) {
      expect(line).toContain('VERIFICATION_PENDING since');
      expect(line).toContain('does not mean unpaid');
    }
    expect(w.seller.describe(theirs)).toContain(order.orderId);

    // A restart, or `payments resume`, looks again.
    w.fake.control.hideLogs = false;
    w.restartSeller();
    await settleDown(w);
    expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
    expect(w.seller.describe(w.seller.status()[0] as PaymentRecord)).not.toContain('PENDING');
  });

  it('submits nothing while the chain cannot be checked', async () => {
    const w = await start();
    const order = w.order();
    w.faults.SUBMIT_PAYMENT = ['lose-request'];
    await w.buyer.pay(order);
    const submissions = () => w.sent.filter((s) => s.type === 'SUBMIT_PAYMENT').length;
    expect(submissions()).toBe(1);
    w.fake.control.rpcDown = true;
    await w.buyer.resume();
    expect(submissions()).toBe(1);
    w.fake.control.rpcDown = false;
    await w.buyer.resume();
    expect(submissions()).toBe(2);
    expect(w.signatures.count).toBe(1);
  });

  it('tells the buyer it is pending, and slows the buyer down', async () => {
    const w = await start();
    const order = w.order();
    w.fake.control.hideLogs = true;
    const result = await w.buyer.pay(order);
    expect(result.message).toContain('VERIFICATION_PENDING');
    expect(result.message).not.toContain('not paid:');
    // One minute of waiting: far fewer than one search a second.
    expect(w.sent.filter((s) => s.type === 'GET_PAYMENT').length).toBeLessThan(15);
    expect(w.signatures.count).toBe(1);
  });
});

describe('an unknown outcome', () => {
  for (const fault of ['timeout-before', 'timeout-after', 'error', 'lie', 'drop'] as const)
    it(`is never submitted again (${fault})`, async () => {
      const w = await start();
      const order = w.order();
      w.fake.control.settleFaults.push(fault);
      await w.buyer.pay(order);
      for (let i = 0; i < 3; i++) await settleDown(w);
      w.restartSeller();
      await settleDown(w);
      expect(w.fake.control.submissions).toHaveLength(1);
      const transferred = fault === 'timeout-after';
      if (transferred) expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
      else {
        expect(w.buyerStore().countedCents()).toBe(200);
        expire(w);
        await settleDown(w);
        expect(states(w, order.orderId)).toEqual(['EXPIRED', 'EXPIRED']);
        expect(w.buyerStore().countedCents()).toBe(0);
      }
      expect(w.fake.control.transfers).toHaveLength(transferred ? 1 : 0);
    });

  it('records a transfer that lands after the buyer stopped waiting', async () => {
    const w = await start();
    const order = w.order();
    w.fake.control.settleFaults.push('pending');
    await expect(w.buyer.pay(order)).resolves.toMatchObject({ record: { state: 'SUBMITTED' } });
    w.fake.mine();
    await settleDown(w);
    expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
  });

  it('holds everything while the chain cannot be read', async () => {
    const w = await start();
    const order = w.order();
    w.fake.control.settleFaults.push('drop');
    await w.buyer.pay(order);
    expire(w);
    w.fake.control.rpcDown = true;
    await settleDown(w);
    expect(states(w, order.orderId)).not.toContain('EXPIRED');
    expect(w.buyerStore().countedCents()).toBe(200);
  });
});

describe('a proven failure', () => {
  it('sends the same authorization again after a revert seen on chain', async () => {
    const w = await start();
    const order = w.order();
    w.fake.control.settleFaults.push('revert');
    await w.buyer.pay(order);
    await w.seller.idle();
    w.pass(10);
    await w.seller.reconcileAll();
    expect(states(w, order.orderId)[1]).toBe('FAILED');
    await w.buyer.resume();
    await settleDown(w);
    expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
    expect(w.fake.control.submissions).toHaveLength(2);
    expect(new Set(w.fake.control.submissions).size).toBe(1);
    expect([w.signatures.count, w.fake.control.transfers.length]).toEqual([1, 1]);
  });

  it('counts a refusal by verify as certain: nothing was broadcast', async () => {
    const w = await start();
    const order = w.order();
    w.fake.control.verifyInvalid = true;
    await w.buyer.pay(order);
    await w.seller.idle();
    expect(states(w, order.orderId)[1]).toBe('FAILED');
    w.fake.control.verifyInvalid = false;
    await w.buyer.resume();
    await settleDown(w);
    expect(states(w, order.orderId)).toEqual(['SETTLED', 'SETTLED']);
    expect(w.fake.control.transfers).toHaveLength(1);
  });
});

describe('cancellation does not revoke an authorization', () => {
  /** The seller received the signed payload, but the order was canceled first. */
  async function lostRace(w: World) {
    const order = w.order();
    w.faults.SUBMIT_PAYMENT = ['lose-request'];
    await w.buyer.pay(order);
    const payload = w.buyerStore().get('buyer', order.orderId)?.authorization as PaymentPayload;
    expect(w.cancel(order.orderId)).toBe(true);
    await expect(w.buyer.resume()).resolves.toMatchObject([
      { message: expect.stringContaining('does not revoke') },
    ]);
    return { order, payload };
  }

  it('lets a dishonest holder still transfer, which the buyer then records as paid', async () => {
    const w = await start();
    const { order, payload } = await lostRace(w);
    expect(w.buyer.exposure(order.orderId)).toBeDefined();
    await expect(w.fake.execute(payload)).resolves.toBe(true);
    w.pass(10);
    await w.buyer.resume();
    expect(states(w, order.orderId)[0]).toBe('SETTLED');
    expect(w.orders.get(order.orderId)?.canceled).toBe(true);
  });

  it('keeps the amount counted until the authorization expires', async () => {
    const w = await start();
    const { order, payload } = await lostRace(w);
    expect(w.buyerStore().countedCents()).toBe(200);
    expire(w);
    await expect(w.fake.execute(payload)).resolves.toBe(false);
    await w.buyer.resume();
    expect(states(w, order.orderId)[0]).toBe('EXPIRED');
  });

  it('records a revocation made on chain, which only the payer can sign', async () => {
    const w = await start();
    const { order, payload } = await lostRace(w);
    const { from, nonce } = payload.payload.authorization;
    expect(w.fake.revoke(from, nonce)).toBe(true);
    await expect(w.fake.execute(payload)).resolves.toBe(false);
    expire(w);
    await w.buyer.resume();
    expect(w.buyerStore().get('buyer', order.orderId)).toMatchObject({
      state: 'EXPIRED',
      reason: 'CANCELED_ON_CHAIN',
    });
  });
});

describe('release of an unpaid order', () => {
  it('waits for the seller clock and a confirmed block past expiry, and happens once', async () => {
    const w = await start();
    const order = w.order();
    w.pass(900);
    await expect(w.seller.release(order.orderId)).resolves.toBe(false);
    w.pass(3);
    await expect(w.seller.release(order.orderId)).resolves.toBe(false);
    w.pass(10);
    w.fake.control.rpcDown = true;
    await expect(w.seller.release(order.orderId)).resolves.toBe(false);
    w.fake.control.rpcDown = false;
    // Not asked again at once: a failed read is retried after a pause.
    await expect(w.seller.release(order.orderId)).resolves.toBe(false);
    w.pass(5);
    await expect(w.seller.release(order.orderId)).resolves.toBe(true);
    await expect(w.seller.release(order.orderId)).resolves.toBe(false);
  });

  it('never releases a paid order, or one whose outcome is not yet proven', async () => {
    const w = await start();
    const paid = w.order();
    await w.buyer.pay(paid);
    await settleDown(w);
    const unsure = w.order();
    w.fake.control.settleFaults.push('drop');
    await w.buyer.pay(unsure);
    w.pass(899 - 60);
    await expect(w.seller.release(unsure.orderId)).resolves.toBe(false);
    expire(w);
    await expect(w.seller.release(paid.orderId)).resolves.toBe(false);
    await expect(w.seller.release(unsure.orderId)).resolves.toBe(true);
  });
});

describe('audit trail', () => {
  it('AC-07: every transition is in both trails and joins to the order and negotiation', async () => {
    const w = await start();
    const order = w.order();
    await w.buyer.pay(order);
    await settleDown(w);
    const types = (s: ReturnType<World['buyerStore']>) =>
      s.events(order.orderId).map((e) => {
        expect(e.negotiationId).toBe(order.negotiationId);
        expect(e.truthLabel).toBe('SIMULATED');
        return e.type;
      });
    expect(types(w.buyerStore())).toEqual([
      'PAYMENT_TERMS_ISSUED',
      'PAYMENT_AUTHORIZED',
      'PAYMENT_SUBMITTED',
      'PAYMENT_SETTLED',
    ]);
    expect(types(w.sellerStore())).toEqual([
      'PAYMENT_TERMS_ISSUED',
      'PAYMENT_SUBMITTED',
      'PAYMENT_SETTLED',
    ]);
  });
});
