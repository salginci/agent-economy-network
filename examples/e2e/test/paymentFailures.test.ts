// SPDX-License-Identifier: Apache-2.0
// Acceptance of the refusals and recovery with real processes (Feature 009 T018). SIMULATED chain. Expiry,
// cancellation races and unknown outcomes need a controlled clock: see packages/payments and the assistant.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { paymentWorld, type PaymentWorld } from './paymentAgents.js';

let w: PaymentWorld;
beforeAll(async () => {
  w = await paymentWorld(['buyer', 'plain']);
}, 180_000);
afterAll(() => w?.close());

const nothingSigned = () => {
  expect(
    w
      .store('buyer')
      .events()
      .map((e) => e.type),
  ).not.toContain('PAYMENT_AUTHORIZED');
  expect(w.chain.control.submissions).toHaveLength(0);
};

describe('refusals', () => {
  it('AC-03: over the limit, an unlisted seller or another address: no order, nothing signed', async () => {
    const other = '0x0000000000000000000000000000000000000001';
    for (const [change, reason] of [
      [{ maxPerPaymentCents: 100 }, 'over your limit of 1.00 USDC'],
      [{ payees: [] }, 'you have not allowed paying this seller'],
    ] as const) {
      w.policy('buyer', change);
      const result = await w.buy('buyer');
      expect(result.output).toContain(`no order placed: paying would be refused (`);
      expect(result.output).toContain(reason);
      expect(result.output).not.toContain('order PLACED');
      nothingSigned();
    }
    // The address is only known from the terms, so this one is refused after ordering.
    w.policy('buyer', { payees: [{ agentId: w.sellerId, address: other, label: 'x' }] });
    const result = await w.buy('buyer');
    expect(result.output).toContain(
      'nothing signed: the seller names an address you have not allowed',
    );
    nothingSigned();
    w.policy('buyer');
  });

  it('AC-05: a mainnet RPC, network or token stops the buyer before any signature', async () => {
    w.chain.control.chainId = 8453;
    const rpc = await w.buy('buyer');
    w.chain.control.chainId = 84532;
    expect(rpc.output).toContain('no order placed: paying would be refused');
    for (const change of [
      { network: 'eip155:8453' },
      { asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
    ]) {
      w.policy('buyer', change);
      expect((await w.buy('buyer')).output).toContain('must be Base Sepolia test USDC');
    }
    w.policy('buyer');
    nothingSigned();
  });
});

describe('recovery and compatibility', () => {
  it('AC-04: a buyer killed while paying resumes with the same authorization: one transfer', async () => {
    w.chain.control.settleFaults.push('pending');
    const buying = w.start('buyer', ['buy', '--product', 'sticker-pack']);
    await w.until(() => w.chain.control.submissions.length === 1, 'the submission');
    buying.child.kill('SIGKILL');
    await buying.closed;
    w.chain.mine();
    // Until the confirmations are there the first resume may still report it unconfirmed.
    await w.until(
      () =>
        w
          .store('shop')
          .list('seller')
          .some((r) => r.state === 'SETTLED'),
      'seller',
    );
    const resumed = await w.run('buyer', 'payments', 'resume');
    expect(resumed.output).toContain('paid');
    expect(w.chain.control.submissions).toHaveLength(1);
    expect(w.chain.control.transfers).toHaveLength(1);
    expect(
      w
        .store('buyer')
        .events()
        .filter((e) => e.type === 'PAYMENT_AUTHORIZED'),
    ).toHaveLength(1);
    expect((await w.run('buyer', 'payments', 'status')).output).toContain('paid');
  });

  it('AC-09: a buyer without payment settings orders as before and pays nothing', async () => {
    const file = w.file('plain', '.env');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, readFileSync(file, 'utf8').replace(/^AEN_PAYMENT.*$/gm, ''));
    const before = w.chain.control.submissions.length;
    const result = await w.buy('plain');
    expect(result.output).toContain('order PLACED');
    expect(result.output).not.toMatch(/payment/i);
    expect(w.chain.control.submissions).toHaveLength(before);
  });

  it('AC-09: order-v1 is byte-identical', () => {
    const schema = path.resolve(
      import.meta.dirname,
      '../../../packages/agent-sdk/src/order/order-v1.schema.json',
    );
    expect(createHash('sha256').update(readFileSync(schema)).digest('hex')).toBe(
      '38dc02d5972bed8759d6c48f76ddb9329ca3fdf6a2f2e935b4e044421f952d01',
    );
  });

  it('AC-10: this run used loopback only and labelled everything SIMULATED', () => {
    expect(new URL(w.chain.url).hostname).toBe('127.0.0.1');
    for (const record of [...w.store('buyer').list('buyer'), ...w.store('shop').list('seller')])
      expect(record.truthLabel).toBe('SIMULATED');
  });

  it('AC-06: no key, signature or signed payload in any output, event or finished record', () => {
    const everything = [
      ...w.printed,
      JSON.stringify(w.store('buyer').events()),
      JSON.stringify(w.store('shop').events()),
      JSON.stringify([...w.store('buyer').list('buyer'), ...w.store('shop').list('seller')]),
    ].join('\n');
    expect(everything).not.toMatch(/0x[0-9a-fA-F]{130}/);
    expect(everything).not.toMatch(/PRIVATE KEY|"signature"|"authorization"/);
    // A simulated run never creates or reads a wallet file.
    for (const name of ['buyer', 'shop'])
      expect(existsSync(w.file(name, 'data', 'wallet.key'))).toBe(false);
  });
});
