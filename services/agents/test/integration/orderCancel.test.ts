// SPDX-License-Identifier: Apache-2.0
// T061 (Feature 003, US7): cancellation of a PLACED order (Q11; US7-AC1/2/4/5; FR-020–FR-020c,
// OD-2, OD-3, OD-7; D-048, D-050, D-051; contracts/a2a-order-mapping.md §3–§5, contracts/cli.md
// `cancel`). With the buyer side of T066 (`order cancel`, reconciliation through `order status`).
// - CANCEL_ORDER is a business request in a new task: PLACED → CANCELED and stock + q in one
//   transaction; ORDER_CANCELED and STOCK_RESTORED on the seller, ORDER_CANCELED on the buyer.
// - The same messageId replays; a new messageId answers ALREADY_CANCELED; stock is restored once.
// - A CANCELED order is final and still the agreement's one order (ALREADY_ORDERED).
// - Unknown, foreign and other-negotiation orders get one uniform -32001 ORDER_NOT_FOUND.
// - A failure inside the transaction rolls back both the status change and the restoration.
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
import { buyerCaller, callerFor, putProduct, taskOf, type Caller } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  activateSecondBuyer,
  agreedNegotiation,
  errorOf,
  interruptMarketA2A,
  orderMessage,
  orderStateSnapshot,
  sendOrder,
  stockOf,
  type AgreedIds,
} from '../support/order.js';
import {
  errorResponder,
  placedResponder,
  startSellerDouble,
  type SellerDouble,
} from '../support/sellerDouble.js';

let h: Harness;
let token: Caller;
let other: Awaited<ReturnType<typeof activateSecondBuyer>>;
let otherToken: Caller;
let store: AgentStore;
let double: SellerDouble;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  other = await activateSecondBuyer(h);
  otherToken = await callerFor(h, other.agentId, h.market.agentId);
  store = openPersonalStore(h.personal.config);
  double = await startSellerDouble(h);
});
afterAll(async () => {
  store?.close();
  await double?.close();
  await other?.close();
  await h?.close();
});

const marketDb = () => h.market.runtime.store.db;
const sellerOrder = (orderId: string) =>
  marketDb().prepare('SELECT * FROM market_order WHERE order_id = ?').get(orderId) as
    Record<string, unknown> | undefined;
const marketEvents = (nid: string, type: string) =>
  exportEvents(h.market.runtime.store, { negotiationId: nid }).filter((e) => e.eventType === type);
const buyerEvents = (nid: string, type: string) =>
  exportEvents(store, { negotiationId: nid }).filter((e) => e.eventType === type);

/** A genuine agreement placed over A2A by `t` (default: the harness buyer); returns its order ID. */
async function placed(
  productId: string,
  quantity: number,
  stock: number,
  t = token,
): Promise<AgreedIds & { orderId: string }> {
  await putProduct(h, productId, {
    listPriceCents: 700,
    floorPriceCents: 600,
    stockQuantity: stock,
  });
  const ids = await agreedNegotiation(h, { productId, quantity, token: t });
  const task = taskOf(await sendOrder(h, t, orderMessage('PLACE_ORDER', ids)));
  if (task.payload['result'] !== 'PLACED') throw new Error(`not placed: ${JSON.stringify(task)}`);
  return { ...ids, orderId: (task.payload['order'] as { orderId: string }).orderId };
}

const cancel = (ids: AgreedIds, orderId: string, messageId?: string, t = token) =>
  sendOrder(
    h,
    t,
    orderMessage('CANCEL_ORDER', ids, {
      orderId,
      ...(messageId !== undefined ? { messageId } : {}),
    }),
  );

