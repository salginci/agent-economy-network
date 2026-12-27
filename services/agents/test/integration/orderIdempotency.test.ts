// SPDX-License-Identifier: Apache-2.0
// T041 (Feature 003, US3): duplicate delivery and retries (Q10, SC-005, FR-011; D-051 with its
// refusal-idempotency clarification of 2026-12-12).
// - Same messageId and digest → the stored response is replayed; one order, one decrement.
// - New messageIds for one agreement → one order; the rest ALREADY_ORDERED; one decrement.
// - Same messageId, different digest → -32602 MESSAGE_ID_REUSED, nothing changes.
// - A business refusal is stored and replayed; a new attempt after conditions change uses a new
//   messageId. A validation failure is not stored; a corrected request may reuse the messageId.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportEvents } from '../../src/shared/events.js';
import { buyerCaller, putProduct, type Caller } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  agreedNegotiation,
  errorOf,
  orderMessage,
  orderStateSnapshot,
  sendOrder,
  stockOf,
} from '../support/order.js';

let h: Harness;
let token: Caller;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
});
afterAll(async () => {
  await h?.close();
});

const orders = (nid: string) =>
  (
    h.market.runtime.store.db
      .prepare('SELECT COUNT(*) AS c FROM market_order WHERE negotiation_id = ?')
      .get(nid) as { c: number }
  ).c;
const events = (nid: string, type: string) =>
  exportEvents(h.market.runtime.store, { negotiationId: nid }).filter((e) => e.eventType === type);
type TaskResult = {
  task: { status: { state: string; message: { parts: { data: Record<string, unknown> }[] } } };
};
const payloadOf = (r: { json: Record<string, unknown> }) =>
  (r.json['result'] as TaskResult).task.status.message.parts[0]?.data ?? {};

describe('same messageId and digest (duplicate delivery)', () => {
  it('10 parallel identical sends → one order, one STOCK_DECREMENTED, 9 replays, identical responses', async () => {
    await putProduct(h, 'id-par', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 10 });
    const agreed = await agreedNegotiation(h, { productId: 'id-par', quantity: 2, token });
    const body = orderMessage('PLACE_ORDER', agreed);
    const results = await Promise.all(Array.from({ length: 10 }, () => sendOrder(h, token, body)));
    const texts = new Set(results.map((r) => r.text));
    expect(texts.size).toBe(1);
    expect(payloadOf(results[0] as { json: Record<string, unknown> })).toMatchObject({
      result: 'PLACED',
    });
    expect(orders(agreed.negotiationId)).toBe(1);
    expect(events(agreed.negotiationId, 'STOCK_DECREMENTED')).toHaveLength(1);
    expect(events(agreed.negotiationId, 'DUPLICATE_MESSAGE_REPLAYED')).toHaveLength(9);
    expect(await stockOf(h, 'id-par')).toBe(8);
  });
});

describe('new messageIds for the same agreement', () => {
  it('10 parallel distinct requests → one order, 9 ALREADY_ORDERED with that order, one decrement', async () => {
    await putProduct(h, 'id-new', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 10 });
    const agreed = await agreedNegotiation(h, { productId: 'id-new', quantity: 3, token });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => sendOrder(h, token, orderMessage('PLACE_ORDER', agreed))),
    );
    const outcomes = results.map((r) => payloadOf(r)['result']);
    expect(outcomes.filter((o) => o === 'PLACED')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'ALREADY_ORDERED')).toHaveLength(9);
    const orderIds = new Set(
      results.map((r) => (payloadOf(r)['order'] as { orderId: string }).orderId),
    );
    expect(orderIds.size).toBe(1);
    expect(orders(agreed.negotiationId)).toBe(1);
    expect(events(agreed.negotiationId, 'STOCK_DECREMENTED')).toHaveLength(1);
    expect(await stockOf(h, 'id-new')).toBe(7);
  });
});

describe('same messageId, different digest', () => {
  it('→ -32602 MESSAGE_ID_REUSED and nothing changes', async () => {
    await putProduct(h, 'id-reuse', {
      listPriceCents: 500,
      floorPriceCents: 400,
      stockQuantity: 10,
    });
    const a = await agreedNegotiation(h, { productId: 'id-reuse', quantity: 1, token });
    const b = await agreedNegotiation(h, { productId: 'id-reuse', quantity: 1, token });
    const messageId = randomUUIDv7();
    await sendOrder(h, token, orderMessage('PLACE_ORDER', a, { messageId }));
    const before = orderStateSnapshot(h);
    const reused = await sendOrder(h, token, orderMessage('PLACE_ORDER', b, { messageId }));
    expect(errorOf(reused)).toEqual({
      code: -32602,
      reason: 'MESSAGE_ID_REUSED',
      domain: 'aen.negotiation',
    });
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(orders(b.negotiationId)).toBe(0);
  });
});

describe('refusals (D-051 clarification)', () => {
  it('a business refusal is replayed for its messageId; a new messageId after a restock is placed', async () => {
    await putProduct(h, 'id-ref', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 10 });
    const agreed = await agreedNegotiation(h, { productId: 'id-ref', quantity: 4, token });
    await putProduct(h, 'id-ref', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 2 });
    const messageId = randomUUIDv7();
    const first = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { messageId }));
    expect(payloadOf(first)).toMatchObject({ result: 'REFUSED', reason: 'INSUFFICIENT_STOCK' });
    const stored = h.market.runtime.store.db
      .prepare('SELECT response_json FROM processed_message WHERE message_id = ?')
      .get(messageId) as { response_json: string };
    expect(JSON.parse(stored.response_json)).toEqual(first.json['result']);

    await putProduct(h, 'id-ref', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 10 });
    const replay = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { messageId }));
    // The original refusal, although stock now suffices. (The JSON-RPC envelope id is the caller's
    // own per request; the digest covers only the params, so only `result` is compared.)
    expect(replay.json['result']).toEqual(first.json['result']);
    expect(orders(agreed.negotiationId)).toBe(0);
    expect(await stockOf(h, 'id-ref')).toBe(10);

    const fresh = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed));
    expect(payloadOf(fresh)).toMatchObject({ result: 'PLACED' });
    expect(await stockOf(h, 'id-ref')).toBe(6);
  });

  it('a validation failure is not stored; the corrected request may reuse the messageId', async () => {
    await putProduct(h, 'id-val', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 5 });
    const agreed = await agreedNegotiation(h, { productId: 'id-val', quantity: 1, token });
    const messageId = randomUUIDv7();
    for (const bad of [
      orderMessage('PLACE_ORDER', agreed, { messageId, extensions: [] }), // activation
      orderMessage('PLACE_ORDER', agreed, { messageId, extra: { quantity: 1 } }), // contract
      orderMessage('PLACE_ORDER', agreed, { messageId, contextId: randomUUIDv7() }), // correlation
    ]) {
      expect((await sendOrder(h, token, bad)).json['error']).toBeDefined();
      expect(
        h.market.runtime.store.db
          .prepare('SELECT COUNT(*) AS c FROM processed_message WHERE message_id = ?')
          .get(messageId),
      ).toEqual({ c: 0 });
    }
    const ok = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { messageId }));
    expect(payloadOf(ok)).toMatchObject({ result: 'PLACED' });
  });
});
