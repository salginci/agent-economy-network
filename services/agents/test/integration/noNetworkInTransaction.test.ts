// SPDX-License-Identifier: Apache-2.0
// T023 (Feature 003): no SQLite write transaction is held across a network call (D-050, D-051).
// Market side: the harness records, at the moment of every Market egress call (Registry ACTIVE and
// owner checks), whether the Market store had a transaction open. Personal side: the order client's
// egress observer checks the Personal store at the moment of every call (Registry, live card,
// issuer, order POST). Placement, cancellation and status are exercised through the shared pipeline;
// the user-story tasks add their own operations on top of it, and this test then covers them too.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrderClient } from '../../src/personal/order/client.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import type { OrderBuyerPayload } from '../../src/shared/order/contract.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { buyerCaller, putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { agreedNegotiation, orderMessage, sendOrder, type AgreedIds } from '../support/order.js';

let h: Harness;
let store: AgentStore;
let agreed: AgreedIds;

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
  await putProduct(h, 'nn-item', { listPriceCents: 1000, floorPriceCents: 800, stockQuantity: 5 });
  agreed = await agreedNegotiation(h, { productId: 'nn-item', quantity: 1 });
  // The buyer's copy of the same agreement (test data mirroring the seller's real record).
  const now = new Date().toISOString();
  store.db
    .prepare(
      `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label, task_id,
         context_id, product_id, quantity, state, task_state, outcome, agreed_unit_price_cents, agreed_total_cents,
         outcome_observed_by, created_at, updated_at)
       VALUES (?, ?, ?, 'SIMULATED', ?, ?, 'nn-item', 1, 'AGREED', 'TASK_STATE_COMPLETED', 'AGREED', ?, ?, 'BOTH', ?, ?)`,
    )
    .run(
      agreed.negotiationId,
      h.market.agentId,
      `${h.market.origin}/a2a/jsonrpc`,
      agreed.taskId,
      agreed.contextId,
      agreed.unitPriceCents,
      agreed.totalCents,
      now,
      now,
    );
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

describe('Market Agent', () => {
  it('order requests and owner catalog changes make every egress call outside a transaction', async () => {
    const start = h.egress.length;
    const token = await buyerCaller(h);
    await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed));
    await sendOrder(h, token, orderMessage('GET_ORDER', agreed, { extensions: [] }));
    await putProduct(h, 'nn-item', {
      listPriceCents: 1100,
      floorPriceCents: 800,
      stockQuantity: 5,
    });
    const marketCalls = h.egress.slice(start).filter((e) => e.source === 'market');
    expect(marketCalls.length).toBeGreaterThanOrEqual(3);
    expect(marketCalls.filter((e) => e.marketInTransaction !== false)).toEqual([]);
  });
});

describe('Personal Agent order pipeline', () => {
  it('every outbound call of PLACE, CANCEL, GET and a resend happens outside a transaction', async () => {
    const calls: { url: string; inTransaction: boolean }[] = [];
    const client = createOrderClient({
      config: h.personal.config,
      store,
      onEgress: (_m, url) => calls.push({ url, inTransaction: store.db.isTransaction }),
    });
    const base = {
      contract: 'aen.order',
      version: '1.0',
      negotiationId: agreed.negotiationId,
      truthLabel: 'LIVE',
    } as const;
    const payloads: OrderBuyerPayload[] = [
      { ...base, type: 'PLACE_ORDER' },
      { ...base, type: 'GET_ORDER' },
      { ...base, type: 'CANCEL_ORDER', orderId: '0193f4e0-0000-7000-8000-000000000099' },
    ];
    for (const p of payloads) await client.send(agreed.negotiationId, p);
    // A stored message without an answer, resent (reconciliation path).
    const messageId = '0193f4e0-0000-7000-8000-0000000000ff';
    store.db
      .prepare(
        'INSERT INTO outbound_message (message_id, negotiation_id, payload_json, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(
        messageId,
        agreed.negotiationId,
        JSON.stringify(orderMessage('GET_ORDER', agreed, { messageId })),
        new Date().toISOString(),
      );
    await client.resend(agreed.negotiationId, messageId);
    expect(calls.some((c) => c.url.endsWith('/a2a/jsonrpc'))).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/.well-known/agent-card.json'))).toBe(true);
    expect(calls.filter((c) => c.inTransaction)).toEqual([]);
  });
});
