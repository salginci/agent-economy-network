// SPDX-License-Identifier: Apache-2.0
// Review resolution (2026-12-18, OD-6, D-051): the buyer's PLACE_ORDER outcome classification, aligned
// with the cancellation classification.
// - a seller refusal (-32001 NEGOTIATION_NOT_FOUND here; stored business refusals are in
//   orderRefusals.test.ts) → request_state REFUSED + ORDER_REFUSED (refusal: true);
// - a received definitive technical/protocol error (HTTP 401/403/503, other JSON-RPC errors) →
//   request_state FAILED + ORDER_REQUEST_FAILED, never ORDER_REFUSED with refusal: false;
// - no valid response (lost or invalid) → REQUESTED, reconciled by `order status` (same messageId).
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrderClient } from '../../src/personal/order/client.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  errorResponder,
  placedResponder,
  startSellerDouble,
  type SellerDouble,
} from '../support/sellerDouble.js';

let h: Harness;
let store: AgentStore;
let double: SellerDouble;

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
  double = await startSellerDouble(h);
});
afterAll(async () => {
  store?.close();
  await double?.close();
  await h?.close();
});

const client = () => createOrderClient({ config: h.personal.config, store });
const events = (nid: string, type: string) =>
  exportEvents(store, { negotiationId: nid }).filter((e) => e.eventType === type);
const placeMessages = (nid: string) =>
  store.db
    .prepare(
      `SELECT message_id, payload_json, response_json FROM outbound_message WHERE negotiation_id = ?
         AND json_extract(payload_json, '$.params.message.parts[0].data.type') = 'PLACE_ORDER'
       ORDER BY created_at, rowid`,
    )
    .all(nid) as { message_id: string; payload_json: string; response_json: string | null }[];
const placePosts = () =>
  double.inbound.filter((r) => r.method === 'POST' && r.body.includes('"PLACE_ORDER"')).length;
const fresh = () => {
  delete double.httpStatus;
  double.respond = placedResponder();
  return double.agreement(store);
};

describe('PLACE_ORDER: a seller refusal is REFUSED', () => {
  it('-32001 NEGOTIATION_NOT_FOUND → REFUSED, ORDER_REFUSED with refusal: true', async () => {
    const nid = fresh();
    double.respond = errorResponder(-32001, 'NEGOTIATION_NOT_FOUND');
    expect(await client().place(nid)).toEqual({
      status: 'REFUSED',
      reason: 'NEGOTIATION_NOT_FOUND',
    });
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'REFUSED',
      last_refusal_reason: 'NEGOTIATION_NOT_FOUND',
      order_id: null,
    });
    expect(events(nid, 'ORDER_REFUSED')[0]?.summary).toMatchObject({ refusal: true });
    expect(events(nid, 'ORDER_REQUEST_FAILED')).toHaveLength(0);
  });
});

describe('PLACE_ORDER: a received definitive technical error is FAILED', () => {
  it.each([
    ['JSON-RPC -32602', () => errorResponder(-32602, 'ORDER_EXTENSION_NOT_ACTIVATED'), undefined],
    ['JSON-RPC -32600', () => errorResponder(-32600, 'INVALID_REQUEST'), undefined],
    ['HTTP 401', undefined, 401],
    ['HTTP 403', undefined, 403],
    ['HTTP 503', undefined, 503],
    ['HTTP 429', undefined, 429],
  ] as const)(
    '%s → FAILED, ORDER_REQUEST_FAILED, no ORDER_REFUSED',
    async (_n, responder, http) => {
      const nid = fresh();
      if (responder !== undefined) double.respond = responder();
      if (http !== undefined) double.httpStatus = http;
      const r = await client().place(nid);
      expect(r.status).toBe('FAILED');
      if (http === 503 || http === 429) expect(r).toMatchObject({ reason: 'SELLER_UNAVAILABLE' });
      if (http === 401 || http === 403) expect(r).toMatchObject({ reason: 'SELLER_AUTH_REJECTED' });
      expect(getBuyerOrder(store.db, nid)).toMatchObject({
        request_state: 'FAILED',
        order_id: null,
      });
      expect(events(nid, 'ORDER_REQUEST_FAILED')).toHaveLength(1);
      expect(events(nid, 'ORDER_REFUSED')).toHaveLength(0); // never a refusal with refusal: false
      expect(placeMessages(nid)[0]?.response_json).not.toBeNull(); // the answer closes the record

      // Not resent automatically; an explicit retry is a new request with a new messageId.
      delete double.httpStatus;
      double.respond = placedResponder();
      const posts = placePosts();
      await client().status(nid);
      expect(placePosts()).toBe(posts);
      expect((await client().place(nid)).status).toBe('PLACED');
      const ids = placeMessages(nid).map((m) => m.message_id);
      expect(new Set(ids).size).toBe(2);
      expect(getBuyerOrder(store.db, nid)?.request_state).toBe('CONFIRMED');
    },
  );
});

describe('PLACE_ORDER: an uncertain outcome stays REQUESTED and is reconciled', () => {
  it('a lost or invalid response → UNCONFIRMED; `order status` resends the same messageId and body', async () => {
    const nid = fresh();
    double.httpStatus = 500;
    expect(await client().place(nid)).toMatchObject({ status: 'UNCONFIRMED' });
    expect(getBuyerOrder(store.db, nid)?.request_state).toBe('REQUESTED');
    expect(events(nid, 'ORDER_REQUEST_FAILED')).toHaveLength(0);
    expect(events(nid, 'ORDER_REFUSED')).toHaveLength(0);
    const [stored] = placeMessages(nid);
    expect(stored?.response_json).toBeNull();

    delete double.httpStatus;
    const orderId = randomUUIDv7();
    double.respond = placedResponder({ orderId });
    const r = await client().status(nid);
    expect(r).toMatchObject({
      reconciled: { requestType: 'PLACE_ORDER', result: { status: 'PLACED' } },
    });
    const after = placeMessages(nid);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      message_id: stored?.message_id,
      payload_json: stored?.payload_json,
    });
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'CONFIRMED',
      order_id: orderId,
    });
  });
});
