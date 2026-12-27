// SPDX-License-Identifier: Apache-2.0
import { randomUUIDv7 } from 'node:crypto';
// T030 (Feature 003, US1): order input and authentication boundaries (Q2, FR-002, FR-004, US2-AC3).
// Buyer payloads carry no commercial terms and no owner ID; terms in Message.metadata are ignored;
// order requests are authenticated exactly like Feature 002 requests (401 / 403 / 503) and a refused
// request creates no order state. Two controlled Market runtimes trust a test issuer: one uses the
// real Registry (401, 403), the other an unreachable Registry (503, fail closed).
import { signRequest } from '../../src/shared/signatures/httpSignature.js';
import { startControlledMarket, type ControlledMarket } from '../support/controlledMarket.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buyerCaller, putProduct, type Caller } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  ORDER_HEADER,
  agreedNegotiation,
  errorOf,
  orderMessage,
  orderStateSnapshot,
  sendOrder,
  stockOf,
  type AgreedIds,
} from '../support/order.js';
import { freePort } from '../support/processes.js';

let h: Harness;
let token: Caller;
let agreed: AgreedIds;
beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  await putProduct(h, 'in-item', { listPriceCents: 800, floorPriceCents: 700, stockQuantity: 6 });
  agreed = await agreedNegotiation(h, { productId: 'in-item', quantity: 2, token });
});
afterAll(async () => h?.close());

const CONTRACT = { code: -32602, reason: 'ORDER_CONTRACT_INVALID', domain: 'aen.order' };

describe('FR-002: buyer payloads carry no commercial terms and no owner ID', () => {
  it.each([
    ['productId', { productId: 'in-item' }],
    ['quantity', { quantity: 1 }],
    ['unitPrice', { unitPrice: { currency: 'USD', amountCents: 1 } }],
    ['totalPrice', { totalPrice: { currency: 'USD', amountCents: 1 } }],
    ['ownerId', { ownerId: 'owner-1' }],
    ['buyerAgentId', { buyerAgentId: '0193f4e0-0000-7000-8000-000000000123' }],
  ])('%s → -32602 ORDER_CONTRACT_INVALID, no task and no state change', async (_l, extra) => {
    const before = orderStateSnapshot(h);
    const stock = await stockOf(h, 'in-item');
    expect(
      errorOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { extra }))),
    ).toEqual(CONTRACT);
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(await stockOf(h, 'in-item')).toBe(stock);
  });

  it('terms in Message.metadata are ignored: the order uses the agreement, the buyer is the token subject', async () => {
    const body = orderMessage('PLACE_ORDER', agreed) as {
      params: { message: Record<string, unknown> };
    };
    body.params.message['metadata'] = {
      quantity: 99,
      unitPrice: { currency: 'USD', amountCents: 1 },
      productId: 'other',
      ownerId: 'someone',
      buyerAgentId: 'someone-else',
    };
    const r = await sendOrder(h, token, body);
    const task = (r.json['result'] as { task: { status: { state: string } } }).task;
    expect(task.status.state).toBe('TASK_STATE_COMPLETED');
    const order = h.market.runtime.store.db
      .prepare('SELECT * FROM market_order WHERE negotiation_id = ?')
      .get(agreed.negotiationId) as Record<string, unknown>;
    expect(order).toMatchObject({
      product_id: 'in-item',
      quantity: 2,
      unit_price_cents: agreed.unitPriceCents,
      total_cents: agreed.totalCents,
      buyer_agent_id: h.personal.agentId,
    });
  });
});

describe('FR-004: order requests are authenticated like negotiation requests; refusals leave no state', () => {
  let withRegistry: ControlledMarket;
  let registryDown: ControlledMarket;
  beforeAll(async () => {
    withRegistry = await startControlledMarket(h, 'order-auth');
    registryDown = await startControlledMarket(
      h,
      'order-auth-down',
      `http://localhost:${await freePort()}`,
    );
  });
  afterAll(async () => {
    await withRegistry?.rt.close();
    await registryDown?.rt.close();
  });
  const state = (m: ControlledMarket) =>
    ['processed_message', 'order_task', 'market_order'].map(
      (t) => (m.rt.store.db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c,
    );
  const post = async (
    url: string,
    change: (h0: Record<string, string>) => Record<string, string>,
  ) => {
    const body = JSON.stringify(orderMessage('PLACE_ORDER', agreed));
    const headers = signRequest({
      method: 'POST',
      url: `${url}/a2a/jsonrpc`,
      body,
      a2aExtensions: ORDER_HEADER,
      ...buyerCaller(h),
      now: Math.floor(Date.now() / 1000),
    });
    return fetch(`${url}/a2a/jsonrpc`, { method: 'POST', headers: change(headers), body });
  };

  it('missing, Bearer, wrong-key-ID and wrong-target requests → identical 401, no state', async () => {
    const cases: ((h0: Record<string, string>) => Record<string, string>)[] = [
      (h0) => ({ ...h0, signature: '' }),
      (h0) => ({ ...h0, authorization: 'Bearer not.a.jwt' }),
      (h0) => ({ ...h0, 'aen-target-agent-id': h.personal.agentId }),
      (h0) => ({
        ...h0,
        'signature-input': (h0['signature-input'] as string).replace(
          /keyid="[^"]+"/,
          `keyid="${randomUUIDv7()}"`,
        ),
      }),
    ];
    const bodies = new Set<string>();
    for (const change of cases) {
      const res = await post(withRegistry.url, change);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('AEN-Signature');
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
    expect(state(withRegistry)).toEqual([0, 0, 0]);
  });

  it('Registry unavailable for the key lookup → 503 (fail closed)', async () => {
    const res = await post(registryDown.url, (h0) => h0);
    expect(res.status).toBe(503);
    expect(state(registryDown)).toEqual([0, 0, 0]);
  });
});
