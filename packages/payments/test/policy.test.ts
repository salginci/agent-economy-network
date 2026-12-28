// SPDX-License-Identifier: Apache-2.0
// T005: every refusal happens before anything is signed.
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkSpend, reserve } from '../src/policy.js';
import { openPaymentStore } from '../src/store.js';
import { PAYEE, SELLER, address, newPayment, tempDir, writePolicy } from './helpers.js';

const BALANCE = 15_000_000n;
const signing = { payer: address('a'), nonce: `0x${'0'.repeat(64)}` };

function setup(overrides: Record<string, unknown> = {}) {
  const dir = tempDir();
  const clock = { ms: Date.parse('2027-01-01T00:00:00Z') };
  const store = openPaymentStore(path.join(dir, 'p.sqlite'), () => clock.ms);
  const policy = writePolicy(dir, overrides);
  const request = { sellerAgentId: SELLER as string, payTo: PAYEE, amountCents: 200 };
  // No default balance: an unreadable balance is passed as undefined.
  const check = (change: Partial<typeof request> = {}, ...balance: [(bigint | undefined)?]) =>
    checkSpend(store, policy, { ...request, ...change }, balance.length ? balance[0] : BALANCE);
  const buy = (amountCents: number) => {
    // Another product each time: these tests are about amounts, not about buying the same thing twice.
    const { orderId } = store.create(newPayment({ amountCents, productId: randomUUID() }));
    return { orderId, decision: reserve(store, policy, orderId, signing, BALANCE) };
  };
  return { dir, clock, store, policy, check, buy };
}
const reason = (d: { ok: boolean; reason?: string }) => d.reason ?? 'OK';

describe('policy', () => {
  it('allows a payment inside every limit', () => {
    expect(setup().check()).toEqual({ ok: true });
  });

  it('refuses each thing the owner did not allow', () => {
    const s = setup();
    expect(reason(s.check({ sellerAgentId: 'other' }))).toBe('SELLER_NOT_ALLOWED');
    expect(reason(s.check({ payTo: address('2') }))).toBe('ADDRESS_NOT_ALLOWED');
    expect(reason(s.check({ amountCents: 501 }))).toBe('OVER_PAYMENT_LIMIT');
    expect(reason(setup({ maxPerPaymentCents: 100 }).check())).toBe('OVER_PAYMENT_LIMIT');
    expect(reason(s.check({}, undefined))).toBe('BALANCE_UNREADABLE');
    expect(reason(s.check({}, 20_000_001n))).toBe('WALLET_OVER_CAP');
    expect(reason(s.check({}, 1_999_999n))).toBe('INSUFFICIENT_BALANCE');
    expect(s.check({}, 20_000_000n)).toEqual({ ok: true });
  });

  it('refuses a missing, unreadable or widened policy', () => {
    const s = setup();
    const ask = (file: string) =>
      reason(checkSpend(s.store, file, { sellerAgentId: SELLER, amountCents: 1 }, BALANCE));
    expect(ask(path.join(s.dir, 'none.json'))).toBe('POLICY_UNREADABLE');
    const broken = path.join(s.dir, 'broken.json');
    writeFileSync(broken, '{');
    expect(ask(broken)).toBe('POLICY_UNREADABLE');
    for (const change of [
      { maxPerPaymentCents: 501 },
      { maxPer24hCents: 1001 },
      { network: 'eip155:8453' },
      { asset: address('3') },
      { payees: [{ agentId: SELLER, address: 'nope', label: 'x' }] },
      { extra: true },
    ])
      expect(ask(writePolicy(s.dir, change))).toBe('POLICY_INVALID');
  });

  it('counts outstanding and settled payments against 24 hours, not expired ones', () => {
    const s = setup();
    const first = s.buy(500);
    const second = s.buy(500);
    expect([first.decision.ok, second.decision.ok]).toEqual([true, true]);
    const third = s.buy(1);
    expect(reason(third.decision)).toBe('OVER_DAILY_LIMIT');
    expect(s.store.get('buyer', third.orderId)?.state).toBe('REFUSED');
    s.store.move('buyer', first.orderId, 'EXPIRED');
    expect(s.buy(500).decision.ok).toBe(true);

    s.store.move('buyer', second.orderId, 'SUBMITTED');
    s.store.move('buyer', second.orderId, 'SETTLED', {
      evidence: {
        transaction: '0x0',
        blockNumber: '1',
        blockHash: '0x0',
        confirmations: '25',
        verifiedAt: new Date(s.clock.ms).toISOString(),
        truthLabel: 'SIMULATED',
      },
    });
    s.clock.ms += 24 * 3600 * 1000 - 1;
    expect(s.store.countedCents()).toBe(1000);
    s.clock.ms += 1;
    // The outstanding one still counts however old it is.
    expect(s.store.countedCents()).toBe(500);
  });

  it('reserves again for the same product only from another seller, until the first is resolved', () => {
    const other = '01900000-0000-7000-8000-0000000000ff';
    const s = setup({
      payees: [SELLER, other].map((agentId) => ({ agentId, address: PAYEE, label: 'x' })),
    });
    const buy = (sellerAgentId: string) => {
      const { orderId } = s.store.create(newPayment({ amountCents: 100, sellerAgentId }));
      return { orderId, result: reason(reserve(s.store, s.policy, orderId, signing, BALANCE)) };
    };
    const first = buy(SELLER);
    expect(first.result).toBe('OK');
    expect(buy(SELLER).result).toBe('PAYMENT_UNRESOLVED');
    expect(buy(other).result).toBe('OK');
    s.store.move('buyer', first.orderId, 'EXPIRED');
    expect(buy(SELLER).result).toBe('OK');
  });

  it('reserves at most once for an order', () => {
    const s = setup();
    const { orderId } = s.buy(100);
    expect(reason(reserve(s.store, s.policy, orderId, signing, BALANCE))).toBe('NOT_PAYABLE');
    expect(s.store.countedCents()).toBe(100);
  });
});