describe('CANCEL_ORDER at the Market Agent', () => {
  it('US7-AC1: PLACED → CANCELED in a new completed task; stock + q; ORDER_CANCELED and STOCK_RESTORED', async () => {
    const o = await placed('cx-basic', 3, 10);
    expect(await stockOf(h, 'cx-basic')).toBe(7);
    const r = await cancel(o, o.orderId);
    const task = taskOf(r);
    expect(task.state).toBe('TASK_STATE_COMPLETED');
    expect(task.contextId).toBe(o.contextId);
    expect(task.id).not.toBe(o.taskId);
    expect(task.payload).toMatchObject({
      type: 'ORDER_RESPONSE',
      inResponseTo: 'CANCEL_ORDER',
      result: 'CANCELED',
      negotiationId: o.negotiationId,
      notice: ORDER_NOTICE,
      order: { orderId: o.orderId, status: 'CANCELED', quantity: 3 },
    });
    expect(task.payload['reason']).toBeUndefined();
    const message = (r.json['result'] as { task: { status: { message: Record<string, unknown> } } })
      .task.status.message;
    expect(message['referenceTaskIds']).toEqual([o.taskId]);
    expect(await stockOf(h, 'cx-basic')).toBe(10);

    const row = sellerOrder(o.orderId);
    expect(row).toMatchObject({ status: 'CANCELED', cancel_task_id: task.id });
    expect(typeof row?.['canceled_at']).toBe('string');
    expect((task.payload['order'] as { canceledAt: string }).canceledAt).toBe(row?.['canceled_at']);
    expect(
      marketDb()
        .prepare('SELECT request_type, order_id, task_state FROM order_task WHERE task_id = ?')
        .get(task.id),
    ).toEqual({
      request_type: 'CANCEL_ORDER',
      order_id: o.orderId,
      task_state: 'TASK_STATE_COMPLETED',
    });

    const canceled = marketEvents(o.negotiationId, 'ORDER_CANCELED');
    const restored = marketEvents(o.negotiationId, 'STOCK_RESTORED');
    expect(canceled).toHaveLength(1);
    expect(canceled[0]).toMatchObject({
      orderId: o.orderId,
      summary: { canceledAt: row?.['canceled_at'] },
    });
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({
      orderId: o.orderId,
      truthLabel: 'LIVE',
      summary: { productId: 'cx-basic', quantity: 3, before: 7, after: 10, productRemoved: false },
    });
  });

  it('US7-AC2: the same messageId replays the stored result; stock is not restored again', async () => {
    const o = await placed('cx-replay', 2, 6);
    const messageId = randomUUIDv7();
    const first = await cancel(o, o.orderId, messageId);
    const again = await cancel(o, o.orderId, messageId);
    expect(again.json['result']).toEqual(first.json['result']);
    expect(marketEvents(o.negotiationId, 'DUPLICATE_MESSAGE_REPLAYED')).toHaveLength(1);
    expect(marketEvents(o.negotiationId, 'STOCK_RESTORED')).toHaveLength(1);
    expect(await stockOf(h, 'cx-replay')).toBe(6);
  });

  it('US7-AC2: a new messageId for a CANCELED order → ALREADY_CANCELED (completed); nothing changes', async () => {
    const o = await placed('cx-again', 2, 6);
    taskOf(await cancel(o, o.orderId));
    const before = orderStateSnapshot(h);
    const row = sellerOrder(o.orderId);
    const again = taskOf(await cancel(o, o.orderId));
    expect(again).toMatchObject({
      state: 'TASK_STATE_COMPLETED',
      payload: {
        result: 'ALREADY_CANCELED',
        order: { orderId: o.orderId, status: 'CANCELED', canceledAt: row?.['canceled_at'] },
      },
    });
    expect(sellerOrder(o.orderId)).toEqual(row);
    expect(await stockOf(h, 'cx-again')).toBe(6);
    expect(orderStateSnapshot(h)['catalog']).toBe(before['catalog']);
    expect(marketEvents(o.negotiationId, 'ORDER_CANCELED')).toHaveLength(1);
    expect(marketEvents(o.negotiationId, 'STOCK_RESTORED')).toHaveLength(1);
  });

  it('US7-AC5: PLACE_ORDER after cancellation → ALREADY_ORDERED with the CANCELED order (never replaced)', async () => {
    const o = await placed('cx-final', 1, 4);
    taskOf(await cancel(o, o.orderId));
    const r = taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', o)));
    expect(r).toMatchObject({
      state: 'TASK_STATE_REJECTED',
      payload: { result: 'ALREADY_ORDERED', order: { orderId: o.orderId, status: 'CANCELED' } },
    });
    expect(await stockOf(h, 'cx-final')).toBe(4);
    expect(
      (
        marketDb()
          .prepare('SELECT COUNT(*) AS c FROM market_order WHERE negotiation_id = ?')
          .get(o.negotiationId) as { c: number }
      ).c,
    ).toBe(1);
  });

  it('SC-005: 10 parallel new PLACE_ORDER requests for a CANCELED order → still one order, no decrement', async () => {
    const o = await placed('cx-sc005', 2, 6);
    taskOf(await cancel(o, o.orderId));
    expect(await stockOf(h, 'cx-sc005')).toBe(6);
    const answers = await Promise.all(
      Array.from({ length: 10 }, () => sendOrder(h, token, orderMessage('PLACE_ORDER', o))),
    );
    for (const a of answers)
      expect(taskOf(a)).toMatchObject({
        state: 'TASK_STATE_REJECTED',
        payload: { result: 'ALREADY_ORDERED', order: { orderId: o.orderId, status: 'CANCELED' } },
      });
    expect(await stockOf(h, 'cx-sc005')).toBe(6);
    expect(
      (
        marketDb()
          .prepare('SELECT COUNT(*) AS c FROM market_order WHERE negotiation_id = ?')
          .get(o.negotiationId) as { c: number }
      ).c,
    ).toBe(1);
    expect(marketEvents(o.negotiationId, 'STOCK_DECREMENTED')).toHaveLength(1);
  });

  it('US7-AC4: another buyer’s order, an unknown order and an unknown negotiation → one uniform -32001 ORDER_NOT_FOUND', async () => {
    const mine = await placed('cx-own', 1, 5);
    const theirs = await placed('cx-own', 1, 5, otherToken);
    const before = orderStateSnapshot(h);
    const withoutId = (text: string) => text.replace(/"id":"[^"]*"/, '"id":"_"');
    const answers = [
      await cancel(mine, theirs.orderId), // their order under my negotiation
      await cancel(theirs, theirs.orderId), // their negotiation and order
      await cancel(mine, randomUUIDv7()), // an unknown order
      await cancel({ ...mine, negotiationId: randomUUIDv7() }, mine.orderId), // unknown negotiation
    ];
    for (const a of answers)
      expect(errorOf(a)).toEqual({ code: -32001, reason: 'ORDER_NOT_FOUND', domain: 'aen.order' });
    const texts = answers.map((a) => withoutId(a.text));
    expect(new Set(texts).size).toBe(1);
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(sellerOrder(theirs.orderId)?.['status']).toBe('PLACED');
    expect(sellerOrder(mine.orderId)?.['status']).toBe('PLACED');
  });

  it('an order ID of another of the caller’s own negotiations → -32001; neither order changes', async () => {
    const a = await placed('cx-cross', 1, 5);
    const b = await placed('cx-cross', 1, 5);
    const before = orderStateSnapshot(h);
    expect(errorOf(await cancel(a, b.orderId))).toEqual({
      code: -32001,
      reason: 'ORDER_NOT_FOUND',
      domain: 'aen.order',
    });
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(sellerOrder(a.orderId)?.['status']).toBe('PLACED');
    expect(sellerOrder(b.orderId)?.['status']).toBe('PLACED');
  });

  it('correlation and contract are checked before any change', async () => {
    const o = await placed('cx-corr', 1, 5);
    const before = orderStateSnapshot(h);
    const wrongContext = await sendOrder(
      h,
      token,
      orderMessage('CANCEL_ORDER', o, { orderId: o.orderId, contextId: randomUUIDv7() }),
    );
    expect(errorOf(wrongContext)).toMatchObject({
      code: -32602,
      reason: 'ORDER_CORRELATION_MISMATCH',
    });
    const noOrderId = await sendOrder(h, token, orderMessage('CANCEL_ORDER', o));
    expect(errorOf(noOrderId)).toMatchObject({ code: -32602, reason: 'ORDER_CONTRACT_INVALID' });
    const withTerms = await sendOrder(
      h,
      token,
      orderMessage('CANCEL_ORDER', o, { orderId: o.orderId, extra: { quantity: 1 } }),
    );
    expect(errorOf(withTerms)).toMatchObject({ code: -32602, reason: 'ORDER_CONTRACT_INVALID' });
    expect(orderStateSnapshot(h)).toEqual(before);
  });

  it('D-050: a failure while restoring stock rolls back the status change too; the same messageId then succeeds once', async () => {
    const o = await placed('cx-rollback', 2, 5);
    const db = marketDb();
    db.exec(`CREATE TEMP TRIGGER cx_fail BEFORE UPDATE OF stock_quantity ON catalog_product
             WHEN NEW.product_id = 'cx-rollback'
             BEGIN SELECT RAISE(ABORT, 'test-injected restore failure'); END;`);
    const before = orderStateSnapshot(h);
    const messageId = randomUUIDv7();
    let failed;
    try {
      failed = await cancel(o, o.orderId, messageId);
    } finally {
      db.exec('DROP TRIGGER temp.cx_fail');
    }
    expect(errorOf(failed).code).toBe(-32603);
    expect(orderStateSnapshot(h)).toEqual(before); // no task, duplicate record, event or stock change
    expect(sellerOrder(o.orderId)).toMatchObject({
      status: 'PLACED',
      canceled_at: null,
      cancel_task_id: null,
    });
    expect(await stockOf(h, 'cx-rollback')).toBe(3);

    // Not stored for replay: the same message is processed normally afterwards.
    expect(taskOf(await cancel(o, o.orderId, messageId)).payload['result']).toBe('CANCELED');
    expect(await stockOf(h, 'cx-rollback')).toBe(5);
    expect(marketEvents(o.negotiationId, 'STOCK_RESTORED')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// T066: the buyer owner's `order cancel`, and reconciliation of an unconfirmed cancellation.

const order = async (...args: string[]) => {
  const out: string[] = [];
  const code = await runOrderCommand(['--config', h.personal.configPath, ...args], {
    stdout: (t: string) => out.push(t),
    stderr: (t: string) => out.push(t),
    shellEnv: {},
  });
  return { code, text: out.join('\n') };
};

/** A real agreement on both sides (Personal Agent negotiator), at the round-0 list price. */
async function agree(productId: string, quantity: number, stock: number) {
  await putProduct(h, productId, {
    listPriceCents: 500,
    floorPriceCents: 400,
    stockQuantity: stock,
  });
  setLimit(store, { productId, currency: 'USD', targetCents: 500, maxCents: 500 });
  const r = await createPersonalNegotiator({ config: h.personal.config, store }).negotiate({
    productId,
    quantity,
  });
  if (!r.ok || r.outcome !== 'AGREED') throw new Error(`not agreed: ${JSON.stringify(r)}`);
  return r.negotiationId;
}
const sellerOrderOf = (nid: string) =>
  marketDb().prepare('SELECT * FROM market_order WHERE negotiation_id = ?').get(nid) as
    Record<string, unknown> | undefined;
const marketCounts = () =>
  JSON.stringify([
    marketDb().prepare('SELECT COUNT(*) AS c FROM processed_message').get(),
    marketDb().prepare('SELECT COUNT(*) AS c FROM agent_event').get(),
  ]);
const cancelMessages = (nid: string) =>
  store.db
    .prepare(
      `SELECT message_id, payload_json, response_json FROM outbound_message WHERE negotiation_id = ?
         AND json_extract(payload_json, '$.params.message.parts[0].data.type') = 'CANCEL_ORDER'
       ORDER BY created_at, rowid`,
    )
    .all(nid) as { message_id: string; payload_json: string; response_json: string | null }[];

describe('`order cancel` (Personal Agent, real Market Agent)', () => {
  it('cancels the confirmed order: CANCELED, stock restored once, the copy and both agents record it', async () => {
    const nid = await agree('cb-ok', 2, 6);
    expect((await order('place', nid)).code).toBe(0);
    expect(await stockOf(h, 'cb-ok')).toBe(4);
    const r = await order('cancel', nid);
    expect(r.code).toBe(0);
    const seller = sellerOrderOf(nid);
    expect(r.text).toContain(`order ${seller?.['order_id'] as string}`);
    expect(r.text).toMatch(/CANCELED/);
    expect(r.text).toMatch(/stock restored/);
    expect(r.text).toMatch(/not paid/);
    expect(seller).toMatchObject({ status: 'CANCELED' });
    expect(await stockOf(h, 'cb-ok')).toBe(6);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'CONFIRMED',
      observed_status: 'CANCELED',
      cancel_state: 'CONFIRMED',
      canceled_at: seller?.['canceled_at'],
      cancel_task_id: seller?.['cancel_task_id'],
    });
    const buyerCanceled = buyerEvents(nid, 'ORDER_CANCELED');
    expect(buyerCanceled).toHaveLength(1);
    expect(buyerCanceled[0]).toMatchObject({
      orderId: seller?.['order_id'],
      summary: { canceledAt: seller?.['canceled_at'], result: 'CANCELED' },
    });
    expect(marketEvents(nid, 'ORDER_CANCELED')).toHaveLength(1);
    expect(cancelMessages(nid).every((m) => m.response_json !== null)).toBe(true);

    // A repeat is reported again from the confirmed copy, without contacting the seller.
    const counts = marketCounts();
    const again = await order('cancel', nid);
    expect(again.code).toBe(0);
    expect(again.text).toMatch(/already canceled/i);
    expect(marketCounts()).toBe(counts);
    expect(cancelMessages(nid)).toHaveLength(1);

    // The agreement's one order is used: place is refused locally; status reports CANCELED.
    expect((await order('place', nid)).text).toMatch(/ALREADY_ORDERED/);
    const status = await order('status', nid);
    expect(status.code).toBe(0);
    expect(status.text).toContain('status CANCELED');
    expect(getBuyerOrder(store.db, nid)?.request_state).toBe('CONFIRMED');
  });

  it('is refused locally without a confirmed order ID, or for an unknown negotiation (exit 1, nothing sent)', async () => {
    const nid = await agree('cb-none', 1, 3);
    const counts = marketCounts();
    const r = await order('cancel', nid);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/NO_CONFIRMED_ORDER/);
    expect(r.text).toMatch(/order status/);
    expect((await order('cancel', randomUUIDv7())).text).toMatch(/NEGOTIATION_UNKNOWN/);
    expect(marketCounts()).toBe(counts);
    expect(cancelMessages(nid)).toHaveLength(0);
  });

  it('usage errors exit 2', async () => {
    expect((await order('cancel')).code).toBe(2);
    expect((await order('cancel', 'nope')).code).toBe(2);
  });
});

describe('`order cancel` answer validation (seller test double)', () => {
  const placedAtDouble = async () => {
    const orderId = randomUUIDv7();
    double.respond = placedResponder({ orderId });
    const nid = double.agreement(store);
    expect((await createOrderClient({ config: h.personal.config, store }).place(nid)).status).toBe(
      'PLACED',
    );
    return { nid, orderId };
  };

  it('-32001 ORDER_NOT_FOUND → REFUSED ORDER_NOT_FOUND (exit 1); the copy keeps its order', async () => {
    const { nid, orderId } = await placedAtDouble();
    double.respond = errorResponder(-32001, 'ORDER_NOT_FOUND');
    const r = await order('cancel', nid);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/REFUSED ORDER_NOT_FOUND/);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      order_id: orderId,
      observed_status: 'PLACED',
      cancel_state: 'REFUSED',
    });
  });

  it.each([
    ['another order ID', () => placedResponder({ result: 'CANCELED' })],
    [
      'the order still PLACED',
      (orderId: string) => placedResponder({ orderId, result: 'CANCELED', status: 'PLACED' }),
    ],
  ])('a CANCELED answer naming %s → DISPUTED; never recorded as canceled', async (_l, make) => {
    const { nid, orderId } = await placedAtDouble();
    double.respond = make(orderId);
    const r = await order('cancel', nid);
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/DISPUTED/);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'DISPUTED',
      order_id: orderId,
      observed_status: 'PLACED',
      canceled_at: null,
    });
    expect(getBuyerOrder(store.db, nid)?.cancel_state).not.toBe('CONFIRMED');
    expect(buyerEvents(nid, 'ORDER_CANCELED')).toHaveLength(0);
    expect(buyerEvents(nid, 'ORDER_DISPUTED')).toHaveLength(1);
  });

  it('clarified 2026-12-18: a disputed cancellation is kept, never resent by status, and needs manual review', async () => {
    const { nid, orderId } = await placedAtDouble();
    double.respond = placedResponder({ orderId, result: 'CANCELED', status: 'PLACED' });
    expect((await order('cancel', nid)).code).toBe(1);
    const [stored] = cancelMessages(nid);
    expect(stored?.response_json).not.toBeNull(); // the contradictory answer closed the request
    const disputed = getBuyerOrder(store.db, nid);
    expect(disputed).toMatchObject({ request_state: 'DISPUTED', cancel_state: 'REQUESTED' });

    // The seller still reports the order PLACED (no valid transition): status reads, never resends.
    double.respond = placedResponder({ orderId, result: 'FOUND' });
    const cancelPosts = () =>
      double.inbound.filter((r) => r.method === 'POST' && r.body.includes('"CANCEL_ORDER"')).length;
    const postsBefore = cancelPosts();
    for (let i = 0; i < 2; i++) {
      const r = await order('status', nid);
      expect(r.code).toBe(1);
      expect(r.text).toMatch(/DISPUTED/);
      expect(r.text).toMatch(/Manual review required/);
    }
    expect(cancelPosts()).toBe(postsBefore);
    expect(
      buyerEvents(nid, 'ORDER_REQUESTED').filter((e) => e.summary['resend'] === true),
    ).toHaveLength(0);
    expect(cancelMessages(nid)).toEqual([stored]); // the request record is kept unchanged
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'DISPUTED',
      cancel_state: 'REQUESTED', // never CONFIRMED or REFUSED
      observed_status: 'PLACED',
      order_id: orderId,
      mismatch_json: disputed?.mismatch_json,
    });
    const list = await order('list');
    expect(list.text.split('\n').find((l) => l.includes(nid))).toMatch(
      /request DISPUTED.*manual review required/,
    );
  });

  it('a result that does not belong to CANCEL_ORDER is invalid: unconfirmed, nothing recorded', async () => {
    const { nid, orderId } = await placedAtDouble();
    const before = getBuyerOrder(store.db, nid);
    double.respond = placedResponder({ orderId, result: 'FOUND' });
    const r = await createOrderClient({ config: h.personal.config, store }).cancel(nid);
    expect(r).toMatchObject({ status: 'UNCONFIRMED', reason: 'INVALID_SELLER_RESPONSE' });
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: before?.request_state,
      order_id: orderId,
      observed_status: 'PLACED',
      canceled_at: null,
      cancel_state: 'REQUESTED', // still unconfirmed: `order status` reconciles it
    });
    expect(buyerEvents(nid, 'ORDER_CANCELED')).toHaveLength(0);
  });
});

