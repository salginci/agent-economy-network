// SPDX-License-Identifier: Apache-2.0
// T051 (Feature 003, US5): order status (US5-AC1, US5-AC4; FR-015, FR-016, FR-017; D-048, OD-6;
// contracts/a2a-order-mapping.md §4–§5, contracts/cli.md `status` and `list`).
// - GET_ORDER answers FOUND with the current authoritative status, or NO_ORDER, both as
//   TASK_STATE_COMPLETED, and is read-only on orders and stock;
// - the Market Agent records ORDER_STATUS_REPORTED and the Personal Agent ORDER_STATUS_OBSERVED;
// - another buyer's negotiation is -32001, identical to an unknown one;
// - the buyer's copy follows only validated seller answers; a contradiction is recorded as a
//   dispute and never overwrites the copy.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOrderCommand } from '../../src/cli/orderCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { createOrderClient } from '../../src/personal/order/client.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import { ORDER_NOTICE } from '../../src/shared/order/contract.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import {
  buyerCaller,
  callerFor,
  payloads,
  putProduct,
  rpc,
  sendMessage,
  taskOf,
  type Caller,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  activateSecondBuyer,
  agreedNegotiation,
  errorOf,
  orderMessage,
  orderStateSnapshot,
  sendOrder,
  stockOf,
  type AgreedIds,
} from '../support/order.js';
import { placedResponder, startSellerDouble, type SellerDouble } from '../support/sellerDouble.js';

let h: Harness;
let store: AgentStore;
let double: SellerDouble;
let token: Caller;
let other: Awaited<ReturnType<typeof activateSecondBuyer>>;
let otherToken: Caller;

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
  double = await startSellerDouble(h);
  token = await buyerCaller(h);
  other = await activateSecondBuyer(h);
  otherToken = await callerFor(h, other.agentId, h.market.agentId);
});
afterAll(async () => {
  store?.close();
  await double?.close();
  await other?.close();
  await h?.close();
});

const io = () => {
  const out: string[] = [];
  return {
    out,
    io: { stdout: (t: string) => out.push(t), stderr: (t: string) => out.push(t), shellEnv: {} },
  };
};
const order = (...args: string[]) => {
  const c = io();
  return runOrderCommand(['--config', h.personal.configPath, ...args], c.io).then((code) => ({
    code,
    text: c.out.join('\n'),
  }));
};

/** A real Feature 002 agreement on both sides, at the round-0 list price. */
async function agree(productId: string, quantity: number, stock: number, listCents = 500) {
  await putProduct(h, productId, {
    listPriceCents: listCents,
    floorPriceCents: listCents - 100,
    stockQuantity: stock,
  });
  setLimit(store, { productId, currency: 'USD', targetCents: listCents, maxCents: listCents });
  const r = await createPersonalNegotiator({ config: h.personal.config, store }).negotiate({
    productId,
    quantity,
  });
  if (!r.ok || r.outcome !== 'AGREED') throw new Error(`not agreed: ${JSON.stringify(r)}`);
  return r.negotiationId;
}

interface StatusTask {
  state: string;
  payload: Record<string, unknown>;
}
const getOrder = async (t: Caller, ids: AgreedIds, messageId?: string): Promise<StatusTask> =>
  taskOf(
    await sendOrder(
      h,
      t,
      orderMessage('GET_ORDER', ids, messageId !== undefined ? { messageId } : {}),
    ),
  );

const marketEvents = (nid: string, type: string) =>
  exportEvents(h.market.runtime.store, { negotiationId: nid }).filter((e) => e.eventType === type);
const buyerEvents = (nid: string, type: string) =>
  exportEvents(store, { negotiationId: nid }).filter((e) => e.eventType === type);
const orderTasks = (nid: string) =>
  h.market.runtime.store.db
    .prepare('SELECT * FROM order_task WHERE negotiation_id = ? ORDER BY created_at')
    .all(nid) as { request_type: string; task_state: string; order_id: string | null }[];

