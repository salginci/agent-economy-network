// SPDX-License-Identifier: Apache-2.0
// T012 and T013: the two flows against the fake chain. SIMULATED; no network beyond loopback.
import type { PaymentBuyerPayload, PaymentPayload } from '@aen/agent-sdk';
import { afterEach, describe, expect, it } from 'vitest';
import { PAYEE, SELLER, BUYER, address, newPayment, tempDir } from './helpers.js';
import { createBuyerPayments, type PayResult } from '../src/buyerPayments.js';
import { rpcChain } from '../src/chain.js';
import { x402Facilitator } from '../src/facilitator.js';
import { createSellerPayments } from '../src/sellerPayments.js';
import { openPaymentStore, type PaymentRecord } from '../src/store.js';
import path from 'node:path';
import { world, type World } from './world.js';

let current: World | undefined;
afterEach(async () => {
  await current?.seller.idle();
  await current?.fake.close();
});
const start = async (options?: Parameters<typeof world>[0]) => (current = await world(options));

/** A payment whose submission the seller never received, to replay or alter. */
async function captured(w: World) {
  const order = w.order();
  w.faults.GET_PAYMENT = ['lose-request'];
  await w.buyer.pay(order);
  const payload = w.buyerStore().get('buyer', order.orderId)?.authorization as PaymentPayload;
  const submit = (change: PaymentPayload = payload, caller: string = BUYER) =>
    w.seller.handle(
      caller,
      {
        contract: 'aen.payment',
        version: '1.0',
        type: 'SUBMIT_PAYMENT',
        negotiationId: order.negotiationId,
        truthLabel: 'SIMULATED',
        orderId: order.orderId,
        paymentPayload: change,
      } as PaymentBuyerPayload,
      w.orders.get(order.orderId),
    );
  return { order, payload, submit };
}

describe('paying an order', () => {
  it('moves exactly the order total once; both sides verify it themselves', async () => {
    const w = await start();
    const order = w.order(200);
    const result = await w.buyer.pay(order);
    expect(result.record).toMatchObject({ state: 'SETTLED', amountCents: 200 });
    await w.seller.idle();
    w.pass(10);
    await w.seller.reconcileAll();
    const mine = w.sellerStore().get('seller', order.orderId);
    expect(mine).toMatchObject({ state: 'SETTLED' });
    expect(mine?.evidence?.transaction).toBe(result.record?.evidence?.transaction);
    expect(w.fake.control.transfers).toEqual([
      expect.objectContaining({ to: PAYEE, value: 2_000_000n }),
    ]);
    expect(w.seller.paid(order.orderId)).toBe(true);
    expect(result.message).toMatch(/SIMULATED.*Not delivered/);
    expect(result.record?.authorization).toBeUndefined();
  });

  it('signs and moves nothing again when asked a second time', async () => {
    const w = await start();
    const order = w.order();
    await w.buyer.pay(order);
    w.restartBuyer();
    await expect(w.buyer.pay(order)).resolves.toMatchObject({ record: { state: 'SETTLED' } });
    expect([w.signatures.count, w.fake.control.transfers.length]).toEqual([1, 1]);
  });

  it('pays nothing and signs nothing when the policy refuses', async () => {
    for (const [policy, cents] of [
      [{ maxPerPaymentCents: 100 }, 200],
      [{ payees: [] }, 200],
      [{ payees: [{ agentId: SELLER, address: address('9'), label: 'x' }] }, 200],
    ] as const) {
      const w = await start({ policy });
      const result = await w.buyer.pay(w.order(cents));
      expect(result.record?.state).toBe('REFUSED');
      expect(result.message).toContain('nothing signed');
      expect([w.signatures.count, w.fake.control.transfers.length]).toEqual([0, 0]);
      await w.fake.close();
    }
  });

  it('checks the seller and the price before an order is placed', async () => {
    const w = await start();
    await expect(w.buyer.precheck(SELLER, 500)).resolves.toEqual({ ok: true });
    await expect(w.buyer.precheck(SELLER, 501)).resolves.toMatchObject({
      reason: 'OVER_PAYMENT_LIMIT',
    });
    await expect(w.buyer.precheck('someone', 100)).resolves.toMatchObject({
      reason: 'SELLER_NOT_ALLOWED',
    });
    w.fake.control.rpcDown = true;
    await expect(w.buyer.precheck(SELLER, 100)).resolves.toMatchObject({
      reason: 'BALANCE_UNREADABLE',
    });
  });

  it('refuses terms that differ from its own order', async () => {
    const w = await start();
    const order = w.order(200);
    w.orders.set(order.orderId, {
      ...(w.orders.get(order.orderId) as never as object),
      amountCents: 300,
    } as never);
    await expect(w.buyer.pay(order)).rejects.toThrow('do not match your order');
    expect(w.signatures.count).toBe(0);
  });

  it('never signs a second time after a crash between reserving and storing the signature', async () => {
    const w = await start();
    const order = w.order();
    const sign = w.signer.sign;
    w.signer.sign = () => Promise.reject(new Error('crash'));
    await expect(w.buyer.pay(order)).rejects.toThrow('crash');
    w.signer.sign = sign;
    w.restartBuyer();
    await expect(w.buyer.pay(order)).resolves.toMatchObject({ record: { state: 'AUTHORIZED' } });
    expect([w.signatures.count, w.fake.control.submissions.length]).toEqual([1, 0]);
    w.pass(1000);
    await expect(w.buyer.pay(order)).resolves.toMatchObject({ record: { state: 'EXPIRED' } });
  });

  it('waits for a bounded time, keeping the amount counted', async () => {
    const w = await start();
    w.fake.control.settleFaults.push('drop');
    const before = w.clock.ms;
    const result = await w.buyer.pay(w.order());
    expect(result.record?.state).toBe('SUBMITTED');
    expect(result.message).toContain('stays counted');
    expect(w.clock.ms - before).toBeLessThanOrEqual(62_000);
    expect(w.buyerStore().countedCents()).toBe(200);
  });

  it('retries a busy seller', async () => {
    const w = await start();
    w.faults.GET_PAYMENT_TERMS = ['busy', 'busy'];
    await expect(w.buyer.pay(w.order())).resolves.toMatchObject({ record: { state: 'SETTLED' } });
  });
});