describe('D-051: an unconfirmed cancellation is reconciled by `order status`', () => {
  it('processed, response lost: status resends the same messageId, gets the replay; stock restored once', async () => {
    const nid = await agree('cr-lost', 2, 6);
    expect((await order('place', nid)).code).toBe(0);
    const down = interruptMarketA2A(h);
    try {
      const r = await order('cancel', nid);
      expect(r.code).toBe(1);
      expect(r.text).toMatch(/unconfirmed/);
      expect(r.text).not.toMatch(/CANCELED/);
      expect(down.dropped).toHaveLength(2); // at most 2 transport attempts
      expect(down.dropped[1]).toBe(down.dropped[0]);
      expect(getBuyerOrder(store.db, nid)).toMatchObject({
        cancel_state: 'REQUESTED',
        observed_status: 'PLACED',
      });
      // A second cancel is refused locally while one is unconfirmed; it is not taken for a placement.
      const second = await order('cancel', nid);
      expect(second.code).toBe(1);
      expect(second.text).toMatch(/CANCEL_UNCONFIRMED_PENDING/);
      expect((await order('place', nid)).text).toMatch(/ALREADY_ORDERED/);
      expect(down.dropped).toHaveLength(2);
    } finally {
      down.restore();
    }
    // The stored body reaches the seller directly; its answer never reaches the buyer.
    const [stored] = cancelMessages(nid);
    expect(stored?.response_json).toBeNull();
    const direct = taskOf(await sendOrder(h, token, JSON.parse(stored?.payload_json as string)));
    expect(direct.payload['result']).toBe('CANCELED');
    expect(await stockOf(h, 'cr-lost')).toBe(6);

    const status = await order('status', nid);
    expect(status.code).toBe(0);
    expect(status.text).toMatch(new RegExp(`reconciled message ${stored?.message_id}: CANCELED`));
    expect(status.text).toContain('status CANCELED');
    expect(marketEvents(nid, 'DUPLICATE_MESSAGE_REPLAYED').map((e) => e.messageId)).toContain(
      stored?.message_id,
    );
    expect(marketEvents(nid, 'STOCK_RESTORED')).toHaveLength(1);
    expect(await stockOf(h, 'cr-lost')).toBe(6);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      cancel_state: 'CONFIRMED',
      observed_status: 'CANCELED',
      request_state: 'CONFIRMED',
    });
    expect(cancelMessages(nid)).toHaveLength(1);
    expect(cancelMessages(nid)[0]?.payload_json).toBe(stored?.payload_json);
  });

  it('seller stopped: status after the restart processes the stored cancellation once', async () => {
    const nid = await agree('cr-stop', 1, 4);
    expect((await order('place', nid)).code).toBe(0);
    const down = interruptMarketA2A(h);
    try {
      expect((await order('cancel', nid)).code).toBe(1);
      // While the seller is still down, status leaves it unconfirmed (exit 1).
      const pending = await order('status', nid);
      expect(pending.code).toBe(1);
      expect(pending.text).toMatch(/unconfirmed/);
      expect(sellerOrderOf(nid)?.['status']).toBe('PLACED');
    } finally {
      down.restore();
    }
    const [stored] = cancelMessages(nid);
    const status = await order('status', nid);
    expect(status.code).toBe(0);
    expect(status.text).toMatch(new RegExp(`reconciled message ${stored?.message_id}: CANCELED`));
    expect(sellerOrderOf(nid)?.['status']).toBe('CANCELED');
    expect(await stockOf(h, 'cr-stop')).toBe(4);
    expect(marketEvents(nid, 'STOCK_RESTORED')).toHaveLength(1);
    expect(getBuyerOrder(store.db, nid)?.cancel_state).toBe('CONFIRMED');
    expect(cancelMessages(nid)).toHaveLength(1);
  });
});