describe('GET_ORDER at the Market Agent (authoritative, read-only)', () => {
  it('FOUND: the current PLACED order as TASK_STATE_COMPLETED; nothing changes; ORDER_STATUS_REPORTED', async () => {
    await putProduct(h, 'st-raw', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 9 });
    const ids = await agreedNegotiation(h, { productId: 'st-raw', quantity: 2, token });
    const placed = taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', ids)));
    expect(placed.state).toBe('TASK_STATE_COMPLETED');
    const placedOrder = placed.payload['order'] as Record<string, unknown>;

    const before = orderStateSnapshot(h);
    const stock = await stockOf(h, 'st-raw');
    const found = await getOrder(token, ids);

    expect(found.state).toBe('TASK_STATE_COMPLETED');
    expect(found.payload).toMatchObject({
      type: 'ORDER_RESPONSE',
      inResponseTo: 'GET_ORDER',
      result: 'FOUND',
      negotiationId: ids.negotiationId,
      notice: ORDER_NOTICE,
    });
    expect(found.payload['reason']).toBeUndefined();
    expect(found.payload['order']).toEqual(placedOrder); // the authoritative record, unchanged
    expect(found.payload['orderWindowEndsAt']).toBe(placed.payload['orderWindowEndsAt']);

    // Read-only on orders and stock: only the task, the duplicate record and events are added.
    const after = orderStateSnapshot(h);
    expect(after['market_order']).toBe(before['market_order']);
    expect(after['catalog']).toBe(before['catalog']);
    expect(after['order_task']).toBe((before['order_task'] as number) + 1);
    expect(await stockOf(h, 'st-raw')).toBe(stock);

    expect(orderTasks(ids.negotiationId).at(-1)).toMatchObject({
      request_type: 'GET_ORDER',
      task_state: 'TASK_STATE_COMPLETED',
      order_id: placedOrder['orderId'],
    });
    const reported = marketEvents(ids.negotiationId, 'ORDER_STATUS_REPORTED');
    expect(reported).toHaveLength(1);
    expect(reported[0]).toMatchObject({
      orderId: placedOrder['orderId'],
      truthLabel: 'LIVE',
      summary: { status: 'PLACED' },
    });
  });

  it('NO_ORDER for an agreement without an order, as TASK_STATE_COMPLETED with no order', async () => {
    await putProduct(h, 'st-none', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 4 });
    const ids = await agreedNegotiation(h, { productId: 'st-none', quantity: 1, token });
    const before = orderStateSnapshot(h);
    const none = await getOrder(token, ids);
    expect(none.state).toBe('TASK_STATE_COMPLETED');
    expect(none.payload).toMatchObject({ inResponseTo: 'GET_ORDER', result: 'NO_ORDER' });
    expect(none.payload['order']).toBeUndefined();
    expect(typeof none.payload['orderWindowEndsAt']).toBe('string'); // still AGREED
    expect(orderStateSnapshot(h)['market_order']).toBe(before['market_order']);
    expect(orderStateSnapshot(h)['catalog']).toBe(before['catalog']);
    expect(marketEvents(ids.negotiationId, 'ORDER_STATUS_REPORTED')[0]).toMatchObject({
      orderId: null,
      summary: { status: 'NO_ORDER' },
    });
  });

  it('NO_ORDER for the caller’s negotiation that is not AGREED (no order window)', async () => {
    await putProduct(h, 'st-open', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 4 });
    const nid = randomUUIDv7();
    const quote = taskOf(await rpc(h, token, sendMessage(payloads.quote(nid, 'st-open', 1))));
    const none = await getOrder(token, {
      negotiationId: nid,
      taskId: quote.id,
      contextId: quote.contextId,
      unitPriceCents: 0,
      totalCents: 0,
    });
    expect(none.state).toBe('TASK_STATE_COMPLETED');
    expect(none.payload['result']).toBe('NO_ORDER');
    expect(none.payload['orderWindowEndsAt']).toBeUndefined();
  });

  it('US5-AC4: another buyer’s negotiation gets the same -32001 as an unknown one; nothing recorded', async () => {
    await putProduct(h, 'st-for', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 4 });
    const theirs = await agreedNegotiation(h, {
      productId: 'st-for',
      quantity: 1,
      token: otherToken,
    });
    expect(taskOf(await sendOrder(h, otherToken, orderMessage('PLACE_ORDER', theirs))).state).toBe(
      'TASK_STATE_COMPLETED',
    );
    const before = orderStateSnapshot(h);
    const withoutId = (text: string) => text.replace(/"id":"[^"]*"/, '"id":"_"');
    const foreign = await sendOrder(h, token, orderMessage('GET_ORDER', theirs));
    const unknown = await sendOrder(
      h,
      token,
      orderMessage('GET_ORDER', { ...theirs, negotiationId: randomUUIDv7() }),
    );
    expect(errorOf(foreign)).toEqual({
      code: -32001,
      reason: 'NEGOTIATION_NOT_FOUND',
      domain: 'aen.order',
    });
    expect(withoutId(foreign.text)).toBe(withoutId(unknown.text));
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(marketEvents(theirs.negotiationId, 'ORDER_STATUS_REPORTED')).toHaveLength(0);
  });

  it('a repeated GET_ORDER messageId replays the stored answer (D-051); a new messageId reads again', async () => {
    await putProduct(h, 'st-dup', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 4 });
    const ids = await agreedNegotiation(h, { productId: 'st-dup', quantity: 1, token });
    const messageId = randomUUIDv7();
    const first = await sendOrder(h, token, orderMessage('GET_ORDER', ids, { messageId }));
    const again = await sendOrder(h, token, orderMessage('GET_ORDER', ids, { messageId }));
    expect(again.json['result']).toEqual(first.json['result']);
    expect(marketEvents(ids.negotiationId, 'DUPLICATE_MESSAGE_REPLAYED')).toHaveLength(1);
    expect(marketEvents(ids.negotiationId, 'ORDER_STATUS_REPORTED')).toHaveLength(1);
    await sendOrder(h, token, orderMessage('PLACE_ORDER', ids));
    expect((await getOrder(token, ids)).payload['result']).toBe('FOUND');
  });
});