describe('what the seller accepts', () => {
  it('leaves the order payable after any wrong submission', async () => {
    const w = await start();
    const { order, payload, submit } = await captured(w);
    const auth = payload.payload.authorization;
    const altered = (a: Partial<typeof auth>, rest: Partial<PaymentPayload> = {}) => ({
      ...payload,
      ...rest,
      payload: { ...payload.payload, authorization: { ...auth, ...a } },
    });
    const wrong = [
      altered({ to: address('9') }),
      altered({ value: '1' }),
      altered({ validBefore: String(Number(auth.validBefore) + 1) }),
      altered({ validAfter: '1' }),
      altered({ nonce: `0x${'0'.repeat(64)}` }),
      altered({ from: address('8') }),
      altered({}, { accepted: { ...payload.accepted, network: 'eip155:8453' } }),
      altered({}, { accepted: { ...payload.accepted, asset: address('7') } }),
      altered({}, { resource: { url: 'urn:aen:order:other' } }),
    ];
    for (const change of wrong)
      await expect(submit(change)).resolves.toMatchObject({ result: 'REFUSED' });
    const forged = {
      ...payload,
      payload: { ...payload.payload, signature: `0x${'1'.repeat(130)}` },
    };
    await expect(submit(forged)).resolves.toMatchObject({ reason: 'SIGNATURE_INVALID' });
    await expect(submit(payload, 'someone-else')).resolves.toMatchObject({
      reason: 'ORDER_NOT_PAYABLE',
    });
    expect(w.sellerStore().gate(order.orderId)?.state).toBe('OPEN');
    await expect(submit()).resolves.toMatchObject({ result: 'PENDING' });
  });

  it('answers at once and submits once for identical submissions', async () => {
    const w = await start();
    w.fake.control.settleFaults.push('timeout-before');
    const { submit } = await captured(w);
    const answers = await Promise.all([submit(), submit(), submit()]);
    expect(answers.map((a) => a.result)).toEqual(['PENDING', 'PENDING', 'PENDING']);
    await w.seller.idle();
    await submit();
    await w.seller.idle();
    expect(w.fake.control.submissions).toHaveLength(1);
  });

  it('decides a payment against a cancellation exactly once, in either order', async () => {
    const w = await start();
    const paid = await captured(w);
    await paid.submit();
    expect(w.cancel(paid.order.orderId)).toBe(false);
    expect(
      w
        .sellerStore()
        .events(paid.order.orderId)
        .map((e) => e.type),
    ).toContain('ORDER_CANCEL_REFUSED');

    const canceled = await captured(w);
    expect(w.cancel(canceled.order.orderId)).toBe(true);
    await expect(canceled.submit()).resolves.toMatchObject({ reason: 'ORDER_NOT_PAYABLE' });
    await w.seller.idle();
    expect(w.fake.control.submissions).toHaveLength(1);
  });

  it('lets a cancellation that arrives during the signature check win the gate', async () => {
    const w = await start();
    const { order, submit } = await captured(w);
    const answer = submit();
    expect(w.cancel(order.orderId)).toBe(true);
    await expect(answer).resolves.toMatchObject({ result: 'REFUSED' });
    await w.seller.idle();
    expect(w.fake.control.submissions).toHaveLength(0);
  });

  it('does not submit within 30 seconds of expiry, or for an order it has forgotten', async () => {
    const w = await start();
    const late = await captured(w);
    w.pass(871);
    await expect(late.submit()).resolves.toMatchObject({ reason: 'WINDOW_CLOSED' });
    const forgotten = await captured(w);
    w.orders.clear();
    w.restartSeller();
    await expect(forgotten.submit()).resolves.toMatchObject({ reason: 'ORDER_NOT_PAYABLE' });
    expect(w.fake.control.submissions).toHaveLength(0);
  });
});

