// SPDX-License-Identifier: Apache-2.0
// M1 (Feature 009 T015): discover, negotiate, order, pay and verify on both sides. SIMULATED chain.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAY_TO, paymentWorld, type PaymentWorld } from './paymentAgents.js';

let w: PaymentWorld;
beforeAll(async () => {
  w = await paymentWorld(['buyer']);
}, 180_000);
afterAll(() => w?.close());

describe('a signed agent pays another', () => {
  it('AC-02 and AC-07 (SIMULATED): both sides record one transfer of the agreed total', async () => {
    const result = await w.buy('buyer');
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`seller ${w.sellerId} selected`);
    const [, orderId, price] =
      /order PLACED (\S+): sticker-pack at ([\d.]+) USD/.exec(result.output) ?? [];
    const transaction =
      /SIMULATED as buyer: payment: paid [\d.]+ USDC on the SIMULATED chain \(stand-in for eip155:84532\), transaction (0x\w{64})\. Not delivered/
        .exec(result.output)
        ?.at(1);
    expect(transaction, result.output).toBeDefined();
    expect(result.output).toContain('order notice (order contract v1, not the payment status)');
    expect(result.output).toContain('Not delivered');
    expect(result.output).not.toContain('LIVE');
    expect(result.output).not.toContain('TESTNET');
    expect(result.output).not.toContain('basescan');

    const cents = Math.round(Number(price) * 100);
    const mine = w.store('buyer').get('buyer', orderId as string);
    await w.until(
      () => w.store('shop').get('seller', orderId as string)?.state === 'SETTLED',
      'the seller to verify',
    );
    const theirs = w.store('shop').get('seller', orderId as string);
    for (const record of [mine, theirs])
      expect(record).toMatchObject({
        state: 'SETTLED',
        amountCents: cents,
        truthLabel: 'SIMULATED',
        evidence: { transaction },
      });
    expect(w.chain.control.transfers).toEqual([
      expect.objectContaining({ to: PAY_TO, value: BigInt(cents) * 10_000n }),
    ]);
    for (const events of [w.store('buyer').events(), w.store('shop').events()]) {
      expect(events.at(-1)?.type).toBe('PAYMENT_SETTLED');
      for (const event of events)
        expect(event).toMatchObject({ orderId, negotiationId: mine?.negotiationId });
    }
  });

  it('FR-029 (SIMULATED): signs and submits nothing once the token is not the reviewed code', async () => {
    const { implementation } = w.chain.control;
    const transfers = w.chain.control.transfers.length;
    const calls = w.chain.control.facilitatorCalls;
    w.chain.control.implementation = `0x${'9'.repeat(40)}`;
    try {
      const result = await w.buy('buyer');
      expect(result.output).toContain(
        'payment: not paid, nothing signed: the USDC contract is not the reviewed one (implementation)',
      );
      expect(w.chain.control.facilitatorCalls).toBe(calls);
      expect(w.chain.control.transfers).toHaveLength(transfers);
    } finally {
      w.chain.control.implementation = implementation;
    }
  });
});
