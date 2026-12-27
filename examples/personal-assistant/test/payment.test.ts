// SPDX-License-Identifier: Apache-2.0
// The assistant with payments on (Feature 009 T014, T016), against the loopback fake chain. SIMULATED.
import type { PaymentRecord } from '@aen/payments';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Buyer, BuyerPayload, OrderBuyerPayload, Session } from '@aen/agent-sdk';
import { openPaymentStore, rpcChain, createSellerPayments, x402Facilitator } from '@aen/payments';
import { startFakeChain, type FakeChain } from '@aen/payments/fake/chainServer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { purchase, type Purchase } from '../buy.js';
import type { ForSaleItem } from '../items.js';
import { serveBanner, checkDemoPrices, paymentSettings, preflight } from '../payments.js';
import { createShop, MAX_NEGOTIATIONS_PER_BUYER, type Shop } from '../shop.js';

const item: ForSaleItem = {
  productId: 'sticker-pack',
  name: 'Sticker pack',
  unit: 'item',
  tag: 'pay-demo',
  listCents: 300,
  floorCents: 200,
  stock: 1,
};
const dir = mkdtempSync(path.join(tmpdir(), 'aen-shop-pay-'));
let fake: FakeChain;
let shop: Shop;
let stores = 0;
const context = { callerAgentId: 'ann', assertFresh: () => undefined };

beforeEach(async () => {
  // Only the clock is controlled: sockets and timers are real.
  vi.useFakeTimers({ toFake: ['Date'] });
  fake = await startFakeChain();
  const payments = createSellerPayments({
    store: openPaymentStore(path.join(dir, `${++stores}.sqlite`)),
    chain: rpcChain(fake.url),
    facilitator: x402Facilitator(fake.url, 300),
    payTo: '0x000000000000000000000000000000000000dEaD',
    truthLabel: 'SIMULATED',
    agentId: 'me',
  });
  shop = createShop({ sellerAgentId: 'me', forSale: [item], say: () => undefined, payments });
});
afterEach(async () => {
  vi.useRealTimers();
  await fake.close();
  rmSync(dir, { recursive: true, force: true });
  (await import('node:fs')).mkdirSync(dir);
});
const pass = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);
const idOf = (response: { order?: { orderId: string } }) => response.order?.orderId ?? '';

/** Agrees the list price and places the order, as a buyer without payment support does. */
async function order() {
  const negotiationId = randomUUID();
  const envelope = {
    contract: 'aen.negotiation',
    version: '1.0',
    negotiationId,
    truthLabel: 'LIVE',
  } as const;
  const quoted = await shop.negotiate(context, {
    payload: {
      ...envelope,
      type: 'QUOTE_REQUEST',
      productId: item.productId,
      quantity: 1,
    } as BuyerPayload,
  });
  if (quoted.payload.type === 'OFFER')
    await shop.negotiate(context, {
      taskId: quoted.taskId,
      payload: { ...envelope, type: 'ACCEPT', acceptsOfferId: quoted.payload.offerId },
    });
  const send = (request: { type: string; orderId?: string }) =>
    shop.order(context, {
      contextId: quoted.contextId,
      negotiationTaskId: quoted.taskId,
      payload: {
        contract: 'aen.order',
        version: '1.0',
        negotiationId,
        truthLabel: 'LIVE',
        ...request,
      } as OrderBuyerPayload,
    });
  const placed = await send({ type: 'PLACE_ORDER' });
  return { placed, send, quoted };
}

describe('AC-08: stock of an unpaid order', () => {
  it('is returned once after the window, to a buyer that never pays', async () => {
    const first = await order();
    expect(first.placed.result).toBe('PLACED');
    expect((await order()).quoted.payload).toMatchObject({ reason: 'PRODUCT_NOT_AVAILABLE' });
    pass(899);
    await expect(first.send({ type: 'GET_ORDER' })).resolves.toMatchObject({
      order: { status: 'PLACED' },
    });
    pass(30);
    await Promise.all([shop.releaseDue(), shop.releaseDue()]);
    await expect(first.send({ type: 'GET_ORDER' })).resolves.toMatchObject({
      order: { status: 'CANCELED' },
    });
    await expect(
      first.send({ type: 'CANCEL_ORDER', orderId: idOf(first.placed) }),
    ).resolves.toMatchObject({ result: 'ALREADY_CANCELED' });
    expect((await order()).placed.result).toBe('PLACED');
    expect((await order()).quoted.payload).toMatchObject({ reason: 'PRODUCT_NOT_AVAILABLE' });
  });

  it('is kept while the chain cannot be read', async () => {
    const first = await order();
    pass(1000);
    fake.control.rpcDown = true;
    await shop.releaseDue();
    await expect(first.send({ type: 'GET_ORDER' })).resolves.toMatchObject({
      order: { status: 'PLACED' },
    });
  });

  it('can be canceled before any payment, as before', async () => {
    const first = await order();
    const orderId = idOf(first.placed);
    await expect(first.send({ type: 'CANCEL_ORDER', orderId })).resolves.toMatchObject({
      result: 'CANCELED',
    });
    expect((await order()).placed.result).toBe('PLACED');
  });

  it('keeps room for new negotiations when canceled orders pile up', async () => {
    for (let i = 0; i <= MAX_NEGOTIATIONS_PER_BUYER; i++) {
      const next = await order();
      await next.send({ type: 'CANCEL_ORDER', orderId: idOf(next.placed) });
    }
  });
});