// Review resolution (2026-12-18, OD-6, D-051): the buyer's cancellation observation state.
// CANCELED/ALREADY_CANCELED → CONFIRMED; -32001 ORDER_NOT_FOUND → REFUSED; HTTP 401/403/503 and other
// definitive JSON-RPC errors → FAILED (buyer-side only; the seller's statuses stay PLACED/CANCELED);
// no valid response → REQUESTED (reconciled); contradiction → REQUESTED + DISPUTED.
describe('cancellation error classification: a received definitive error is not a refusal', () => {
  const placedAtDouble = async () => {
    const orderId = randomUUIDv7();
    delete double.httpStatus;
    double.respond = placedResponder({ orderId });
    const nid = double.agreement(store);
    expect((await createOrderClient({ config: h.personal.config, store }).place(nid)).status).toBe(
      'PLACED',
    );
    return { nid, orderId };
  };
  const cancelPosts = () =>
    double.inbound.filter((r) => r.method === 'POST' && r.body.includes('"CANCEL_ORDER"')).length;
  const events = buyerEvents;

  it.each([
    ['HTTP 401', { http: 401 }],
    ['HTTP 403', { http: 403 }],
    ['HTTP 503', { http: 503 }],
    [
      'JSON-RPC -32602 ORDER_EXTENSION_NOT_ACTIVATED',
      { rpc: [-32602, 'ORDER_EXTENSION_NOT_ACTIVATED'] },
    ],
    [
      'JSON-RPC -32001 NEGOTIATION_NOT_FOUND (not ORDER_NOT_FOUND)',
      { rpc: [-32001, 'NEGOTIATION_NOT_FOUND'] },
    ],
  ] as const)(
    '%s → FAILED; not resent by status; the owner may retry with a new messageId',
    async (_name, how) => {
      const { nid, orderId } = await placedAtDouble();
      if ('http' in how) double.httpStatus = how.http;
      else double.respond = errorResponder(how.rpc[0], how.rpc[1]);
      const r = await order('cancel', nid);
      expect(r.code).toBe(1);
      expect(r.text).not.toMatch(/REFUSED/);
      expect(getBuyerOrder(store.db, nid)).toMatchObject({
        order_id: orderId,
        observed_status: 'PLACED', // the seller's statuses are still only PLACED and CANCELED
        cancel_state: 'FAILED',
      });
      expect(events(nid, 'ORDER_REQUEST_FAILED')).toHaveLength(1);
      expect(
        events(nid, 'ORDER_REFUSED').filter(
          (e) => (e.summary as Record<string, unknown>)['requestType'] === 'CANCEL_ORDER',
        ),
      ).toHaveLength(0);
      const [first] = cancelMessages(nid);
      expect(first?.response_json).not.toBeNull(); // a definitive answer closes the record (D-051)

      // `order status` never resends a definitively failed request.
      delete double.httpStatus;
      double.respond = placedResponder({ orderId, result: 'FOUND' });
      const before = cancelPosts();
      expect((await order('status', nid)).code).toBe(0);
      expect(cancelPosts()).toBe(before);
      expect(cancelMessages(nid)).toHaveLength(1);

      // An explicit retry is a new request with a new messageId.
      double.respond = placedResponder({ orderId, result: 'CANCELED', status: 'CANCELED' });
      expect((await order('cancel', nid)).code).toBe(0);
      const ids = cancelMessages(nid).map((m) => m.message_id);
      expect(new Set(ids).size).toBe(2);
      expect(getBuyerOrder(store.db, nid)).toMatchObject({
        cancel_state: 'CONFIRMED',
        observed_status: 'CANCELED',
      });
    },
  );

  it('-32001 ORDER_NOT_FOUND is the only refusal: REFUSED with an ORDER_REFUSED event', async () => {
    const { nid } = await placedAtDouble();
    double.respond = errorResponder(-32001, 'ORDER_NOT_FOUND');
    expect((await order('cancel', nid)).code).toBe(1);
    expect(getBuyerOrder(store.db, nid)?.cancel_state).toBe('REFUSED');
    expect(events(nid, 'ORDER_REQUEST_FAILED')).toHaveLength(0);
  });

  it('ALREADY_CANCELED → CONFIRMED', async () => {
    const { nid, orderId } = await placedAtDouble();
    double.respond = placedResponder({ orderId, result: 'ALREADY_CANCELED', status: 'CANCELED' });
    expect((await order('cancel', nid)).code).toBe(0);
    expect(getBuyerOrder(store.db, nid)?.cancel_state).toBe('CONFIRMED');
  });

  it('no valid response (lost or invalid) stays REQUESTED, keeps its messageId and body, and status resends it', async () => {
    const { nid, orderId } = await placedAtDouble();
    double.httpStatus = 500; // not a definitive refusal: no valid answer was received
    const r = await createOrderClient({ config: h.personal.config, store }).cancel(nid);
    expect(r).toMatchObject({ status: 'UNCONFIRMED' });
    expect(getBuyerOrder(store.db, nid)?.cancel_state).toBe('REQUESTED');
    expect(events(nid, 'ORDER_REQUEST_FAILED')).toHaveLength(0);
    const [stored] = cancelMessages(nid);
    expect(stored?.response_json).toBeNull();

    delete double.httpStatus;
    double.respond = placedResponder({ orderId, result: 'CANCELED', status: 'CANCELED' });
    const before = cancelMessages(nid);
    await createOrderClient({ config: h.personal.config, store }).status(nid);
    const after = cancelMessages(nid);
    expect(after).toHaveLength(1);
    expect(after[0]?.message_id).toBe(before[0]?.message_id);
    expect(after[0]?.payload_json).toBe(before[0]?.payload_json);
    expect(getBuyerOrder(store.db, nid)?.cancel_state).toBe('CONFIRMED');
  });

  it('a contradictory result stays REQUESTED with a durable DISPUTED indication', async () => {
    const { nid } = await placedAtDouble();
    double.respond = placedResponder({ result: 'CANCELED' }); // another order ID
    expect((await order('cancel', nid)).code).toBe(1);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'DISPUTED',
      cancel_state: 'REQUESTED',
    });
  });
});