describe('`order status` and `order list` (Personal Agent, real Market Agent)', () => {
  it('US5-AC1: status reports the authoritative PLACED order and updates the copy; ORDER_STATUS_OBSERVED', async () => {
    const nid = await agree('st-cli', 2, 6);
    expect((await order('place', nid)).code).toBe(0);
    const seller = h.market.runtime.store.db
      .prepare('SELECT order_id, status FROM market_order WHERE negotiation_id = ?')
      .get(nid) as { order_id: string; status: string };
    const stock = await stockOf(h, 'st-cli');

    const r = await order('status', nid);
    expect(r.code).toBe(0);
    expect(r.text).toContain(`order ${seller.order_id}`);
    expect(r.text).toContain('status PLACED');
    expect(r.text).toMatch(/not paid/);
    expect(r.text).not.toMatch(/reconciled/); // nothing was unconfirmed
    expect(await stockOf(h, 'st-cli')).toBe(stock);

    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'CONFIRMED',
      order_id: seller.order_id,
      observed_status: 'PLACED',
    });
    const observed = buyerEvents(nid, 'ORDER_STATUS_OBSERVED');
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({
      orderId: seller.order_id,
      truthLabel: 'LIVE',
      summary: { status: 'PLACED' },
    });
    expect(marketEvents(nid, 'ORDER_STATUS_REPORTED')).toHaveLength(1);
  });

  it('status on an agreement without an order: NO_ORDER, exit 0; no copy is invented', async () => {
    const nid = await agree('st-cli-none', 1, 3);
    const r = await order('status', nid);
    expect(r.code).toBe(0);
    expect(r.text).toContain('NO_ORDER');
    expect(getBuyerOrder(store.db, nid)).toBeUndefined();
    expect(buyerEvents(nid, 'ORDER_STATUS_OBSERVED')[0]).toMatchObject({
      orderId: null,
      summary: { status: 'NO_ORDER' },
    });
  });

  it('status for an unknown negotiation is refused locally (exit 1) without contacting the seller', async () => {
    const before = orderStateSnapshot(h);
    const r = await order('status', randomUUIDv7());
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/NEGOTIATION_UNKNOWN/);
    expect(orderStateSnapshot(h)).toEqual(before);
  });

  it('list reads only the buyer’s own store (no seller call) and shows each copy', async () => {
    const placed = await agree('st-list', 1, 3);
    expect((await order('place', placed)).code).toBe(0);
    const before = orderStateSnapshot(h);
    const r = await order('list');
    expect(r.code).toBe(0);
    expect(orderStateSnapshot(h)).toEqual(before); // the Market Agent saw nothing
    const copy = getBuyerOrder(store.db, placed);
    const line = r.text.split('\n').find((l) => l.includes(placed));
    expect(line).toBeDefined();
    expect(line).toContain(`order ${copy?.order_id}`);
    expect(line).toContain('request CONFIRMED');
    expect(line).toContain('status PLACED');
    expect(line).toContain('cancel NONE');
    expect(r.text).toMatch(/not paid/);
  });

  it('usage errors exit 2', async () => {
    expect((await order('status')).code).toBe(2);
    expect((await order('status', 'not-a-uuid')).code).toBe(2);
    expect((await order('list', randomUUIDv7())).code).toBe(2);
  });
});

