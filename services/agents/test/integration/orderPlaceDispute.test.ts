// SPDX-License-Identifier: Apache-2.0
// Review resolution (2026-12-18, OD-6, FR-016, D-051): a seller's answer to a stored PLACE_ORDER that
// contradicts what the buyer already holds is a dispute, reached through the real reconciliation path
// (`order status` resends the stored unconfirmed message). The buyer's copy is never overwritten and
// no placement is reported as confirmed. The local guard against a new PLACE_ORDER is unchanged.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOrderClient } from '../../src/personal/order/client.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  placedResponder,
  startSellerDouble,
  type Responder,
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

const buyerEvents = (nid: string, type: string) =>
  exportEvents(store, { negotiationId: nid }).filter((e) => e.eventType === type);

/** Answers PLACE_ORDER with `place`, and every other request with `other`. */
const bySplit =
  (place: Responder, other: Responder): Responder =>
  (req, sellerAgentId) =>
    (req.data.type === 'PLACE_ORDER' ? place : other)(req, sellerAgentId);

/** An unconfirmed PLACE_ORDER: the body of the real placement under a new messageId, no response. */
function seedUnconfirmedPlace(negotiationId: string): string {
  const posted = double.inbound.find(
    (r) => r.method === 'POST' && r.body.includes('"PLACE_ORDER"'),
  );
  if (posted === undefined) throw new Error('no PLACE_ORDER was sent');
  const messageId = randomUUIDv7();
  store.db
    .prepare(
      'INSERT INTO outbound_message (message_id, negotiation_id, payload_json, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(
      messageId,
      negotiationId,
      posted.body.replace(/"messageId":"[^"]+"/, `"messageId":"${messageId}"`),
      new Date().toISOString(),
    );
  return messageId;
}

async function placedCopy(canceled: boolean) {
  const orderId = randomUUIDv7();
  double.inbound.length = 0;
  double.respond = placedResponder({ orderId });
  const nid = double.agreement(store);
  const client = createOrderClient({ config: h.personal.config, store });
  expect((await client.place(nid)).status).toBe('PLACED');
  if (canceled) {
    double.respond = placedResponder({ orderId, result: 'CANCELED', status: 'CANCELED' });
    expect((await client.cancel(nid)).status).toBe('CANCELED');
  }
  return { nid, orderId, client, before: getBuyerOrder(store.db, nid) };
}

describe('a PLACE_ORDER answer that contradicts the buyer’s copy is a dispute', () => {
  it('another order ID than the one already held → DISPUTED; ID and terms kept; no placement confirmed', async () => {
    const { nid, orderId, client, before } = await placedCopy(false);
    const messageId = seedUnconfirmedPlace(nid);
    expect(client.unconfirmed(nid)).toEqual([messageId]);
    const confirmedBefore = buyerEvents(nid, 'ORDER_CONFIRMED').length;

    // The resent PLACE_ORDER is answered with a different order (a new random ID); GET_ORDER agrees.
    double.respond = bySplit(
      placedResponder({ result: 'PLACED' }),
      placedResponder({ orderId, result: 'FOUND' }),
    );
    const r = await client.status(nid);
    expect(r).toMatchObject({
      reconciled: {
        messageId,
        requestType: 'PLACE_ORDER',
        result: { status: 'DISPUTED' },
      },
    });

    const copy = getBuyerOrder(store.db, nid);
    expect(copy).toMatchObject({
      request_state: 'DISPUTED',
      order_id: orderId,
      observed_status: before?.observed_status,
      reported_product_id: before?.reported_product_id,
      reported_quantity: before?.reported_quantity,
      reported_unit_price_cents: before?.reported_unit_price_cents,
      reported_total_cents: before?.reported_total_cents,
      placed_at: before?.placed_at,
    });
    expect(
      JSON.parse(copy?.mismatch_json ?? '[]').map((m: { field: string }) => m.field),
    ).toContain('orderId');
    expect(buyerEvents(nid, 'ORDER_DISPUTED').length).toBeGreaterThanOrEqual(1);
    expect(buyerEvents(nid, 'ORDER_CONFIRMED')).toHaveLength(confirmedBefore); // no false confirmation

    // The answer closed the stored request (it is not resent again), and the local guard still holds.
    expect(client.unconfirmed(nid)).toEqual([]);
    expect(await client.place(nid)).toMatchObject({ status: 'NOT_SENT', reason: 'ORDER_DISPUTED' });
  });

  it('the same order ID with other terms → DISPUTED; the held reported terms are not overwritten', async () => {
    const { nid, orderId, client, before } = await placedCopy(false);
    seedUnconfirmedPlace(nid);
    double.respond = bySplit(
      placedResponder({ orderId, result: 'PLACED', quantity: 3 }),
      placedResponder({ orderId, result: 'FOUND' }),
    );
    const r = await client.status(nid);
    expect(r).toMatchObject({
      reconciled: { requestType: 'PLACE_ORDER', result: { status: 'DISPUTED' } },
    });
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'DISPUTED',
      order_id: orderId,
      reported_quantity: before?.reported_quantity,
      reported_total_cents: before?.reported_total_cents,
    });
    expect(buyerEvents(nid, 'ORDER_DISPUTED').length).toBeGreaterThanOrEqual(1);
  });

  it('PLACED again after a confirmed cancellation → DISPUTED; the cancellation data is not overwritten', async () => {
    const { nid, orderId, client, before } = await placedCopy(true);
    expect(before).toMatchObject({ cancel_state: 'CONFIRMED', observed_status: 'CANCELED' });
    seedUnconfirmedPlace(nid);
    const confirmedBefore = buyerEvents(nid, 'ORDER_CONFIRMED').length;

    // Same order ID, but reported PLACED although the buyer holds a confirmed cancellation.
    double.respond = bySplit(
      placedResponder({ orderId, result: 'PLACED', status: 'PLACED' }),
      placedResponder({ orderId, result: 'FOUND', status: 'CANCELED' }),
    );
    const r = await client.status(nid);
    expect(r).toMatchObject({
      reconciled: { requestType: 'PLACE_ORDER', result: { status: 'DISPUTED' } },
    });

    const copy = getBuyerOrder(store.db, nid);
    expect(copy).toMatchObject({
      request_state: 'DISPUTED',
      order_id: orderId,
      cancel_state: 'CONFIRMED',
      observed_status: 'CANCELED',
      canceled_at: before?.canceled_at,
      reported_product_id: before?.reported_product_id,
      reported_quantity: before?.reported_quantity,
      reported_total_cents: before?.reported_total_cents,
    });
    expect(JSON.parse(copy?.mismatch_json ?? '[]')).toContainEqual({
      field: 'status',
      agreed: 'CANCELED',
      reported: 'PLACED',
    });
    expect(buyerEvents(nid, 'ORDER_CONFIRMED')).toHaveLength(confirmedBefore);
    expect(await client.place(nid)).toMatchObject({ status: 'NOT_SENT', reason: 'ORDER_DISPUTED' });
  });

  it('the local guard stays: a new PLACE_ORDER is refused locally once an order ID is held', async () => {
    const { nid, orderId, client } = await placedCopy(false);
    const posts = double.inbound.length;
    expect(await client.place(nid)).toMatchObject({
      status: 'NOT_SENT',
      reason: 'ALREADY_ORDERED',
      orderId,
    });
    expect(double.inbound).toHaveLength(posts);
  });
});
