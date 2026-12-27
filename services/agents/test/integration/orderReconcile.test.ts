// SPDX-License-Identifier: Apache-2.0
// T052 (Feature 003, US5): reconciliation of an unconfirmed order request (US5-AC2; Q15, FR-031,
// FR-015; R-7 / D-051; contracts/cli.md `place` and `status`).
// - A request without a definitive answer stays unconfirmed: never reported as placed or refused.
// - `order status` resends the stored body once, byte-identical with the same messageId (a fresh
//   token in the header), after a fresh Registry ACTIVE check, endpoint selection and D-052 card
//   check; the seller replays or processes it; then GET_ORDER (a new messageId) gives the status.
// - Reconciliation never creates a second order or decrements stock twice.
// The seller "stops" through interruptMarketA2A: its card stays served, but every A2A POST has its
// connection reset before any processing (nothing reaches the Market Agent's handler or store).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOrderCommand } from '../../src/cli/orderCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { createOrderClient } from '../../src/personal/order/client.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { buyerCaller, putProduct, taskOf } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { interruptMarketA2A, sendOrder, stockOf } from '../support/order.js';

let h: Harness;
let store: AgentStore;

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

const order = async (...args: string[]) => {
  const out: string[] = [];
  const code = await runOrderCommand(['--config', h.personal.configPath, ...args], {
    stdout: (t: string) => out.push(t),
    stderr: (t: string) => out.push(t),
    shellEnv: {},
  });
  return { code, text: out.join('\n') };
};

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

const messageIdOf = (body: string): string =>
  (JSON.parse(body) as { params: { message: { messageId: string } } }).params.message.messageId;
const typeOf = (body: string): string =>
  (JSON.parse(body) as { params: { message: { parts: { data: { type: string } }[] } } }).params
    .message.parts[0]?.data.type ?? '';

/** The buyer's stored order messages for an agreement (outbound_message; negotiation ones excluded). */
const outbound = (nid: string) =>
  store.db
    .prepare(
      `SELECT message_id, payload_json, response_json FROM outbound_message WHERE negotiation_id = ?
         AND json_extract(payload_json, '$.params.message.parts[0].data.contract') = 'aen.order'
       ORDER BY created_at, rowid`,
    )
    .all(nid) as { message_id: string; payload_json: string; response_json: string | null }[];
const sellerOrders = (nid: string) =>
  h.market.runtime.store.db
    .prepare('SELECT order_id, status FROM market_order WHERE negotiation_id = ?')
    .all(nid) as { order_id: string; status: string }[];
const marketEvents = (nid: string, type: string) =>
  exportEvents(h.market.runtime.store, { negotiationId: nid }).filter((e) => e.eventType === type);
const buyerEvents = (nid: string, type: string) =>
  exportEvents(store, { negotiationId: nid }).filter((e) => e.eventType === type);
const processedFor = (messageId: string) =>
  (
    h.market.runtime.store.db
      .prepare('SELECT COUNT(*) AS c FROM processed_message WHERE message_id = ?')
      .get(messageId) as { c: number }
  ).c;