describe('contradictions are disputes; the copy is never overwritten (OD-6, FR-016)', () => {
  it('a GET answer with other terms than the agreement → DISPUTED, exit 1; confirmed values kept', async () => {
    const orderId = randomUUIDv7();
    double.respond = placedResponder({ orderId });
    const nid = double.agreement(store);
    const client = createOrderClient({ config: h.personal.config, store });
    expect((await client.place(nid)).status).toBe('PLACED');
    const confirmed = getBuyerOrder(store.db, nid);

    double.respond = placedResponder({ orderId, result: 'FOUND', quantity: 3 });
    const r = await order('status', nid);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/DISPUTED/);
    expect(r.text).toMatch(/quantity agreed 1 reported 3/);
    const copy = getBuyerOrder(store.db, nid);
    expect(copy).toMatchObject({
      request_state: 'DISPUTED',
      order_id: orderId,
      reported_quantity: confirmed?.reported_quantity,
      reported_total_cents: confirmed?.reported_total_cents,
    });
    expect(buyerEvents(nid, 'ORDER_DISPUTED')).toHaveLength(1);

    // A later consistent answer never clears the dispute.
    double.respond = placedResponder({ orderId, result: 'FOUND' });
    const again = await client.status(nid);
    expect(again).toMatchObject({ status: 'FOUND', disputed: true });
    expect(getBuyerOrder(store.db, nid)?.request_state).toBe('DISPUTED');
  });

  it('NO_ORDER for a confirmed order → DISPUTED; the order ID and observed status are kept', async () => {
    const orderId = randomUUIDv7();
    double.respond = placedResponder({ orderId });
    const nid = double.agreement(store);
    const client = createOrderClient({ config: h.personal.config, store });
    expect((await client.place(nid)).status).toBe('PLACED');

    double.respond = placedResponder({ result: 'NO_ORDER' });
    const r = await client.status(nid);
    expect(r).toMatchObject({
      status: 'NO_ORDER',
      disputed: true,
      mismatches: [{ field: 'status', agreed: 'PLACED', reported: 'NO_ORDER' }],
    });
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'DISPUTED',
      order_id: orderId,
      observed_status: 'PLACED',
    });
  });

  it('a FOUND answer for another order ID than the confirmed one → DISPUTED; the first ID is kept', async () => {
    const orderId = randomUUIDv7();
    double.respond = placedResponder({ orderId });
    const nid = double.agreement(store);
    const client = createOrderClient({ config: h.personal.config, store });
    expect((await client.place(nid)).status).toBe('PLACED');

    double.respond = placedResponder({ result: 'FOUND' }); // a new random order ID
    const r = await client.status(nid);
    expect(r).toMatchObject({ status: 'FOUND', disputed: true });
    expect(r.status === 'FOUND' && r.mismatches.map((m) => m.field)).toContain('orderId');
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'DISPUTED',
      order_id: orderId,
    });
  });

  it('a GET answer whose result does not belong to GET_ORDER is invalid; the copy is unchanged', async () => {
    const orderId = randomUUIDv7();
    double.respond = placedResponder({ orderId });
    const nid = double.agreement(store);
    const client = createOrderClient({ config: h.personal.config, store });
    expect((await client.place(nid)).status).toBe('PLACED');
    const before = getBuyerOrder(store.db, nid);

    double.respond = placedResponder({ orderId, result: 'PLACED' }); // PLACED answering GET_ORDER
    const r = await client.status(nid);
    expect(r).toMatchObject({ status: 'UNCONFIRMED', reason: 'INVALID_SELLER_RESPONSE' });
    expect(getBuyerOrder(store.db, nid)).toEqual(before);
    expect(buyerEvents(nid, 'ORDER_STATUS_OBSERVED')).toHaveLength(0);
  });
});