describe('the purchase with payments on', () => {
  const wanted = {
    productId: 'p',
    tag: 't',
    quantity: 1 as const,
    targetCents: 300,
    maxCents: 300,
  };
  const usd = (amountCents: number) => ({ amountCents, currency: 'USD' }) as const;
  const session = {
    negotiationId: 'n',
    contextId: 'c',
    taskId: 't',
    outcome: {
      outcome: 'AGREED',
      agreedTerms: { unitPrice: usd(300), totalPrice: usd(300) },
    },
  } as unknown as Session;
  const placed = {
    result: 'PLACED',
    notice: 'Not paid.',
    order: {
      orderId: 'o1',
      status: 'PLACED',
      productId: 'p',
      placedAt: '2027-01-01T00:00:00.000Z',
      totalPrice: usd(300),
    },
  };

  async function buy(payments: NonNullable<Purchase['payments']>, cancel = false) {
    const buyer = {
      quote: vi.fn(async () => session),
      placeOrder: vi.fn(async () => placed),
      orderStatus: vi.fn(async () => placed),
      cancelOrder: vi.fn(async () => ({ result: 'CANCELED' })),
    };
    const lines: string[] = [];
    await purchase({
      buyer: buyer as unknown as Buyer,
      sellerAgentId: 's',
      item: wanted,
      cancel,
      payments,
      say: (line) => lines.push(line),
    });
    return { buyer, text: lines.join('\n') };
  }
  const paying = (ok: boolean, mode: 'TESTNET' | 'SIMULATED' = 'SIMULATED') => ({
    mode,
    precheck: vi.fn(async () =>
      ok ? { ok: true as const } : { ok: false as const, reason: 'X', detail: 'not allowed' },
    ),
    pay: vi.fn(async () => ({ message: 'paid 3.00 USDC on the SIMULATED chain. Not delivered' })),
  });

  it('places no order when paying would be refused', async () => {
    const payments = paying(false);
    const { buyer, text } = await buy(payments);
    expect(text).toContain('no order placed: paying would be refused (not allowed)');
    expect(buyer.placeOrder).not.toHaveBeenCalled();
    expect(payments.pay).not.toHaveBeenCalled();
  });

  it('pays the total of its own order, showing the order notice apart from the payment', async () => {
    const payments = paying(true);
    const { text } = await buy(payments);
    expect(payments.pay).toHaveBeenCalledWith(
      expect.objectContaining({ orderId: 'o1', amountCents: 300 }),
    );
    expect(text).toContain('order notice (order contract v1, not the payment status): Not paid.');
    expect(text).toContain('payment: paid 3.00 USDC');
  });

  it('labels testnet payment lines TESTNET, never SIMULATED', async () => {
    for (const ok of [true, false]) {
      const { text } = await buy(paying(ok, 'TESTNET'));
      const lines = text.split('\n').filter((l) => /payment:|paying would/.test(l));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^TESTNET as buyer: /);
    }
  });

  it('asks the seller nothing while an earlier payment for the product is unresolved', async () => {
    for (const cancel of [false, true]) {
      const lines: string[] = [];
      const quote = vi.fn();
      const find = vi.fn(async () => ({ orderId: 'o1', state: 'SUBMITTED' }) as PaymentRecord);
      await purchase({
        buyer: { quote } as unknown as Parameters<typeof purchase>[0]['buyer'],
        sellerAgentId: 's',
        item: { productId: 'sticker-pack' } as Parameters<typeof purchase>[0]['item'],
        cancel,
        say: (line) => lines.push(line),
        unresolved: { mode: 'TESTNET', find },
      });
      expect(find).toHaveBeenCalledWith('s', 'sticker-pack');
      expect(quote).not.toHaveBeenCalled();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^TESTNET as buyer: no order placed: .*order o1.*could pay twice/);
    }
  });

  it('does not pay an order it is about to cancel', async () => {
    const payments = paying(true);
    await buy(payments, true);
    expect(payments.precheck).not.toHaveBeenCalled();
    expect(payments.pay).not.toHaveBeenCalled();
  });
});