describe('seller stopped: place stays unconfirmed; status reconciles after the restart', () => {
  it('at most 2 attempts, exit 1, never placed or refused; a second place is refused locally; status places once', async () => {
    const nid = await agree('rc-stop', 2, 5);
    const down = interruptMarketA2A(h);
    let placeBody: string;
    try {
      const first = await order('place', nid);
      expect(first.code).toBe(1);
      expect(first.text).toMatch(/unconfirmed/);
      expect(first.text).not.toMatch(/PLACED|REFUSED/);

      // At most 2 transport attempts, of the identical body.
      expect(down.dropped).toHaveLength(2);
      expect(down.dropped[1]).toBe(down.dropped[0]);
      placeBody = down.dropped[0] as string;
      expect(typeOf(placeBody)).toBe('PLACE_ORDER');

      expect(getBuyerOrder(store.db, nid)).toMatchObject({
        request_state: 'REQUESTED',
        order_id: null,
        observed_status: null,
      });
      const stored = outbound(nid).filter((m) => m.message_id === messageIdOf(placeBody));
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ payload_json: placeBody, response_json: null });
      expect(buyerEvents(nid, 'ORDER_REQUEST_UNCONFIRMED')).toHaveLength(1);
      expect(sellerOrders(nid)).toHaveLength(0);
      expect(await stockOf(h, 'rc-stop')).toBe(5);

      // A second place is refused locally, without any request.
      const second = await order('place', nid);
      expect(second.code).toBe(1);
      expect(second.text).toMatch(/UNCONFIRMED_REQUEST_PENDING/);
      expect(second.text).toMatch(/order status/);
      expect(down.dropped).toHaveLength(2);
    } finally {
      down.restore();
    }

    // The seller is back: status resends the stored body (same messageId), then GET_ORDER.
    const status = await order('status', nid);
    expect(status.code).toBe(0);
    expect(status.text).toMatch(new RegExp(`reconciled message ${messageIdOf(placeBody)}: PLACED`));
    expect(status.text).toContain('status PLACED');

    const orders = sellerOrders(nid);
    expect(orders).toHaveLength(1);
    expect(await stockOf(h, 'rc-stop')).toBe(3);
    expect(processedFor(messageIdOf(placeBody))).toBe(1);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'CONFIRMED',
      order_id: orders[0]?.order_id,
      observed_status: 'PLACED',
    });
    const closed = outbound(nid).find((m) => m.message_id === messageIdOf(placeBody));
    expect(closed?.response_json).not.toBeNull();
    expect(closed?.payload_json).toBe(placeBody); // never rewritten
    expect(buyerEvents(nid, 'ORDER_CONFIRMED')).toHaveLength(1);

    // Nothing left to reconcile: a later status only reads; still one order, one decrement.
    const resendsBefore = buyerEvents(nid, 'ORDER_REQUESTED').filter(
      (e) => e.summary['resend'] === true,
    ).length;
    expect((await order('status', nid)).code).toBe(0);
    expect(
      buyerEvents(nid, 'ORDER_REQUESTED').filter((e) => e.summary['resend'] === true),
    ).toHaveLength(resendsBefore);
    expect(sellerOrders(nid)).toHaveLength(1);
    expect(marketEvents(nid, 'STOCK_DECREMENTED')).toHaveLength(1);
    expect(await stockOf(h, 'rc-stop')).toBe(3);
  });
});

describe('processed, response lost: the resend replays the stored result', () => {
  it('the seller placed the order; status resends the same messageId, gets the replay and confirms', async () => {
    const nid = await agree('rc-lost', 2, 6);
    const down = interruptMarketA2A(h);
    const client = createOrderClient({ config: h.personal.config, store });
    let placed;
    try {
      placed = await client.place(nid);
    } finally {
      down.restore();
    }
    expect(placed).toMatchObject({ status: 'UNCONFIRMED', reason: 'SELLER_UNREACHABLE' });
    const [stored] = outbound(nid);
    expect(stored?.response_json).toBeNull();

    // The recorded body reaches the seller directly; its answer never reaches the buyer.
    const direct = taskOf(
      await sendOrder(h, await buyerCaller(h), JSON.parse(stored?.payload_json as string)),
    );
    expect(direct.payload['result']).toBe('PLACED');
    const orderId = (direct.payload['order'] as { orderId: string }).orderId;
    expect(await stockOf(h, 'rc-lost')).toBe(4);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({ request_state: 'REQUESTED' });

    const r = await client.status(nid);
    expect(r).toMatchObject({
      status: 'FOUND',
      order: { orderId, status: 'PLACED' },
      disputed: false,
      pending: false,
      reconciled: { messageId: stored?.message_id, result: { status: 'PLACED' } },
    });
    // The seller replayed (no new processing): one order, one decrement.
    const replayed = marketEvents(nid, 'DUPLICATE_MESSAGE_REPLAYED');
    expect(replayed).toHaveLength(1);
    expect(replayed[0]?.messageId).toBe(stored?.message_id);
    expect(sellerOrders(nid)).toEqual([{ order_id: orderId, status: 'PLACED' }]);
    expect(marketEvents(nid, 'STOCK_DECREMENTED')).toHaveLength(1);
    expect(await stockOf(h, 'rc-lost')).toBe(4);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'CONFIRMED',
      order_id: orderId,
      observed_status: 'PLACED',
    });
    // The resend carried the identical stored body.
    expect(outbound(nid)[0]?.payload_json).toBe(stored?.payload_json);
  });
});