describe('AC-05: terms naming mainnet', () => {
  it('are refused before anything is recorded or signed', async () => {
    const w = await start();
    const order = w.order();
    const real = w.buyerStore();
    for (const change of [
      { network: 'eip155:8453' },
      { asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
    ]) {
      const buyer = createBuyerPayments({
        store: real,
        chain: rpcChain(w.fake.url),
        signer: w.signer,
        policyFile: w.policyFile,
        truthLabel: 'SIMULATED',
        buyerAgentId: BUYER,
        now: () => w.clock.ms,
        send: async (ref, request) => {
          const answer = await w.seller.handle(
            BUYER,
            {
              contract: 'aen.payment',
              version: '1.0',
              negotiationId: ref.negotiationId,
              truthLabel: ref.truthLabel,
              ...request,
            } as PaymentBuyerPayload,
            w.orders.get(order.orderId),
          );
          if (answer.result !== 'TERMS') return answer;
          const [terms] = answer.paymentRequired.accepts;
          return {
            ...answer,
            paymentRequired: { ...answer.paymentRequired, accepts: [{ ...terms, ...change }] },
          };
        },
      });
      await expect(buyer.pay(order)).rejects.toThrow('only Base Sepolia');
    }
    expect(w.signatures.count).toBe(0);
    expect(real.get('buyer', order.orderId)).toBeUndefined();
  });
});

describe('the limit after an abandoned payment', () => {
  it('is freed at the next purchase once the chain proves it expired, not before', async () => {
    const w = await start({ policy: { maxPer24hCents: 200 } });
    w.fake.control.settleFaults.push('drop');
    await w.buyer.pay(w.order(200));
    await expect(w.buyer.precheck(SELLER, 100)).resolves.toMatchObject({
      reason: 'OVER_DAILY_LIMIT',
    });
    w.pass(920);
    w.restartBuyer();
    await expect(w.buyer.precheck(SELLER, 100)).resolves.toEqual({ ok: true });
  });
});

describe('what the owner is shown', () => {
  it('keeps the facilitator refusal reason on the record and audit trail, without the payload', async () => {
    const w = await start();
    w.fake.control.verifyInvalid = true;
    w.fake.control.verifyReason = 'invalid_exact_evm_signature';
    const order = w.order();
    await w.buyer.pay(order);
    await w.seller.idle();
    const record = w.sellerStore().get('seller', order.orderId) as PaymentRecord;
    expect(record).toMatchObject({
      state: 'FAILED',
      reason: 'FACILITATOR_REFUSED',
      facilitatorReason: 'invalid_exact_evm_signature',
    });
    expect(w.seller.describe(record)).toContain('facilitator: invalid_exact_evm_signature');
    const events = w.sellerStore().events(order.orderId);
    expect(events.at(-1)).toMatchObject({ facilitatorReason: 'invalid_exact_evm_signature' });
    expect(JSON.stringify(events)).not.toContain(record.authorization?.payload.signature);
  });

  it('names the chain and mode, with an explorer link for testnet only', async () => {
    const w = await start();
    const order = w.order();
    await w.buyer.pay(order);
    const simulated = w.buyer.status()[0] as PayResult;
    expect(w.buyer.mode).toBe('SIMULATED');
    expect(simulated.message).toContain('SIMULATED chain (stand-in for eip155:84532)');
    expect(simulated.message).not.toContain('basescan');

    // A testnet record written by hand: nothing is signed or sent for it.
    const transaction = `0x${'c'.repeat(64)}`;
    const store = openPaymentStore(path.join(tempDir(), 'live.sqlite'));
    for (const role of ['buyer', 'seller'] as const) {
      const { orderId } = store.create(newPayment({ role, truthLabel: 'LIVE' }));
      if (role === 'buyer') store.move(role, orderId, 'AUTHORIZED');
      store.move(role, orderId, 'SUBMITTED');
      store.move(role, orderId, 'SETTLED', {
        evidence: {
          transaction,
          blockNumber: '1',
          blockHash: '0x0',
          confirmations: '25',
          verifiedAt: new Date().toISOString(),
          truthLabel: 'LIVE',
        },
      });
    }
    const unused = { chain: rpcChain(w.fake.url), store, truthLabel: 'LIVE' } as const;
    const buyer = createBuyerPayments({
      ...unused,
      signer: w.signer,
      send: () => Promise.reject(new Error('not used')),
      policyFile: w.policyFile,
      buyerAgentId: BUYER,
    });
    const seller = createSellerPayments({
      ...unused,
      facilitator: x402Facilitator(w.fake.url),
      payTo: PAYEE,
      agentId: SELLER,
    });
    const [mine] = buyer.status() as [PayResult];
    const [theirs] = seller.status() as [PaymentRecord];
    for (const line of [mine.message, seller.describe(theirs)]) {
      expect(line).toContain('TESTNET');
      expect(line).toContain('eip155:84532');
      expect(line).toContain(`https://sepolia.basescan.org/tx/${transaction}`);
      expect(line).not.toContain('SIMULATED');
    }
    expect([buyer.mode, seller.mode]).toEqual(['TESTNET', 'TESTNET']);
  });
});