describe('payment settings', () => {
  const settings = (values: Record<string, string>) =>
    paymentSettings((name) => values[name], '/base');
  const simulated = {
    AEN_PAYMENT_MODE: 'simulated',
    AEN_PAYMENT_RPC_URL: 'http://127.0.0.1:8545',
  };

  it('is off unless a mode is set, and never accepts another mode', () => {
    expect(settings({})).toBeUndefined();
    expect(() => settings({ ...simulated, AEN_PAYMENT_MODE: 'mainnet' })).toThrow('simulated or');
  });

  it('refuses a half-configured or mislabelled setup', () => {
    expect(() => settings({ AEN_PAYMENT_MODE: 'simulated' })).toThrow('AEN_PAYMENT_RPC_URL');
    expect(() => settings({ ...simulated, AEN_PAYMENT_MODE: 'testnet' })).toThrow('https');
    expect(() =>
      settings({
        ...simulated,
        AEN_PAYMENT_ADDRESS: '0x000000000000000000000000000000000000dEaD',
      }),
    ).toThrow('AEN_PAYMENT_FACILITATOR_URL');
    expect(() => settings({ ...simulated, AEN_PAYMENT_ADDRESS: 'me' })).toThrow('valid address');
  });

  it('sells only 1.00 to 5.00 when it takes payment', () => {
    expect(() => checkDemoPrices([item])).not.toThrow();
    for (const change of [{ floorCents: 99 }, { listCents: 501 }])
      expect(() => checkDemoPrices([{ ...item, ...change }])).toThrow('1.00 to 5.00');
  });
});

describe('AC-05: preflight', () => {
  const run = async () => {
    const lines: string[] = [];
    const ok = await preflight(
      {
        truthLabel: 'SIMULATED',
        rpcUrl: fake.url,
        seller: { payTo: '0x000000000000000000000000000000000000dEaD', facilitatorUrl: fake.url },
      },
      dir,
      (line) => lines.push(line),
    );
    return { ok, text: lines.join('\n') };
  };

  it('passes on the right chain and token, and submits nothing', async () => {
    await expect(run()).resolves.toMatchObject({ ok: true });
    expect(fake.control.submissions).toHaveLength(0);
  });

  it('fails on another chain', async () => {
    fake.control.chainId = 8453;
    const result = await run();
    expect(result.ok).toBe(false);
    expect(result.text).toContain('not Base Sepolia');
  });
});

describe('the serve banner', () => {
  const banner = (mode: string | undefined, role: 'buyer' | 'seller') => {
    const endpoint = mode === 'testnet' ? 'https://example.test' : 'http://127.0.0.1:1';
    const env: Record<string, string | undefined> = {
      AEN_PAYMENT_MODE: mode,
      AEN_PAYMENT_RPC_URL: endpoint,
      ...(role === 'buyer'
        ? { AEN_PAYMENT_POLICY: 'payment-policy.json' }
        : {
            AEN_PAYMENT_ADDRESS: `0x${'1'.repeat(40)}`,
            AEN_PAYMENT_FACILITATOR_URL: endpoint,
          }),
    };
    return serveBanner(
      paymentSettings((name) => env[name], '/tmp'),
      role === 'seller',
    );
  };

  for (const role of ['buyer', 'seller'] as const) {
    it(`names testnet payment for a testnet ${role}`, () => {
      const text = banner('testnet', role);
      expect(text).toContain('Payment: Base Sepolia TESTNET');
      expect(text).toContain('SIMULATED goods and delivery.');
      expect(text).not.toMatch(/SIMULATED[^.]*payment/i);
      expect(text).not.toContain('SIMULATED local chain');
    });
    it(`names simulated payment for a simulated ${role}`, () => {
      const text = banner('simulated', role);
      expect(text).toContain('Payment: SIMULATED local chain');
      expect(text).not.toContain('TESTNET');
    });
  }

  it('claims no testnet when payments are off', () => {
    expect(banner(undefined, 'buyer')).toContain('SIMULATED goods, payment and delivery');
  });
});