describe('lost response after a refusal: the refusal is replayed', () => {
  it('a replayed INSUFFICIENT_STOCK refusal stays a refusal even after stock returns; a new place uses a new messageId', async () => {
    const nid = await agree('rc-ref', 2, 3);
    await putProduct(h, 'rc-ref', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 1 });
    const down = interruptMarketA2A(h);
    const client = createOrderClient({ config: h.personal.config, store });
    try {
      expect((await client.place(nid)).status).toBe('UNCONFIRMED');
    } finally {
      down.restore();
    }
    const [stored] = outbound(nid);
    const direct = taskOf(
      await sendOrder(h, await buyerCaller(h), JSON.parse(stored?.payload_json as string)),
    );
    expect(direct).toMatchObject({
      state: 'TASK_STATE_REJECTED',
      payload: { result: 'REFUSED', reason: 'INSUFFICIENT_STOCK' },
    });

    // Stock comes back before the buyer reconciles: the old message still replays its refusal.
    await putProduct(h, 'rc-ref', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 3 });
    const status = await order('status', nid);
    expect(status.code).toBe(0);
    expect(status.text).toMatch(
      new RegExp(`reconciled message ${stored?.message_id}: REFUSED INSUFFICIENT_STOCK`),
    );
    expect(status.text).toContain('NO_ORDER');
    expect(marketEvents(nid, 'DUPLICATE_MESSAGE_REPLAYED')).toHaveLength(1);
    expect(sellerOrders(nid)).toHaveLength(0);
    expect(await stockOf(h, 'rc-ref')).toBe(3);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'REFUSED',
      last_refusal_reason: 'INSUFFICIENT_STOCK',
      order_id: null,
    });

    // The agreement stays orderable: a new attempt, with a new messageId, is placed.
    const again = await order('place', nid);
    expect(again.code).toBe(0);
    const messages = outbound(nid).filter((m) => typeOf(m.payload_json) === 'PLACE_ORDER');
    expect(messages).toHaveLength(2);
    expect(messages[1]?.message_id).not.toBe(messages[0]?.message_id);
    expect(sellerOrders(nid)).toHaveLength(1);
    expect(await stockOf(h, 'rc-ref')).toBe(1);
  });
});

describe('bounds (D-051)', () => {
  it('at most 1 stored-message resend per status; an unanswered status leaves the request unconfirmed', async () => {
    const nid = await agree('rc-bound', 1, 4);
    const down = interruptMarketA2A(h);
    let placeMessageId: string;
    try {
      expect((await order('place', nid)).code).toBe(1);
      placeMessageId = messageIdOf(down.dropped[0] as string);

      for (let i = 1; i <= 2; i++) {
        const before = down.dropped.length;
        const r = await order('status', nid);
        expect(r.code).toBe(1);
        expect(r.text).toMatch(/unconfirmed/);
        const sent = down.dropped.slice(before);
        const resent = sent.filter((b) => messageIdOf(b) === placeMessageId);
        // One resend of the stored body (at most 2 transport attempts of it), byte-identical.
        expect(resent.length).toBeGreaterThanOrEqual(1);
        expect(resent.length).toBeLessThanOrEqual(2);
        for (const b of resent) expect(b).toBe(down.dropped[0]);
        // Everything else is GET_ORDER (with its own new messageId), never another PLACE_ORDER.
        for (const b of sent.filter((x) => messageIdOf(x) !== placeMessageId))
          expect(typeOf(b)).toBe('GET_ORDER');
        expect(
          buyerEvents(nid, 'ORDER_REQUESTED').filter((e) => e.summary['resend'] === true),
        ).toHaveLength(i);
      }
      expect(getBuyerOrder(store.db, nid)).toMatchObject({ request_state: 'REQUESTED' });
      // An unanswered GET_ORDER does not block anything: only the PLACE_ORDER is pending.
      expect(createOrderClient({ config: h.personal.config, store }).unconfirmed(nid)).toEqual([
        placeMessageId,
      ]);
      expect((await order('place', nid)).text).toMatch(/UNCONFIRMED_REQUEST_PENDING/);
    } finally {
      down.restore();
    }

    // Back up: the PLACE_ORDER (not a stale GET_ORDER) is resent and placed, once.
    const r = await order('status', nid);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(new RegExp(`reconciled message ${placeMessageId}: PLACED`));
    expect(sellerOrders(nid)).toHaveLength(1);
    expect(await stockOf(h, 'rc-bound')).toBe(3);
    expect(processedFor(placeMessageId)).toBe(1);
  });
});
