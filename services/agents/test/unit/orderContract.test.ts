// SPDX-License-Identifier: Apache-2.0
// T005: the order payload contract (D-047; contracts/order-v1.schema.json, order-extension.md).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ORDER_CONTRACT,
  ORDER_EXTENSION_URI,
  ORDER_NOTICE,
  ORDER_VERSION,
  ORDER_WINDOW_MS,
  validateOrderPayload,
} from '../../src/shared/order/contract.js';

const contractPath = path.resolve(
  import.meta.dirname,
  '../../../../specs/003-order-management/contracts/order-v1.schema.json',
);
const vendoredPath = path.resolve(
  import.meta.dirname,
  '../../../../packages/agent-sdk/src/order/order-v1.schema.json',
);
const srcDir = path.resolve(import.meta.dirname, '../../src');

const nid = '0193f4e0-0000-7000-8000-000000000001';
const oid = '0193f4e0-0000-7000-8000-000000000002';
const aid = '0193f4e0-0000-7000-8000-000000000003';
const sid = '0193f4e0-0000-7000-8000-000000000004';
const ts = '2026-12-12T10:00:00.000Z';
const usd = (amountCents: number) => ({ currency: 'USD', amountCents });
const env = { contract: 'aen.order', version: '1.0', negotiationId: nid, truthLabel: 'LIVE' };
const order = {
  orderId: oid,
  negotiationId: nid,
  buyerAgentId: aid,
  sellerAgentId: sid,
  productId: 'test-item',
  productName: 'Test item',
  unit: 'each',
  quantity: 2,
  unitPrice: usd(450),
  totalPrice: usd(900),
  status: 'PLACED',
  agreedAt: ts,
  placedAt: '2026-12-12T10:01:00.000Z',
};
const response = {
  ...env,
  type: 'ORDER_RESPONSE',
  inResponseTo: 'PLACE_ORDER',
  respondedAt: '2026-12-12T10:01:00.000Z',
  notice: ORDER_NOTICE,
};

const ok = (v: unknown) => expect(validateOrderPayload(v).ok).toBe(true);
const bad = (v: unknown) => expect(validateOrderPayload(v).ok).toBe(false);

describe('D-047: vendored schema and constants', () => {
  it('the runtime schema is byte-identical to the approved contract', () => {
    expect(readFileSync(vendoredPath)).toEqual(readFileSync(contractPath));
  });

  it('exposes the approved identifier, contract, version, notice and 24 h window', () => {
    expect(ORDER_EXTENSION_URI).toBe('urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296');
    expect(ORDER_CONTRACT).toBe('aen.order');
    expect(ORDER_VERSION).toBe('1.0');
    expect(ORDER_WINDOW_MS).toBe(86_400_000);
    const schema = JSON.parse(readFileSync(contractPath, 'utf8')) as {
      $id: string;
      $defs: { OrderResponse: { properties: { notice: { const: string } } } };
    };
    expect(schema.$id).toBe(ORDER_EXTENSION_URI);
    expect(ORDER_NOTICE).toBe(schema.$defs.OrderResponse.properties.notice.const);
  });

  it('writes the extension identifier only in the SDK order/contract.ts', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.ts$/.test(name) && readFileSync(p, 'utf8').includes(ORDER_EXTENSION_URI))
          hits.push(path.relative(path.resolve(srcDir, '../../..'), p));
      }
    };
    walk(srcDir);
    walk(path.resolve(srcDir, '../../../packages/agent-sdk/src'));
    expect(hits).toEqual([path.join('packages', 'agent-sdk', 'src', 'order', 'contract.ts')]);
  });
});

describe('buyer payloads', () => {
  it('accepts PLACE_ORDER, GET_ORDER and CANCEL_ORDER with only their identifiers', () => {
    ok({ ...env, type: 'PLACE_ORDER' });
    ok({ ...env, type: 'GET_ORDER' });
    ok({ ...env, type: 'CANCEL_ORDER', orderId: oid });
  });

  it.each([
    ['productId', { productId: 'test-item' }],
    ['quantity', { quantity: 2 }],
    ['unitPrice', { unitPrice: usd(1) }],
    ['totalPrice', { totalPrice: usd(1) }],
    ['an owner identifier', { ownerId: aid }],
  ])('FR-002: refuses PLACE_ORDER carrying %s', (_n, extra) => {
    bad({ ...env, type: 'PLACE_ORDER', ...extra });
  });

  it('refuses CANCEL_ORDER without orderId, a wrong version, contract or truth label', () => {
    bad({ ...env, type: 'CANCEL_ORDER' });
    bad({ ...env, type: 'PLACE_ORDER', version: '2.0' });
    bad({ ...env, type: 'PLACE_ORDER', contract: 'aen.negotiation' });
    bad({ ...env, type: 'PLACE_ORDER', truthLabel: 'SIMULATED' });
    bad({ ...env, type: 'PLACE_ORDER', negotiationId: 'not-a-uuid' });
  });
});

describe('ORDER_RESPONSE rules', () => {
  it('PLACED, ALREADY_ORDERED, FOUND require an order; NO_ORDER forbids one', () => {
    ok({ ...response, result: 'PLACED', order, orderWindowEndsAt: '2026-12-13T10:00:00.000Z' });
    ok({ ...response, result: 'ALREADY_ORDERED', order });
    ok({ ...response, inResponseTo: 'GET_ORDER', result: 'FOUND', order });
    bad({ ...response, result: 'PLACED' });
    ok({ ...response, inResponseTo: 'GET_ORDER', result: 'NO_ORDER' });
    bad({ ...response, inResponseTo: 'GET_ORDER', result: 'NO_ORDER', order });
  });

  it('REFUSED requires a known reason and no order; other results forbid a reason', () => {
    ok({ ...response, result: 'REFUSED', reason: 'INSUFFICIENT_STOCK' });
    bad({ ...response, result: 'REFUSED' });
    bad({ ...response, result: 'REFUSED', reason: 'PAYMENT_FAILED' });
    bad({ ...response, result: 'REFUSED', reason: 'INSUFFICIENT_STOCK', order });
    bad({ ...response, result: 'PLACED', reason: 'INSUFFICIENT_STOCK', order });
  });

  it('order status is PLACED or CANCELED only; canceledAt exactly when CANCELED', () => {
    const canceled = { ...order, status: 'CANCELED', canceledAt: '2026-12-12T10:02:00.000Z' };
    ok({ ...response, inResponseTo: 'CANCEL_ORDER', result: 'CANCELED', order: canceled });
    bad({
      ...response,
      inResponseTo: 'CANCEL_ORDER',
      result: 'CANCELED',
      order: { ...order, status: 'CANCELED' },
    });
    bad({
      ...response,
      result: 'PLACED',
      order: { ...order, canceledAt: '2026-12-12T10:02:00.000Z' },
    });
    for (const status of ['PAID', 'SHIPPED', 'DELIVERED', 'HELD', 'CONFIRMED'])
      bad({ ...response, result: 'PLACED', order: { ...order, status } });
  });

  it('the notice is fixed and unknown fields are refused', () => {
    bad({ ...response, inResponseTo: 'GET_ORDER', result: 'NO_ORDER', notice: 'Paid' });
    bad({ ...response, inResponseTo: 'GET_ORDER', result: 'NO_ORDER', paymentStatus: 'UNPAID' });
    bad({ ...response, result: 'PLACED', order: { ...order, shippedAt: ts } });
  });

  it('never throws for arbitrary input', () => {
    for (const v of [null, 1, 'x', [], {}, { contract: 'aen.order' }]) bad(v);
  });
});
