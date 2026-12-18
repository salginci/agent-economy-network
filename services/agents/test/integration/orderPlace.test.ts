// T029 (Feature 003, US1): a buyer places an order from an AGREED negotiation (Q1, SC-001, SC-002;
// FR-005–FR-008, FR-014, FR-019; D-047, D-048, D-049, D-050). Agreements are created through the
// real Feature 002 flow, so both agents hold genuine records.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOrderCommand } from '../../src/cli/orderCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { createOrderClient } from '../../src/personal/order/client.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import { ORDER_NOTICE, validateOrderPayload } from '../../src/shared/order/contract.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { buyerToken, putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  ORDER_HEADER,
  ORDER_URI,
  agreedNegotiation,
  errorOf,
  orderMessage,
  sendOrder,
  stockOf,
} from '../support/order.js';
import { placedResponder, startSellerDouble, type SellerDouble } from '../support/sellerDouble.js';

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

const io = () => {
  const out: string[] = [];
  return {
    out,
    io: { stdout: (t: string) => out.push(t), stderr: (t: string) => out.push(t), shellEnv: {} },
  };
};
const sellerOrder = (nid: string) =>
  h.market.runtime.store.db
    .prepare('SELECT * FROM market_order WHERE negotiation_id = ?')
    .get(nid) as Record<string, unknown> | undefined;
const sellerNegotiation = (nid: string) =>
  h.market.runtime.store.db
    .prepare('SELECT * FROM negotiation WHERE negotiation_id = ?')
    .get(nid) as Record<string, unknown>;

describe('US1: placing an order end to end (CLI → Personal Agent → Market Agent)', () => {
  it('places exactly one order with the agreed terms; stock S − q; both sides record it within 10 s', async () => {
    const nid = await agree('pl-item', 3, 10);
    const terms = sellerNegotiation(nid);
    const started = Date.now();
    const { out, io: cli } = io();
    expect(await runOrderCommand(['--config', h.personal.configPath, 'place', nid], cli)).toBe(0);
    expect(Date.now() - started).toBeLessThan(10_000);

    // Seller: authoritative record from its own agreement (FR-006).
    const order = sellerOrder(nid);
    expect(order).toMatchObject({
      negotiation_id: nid,
      buyer_agent_id: h.personal.agentId,
      seller_agent_id: h.market.agentId,
      product_id: 'pl-item',
      quantity: 3,
      unit_price_cents: terms['agreed_unit_price_cents'],
      total_cents: terms['agreed_total_cents'],
      agreed_at: terms['updated_at'],
      status: 'PLACED',
    });
    expect(await stockOf(h, 'pl-item')).toBe(7);
    const sellerEvents = exportEvents(h.market.runtime.store, { negotiationId: nid });
    expect(sellerEvents.filter((e) => e.eventType === 'ORDER_PLACED')).toHaveLength(1);
    const dec = sellerEvents.filter((e) => e.eventType === 'STOCK_DECREMENTED');
    expect(dec).toHaveLength(1);
    expect(dec[0]?.summary).toMatchObject({
      productId: 'pl-item',
      quantity: 3,
      before: 10,
      after: 7,
    });
    expect(sellerEvents.some((e) => e.eventType === 'STOCK_CHECKED')).toBe(true);
    for (const e of sellerEvents.filter((x) => x.orderId !== null))
      expect(e.orderId).toBe(order?.['order_id']);

    // Buyer: copy built from the seller's response.
    const copy = getBuyerOrder(store.db, nid);
    expect(copy).toMatchObject({
      request_state: 'CONFIRMED',
      order_id: order?.['order_id'],
      observed_status: 'PLACED',
      reported_quantity: 3,
      reported_unit_price_cents: terms['agreed_unit_price_cents'],
      reported_total_cents: terms['agreed_total_cents'],
    });
    expect(Date.parse(copy?.order_window_ends_at ?? '')).toBe(
      Date.parse(String(terms['updated_at'])) + 86_400_000,
    );
    expect(
      exportEvents(store, { negotiationId: nid }).filter((e) => e.eventType === 'ORDER_CONFIRMED'),
    ).toHaveLength(1);

    // CLI output: the order, its terms, and the not-paid notice.
    const text = out.join('\n');
    expect(text).toContain(`order ${String(order?.['order_id'])}`);
    expect(text).toContain('PLACED');
    expect(text).toMatch(/not paid/i);
  });

  it('the order task: new ID, negotiation contextId, referenceTaskIds and extensions = [order URI]', async () => {
    const nid = await agree('pl-task', 1, 5);
    const neg = sellerNegotiation(nid);
    expect((await createOrderClient({ config: h.personal.config, store }).place(nid)).status).toBe(
      'PLACED',
    );
    const row = h.market.runtime.store.db
      .prepare("SELECT * FROM order_task WHERE negotiation_id = ? AND request_type = 'PLACE_ORDER'")
      .get(nid) as { task_id: string; task_state: string; task_json: string };
    const task = JSON.parse(row.task_json) as {
      id: string;
      contextId: string;
      status: {
        state: string;
        message: {
          extensions: string[];
          referenceTaskIds: string[];
          taskId: string;
          parts: { data: unknown }[];
        };
      };
    };
    expect(task.id).not.toBe(neg['task_id']);
    expect(task.contextId).toBe(neg['context_id']);
    expect(task.status.state).toBe('TASK_STATE_COMPLETED');
    expect(task.status.message.extensions).toEqual([ORDER_URI]);
    expect(task.status.message.referenceTaskIds).toEqual([neg['task_id']]);
    expect(task.status.message.taskId).toBe(task.id);
    const payload = validateOrderPayload(task.status.message.parts[0]?.data);
    expect(payload.ok).toBe(true);
    expect(payload.ok && payload.payload).toMatchObject({ result: 'PLACED', notice: ORDER_NOTICE });
  });

  it('uses the agreed price after the owner changes list and floor prices (US1-AC4)', async () => {
    const nid = await agree('pl-price', 2, 5, 500);
    await putProduct(h, 'pl-price', {
      listPriceCents: 900,
      floorPriceCents: 850,
      stockQuantity: 5,
    });
    expect((await createOrderClient({ config: h.personal.config, store }).place(nid)).status).toBe(
      'PLACED',
    );
    expect(sellerOrder(nid)).toMatchObject({ unit_price_cents: 500, total_cents: 1000 });
  });

  it('a second place for the same agreement is refused locally; no second order, no stock change', async () => {
    const nid = await agree('pl-twice', 1, 4);
    const c = createOrderClient({ config: h.personal.config, store });
    expect((await c.place(nid)).status).toBe('PLACED');
    const tasks = () =>
      (
        h.market.runtime.store.db
          .prepare('SELECT COUNT(*) AS c FROM order_task WHERE negotiation_id = ?')
          .get(nid) as {
          c: number;
        }
      ).c;
    const before = tasks();
    expect(await c.place(nid)).toMatchObject({ status: 'NOT_SENT', reason: 'ALREADY_ORDERED' });
    expect(tasks()).toBe(before); // nothing sent to the seller
    expect(await stockOf(h, 'pl-twice')).toBe(3);
  });
});

describe('US1 over raw A2A (the Market Agent alone)', () => {
  it('PLACED: one order, one decrement, terms from the seller record; no A2A-Extensions response header', async () => {
    await putProduct(h, 'raw-item', {
      listPriceCents: 700,
      floorPriceCents: 600,
      stockQuantity: 6,
    });
    const token = await buyerToken(h);
    const agreed = await agreedNegotiation(h, { productId: 'raw-item', quantity: 2, token });
    const res = await fetch(`http://localhost:${h.market.port}/a2a/jsonrpc`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'a2a-version': '1.0',
        'a2a-extensions': ORDER_HEADER,
      },
      body: JSON.stringify(orderMessage('PLACE_ORDER', agreed)),
    });
    expect(res.headers.get('a2a-extensions')).toBeNull();
    const body = (await res.json()) as {
      result: {
        task: {
          status: { state: string; message: { parts: { data: Record<string, unknown> }[] } };
        };
      };
    };
    const data = body.result.task.status.message.parts[0]?.data ?? {};
    expect(body.result.task.status.state).toBe('TASK_STATE_COMPLETED');
    expect(data).toMatchObject({
      result: 'PLACED',
      inResponseTo: 'PLACE_ORDER',
      order: {
        productId: 'raw-item',
        quantity: 2,
        unitPrice: { currency: 'USD', amountCents: agreed.unitPriceCents },
        totalPrice: { currency: 'USD', amountCents: agreed.totalCents },
        status: 'PLACED',
      },
    });
    expect(await stockOf(h, 'raw-item')).toBe(4);
  });

  it('INSUFFICIENT_STOCK: TASK_STATE_REJECTED; no order, no stock change; the agreement stays orderable', async () => {
    await putProduct(h, 'raw-low', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 5 });
    const token = await buyerToken(h);
    const agreed = await agreedNegotiation(h, { productId: 'raw-low', quantity: 3, token });
    await putProduct(h, 'raw-low', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 2 });
    const r = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed));
    const task = (
      r.json['result'] as {
        task: {
          status: { state: string; message: { parts: { data: Record<string, unknown> }[] } };
        };
      }
    ).task;
    expect(task.status.state).toBe('TASK_STATE_REJECTED');
    expect(task.status.message.parts[0]?.data).toMatchObject({
      result: 'REFUSED',
      reason: 'INSUFFICIENT_STOCK',
    });
    expect(task.status.message.parts[0]?.data).not.toHaveProperty('order');
    expect(sellerOrder(agreed.negotiationId)).toBeUndefined();
    expect(await stockOf(h, 'raw-low')).toBe(2);
    expect(sellerNegotiation(agreed.negotiationId)['state']).toBe('AGREED');
    // The refusal did not consume the allowance: after a restock a new attempt is placed.
    await putProduct(h, 'raw-low', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 5 });
    const again = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed));
    expect(
      (again.json['result'] as { task: { status: { state: string } } }).task.status.state,
    ).toBe('TASK_STATE_COMPLETED');
    expect(await stockOf(h, 'raw-low')).toBe(2);
  });

  it('ALREADY_ORDERED: TASK_STATE_REJECTED with the existing order; no second order or decrement', async () => {
    await putProduct(h, 'raw-dup', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 9 });
    const token = await buyerToken(h);
    const agreed = await agreedNegotiation(h, { productId: 'raw-dup', quantity: 1, token });
    await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed));
    const second = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed));
    const task = (
      second.json['result'] as {
        task: {
          status: { state: string; message: { parts: { data: Record<string, unknown> }[] } };
        };
      }
    ).task;
    expect(task.status.state).toBe('TASK_STATE_REJECTED');
    expect(task.status.message.parts[0]?.data).toMatchObject({
      result: 'ALREADY_ORDERED',
      order: { orderId: sellerOrder(agreed.negotiationId)?.['order_id'] },
    });
    expect(await stockOf(h, 'raw-dup')).toBe(8);
  });

  it('T017 (completed here): after an activation refusal, the same messageId sent correctly is placed normally', async () => {
    await putProduct(h, 'raw-act', { listPriceCents: 700, floorPriceCents: 600, stockQuantity: 3 });
    const token = await buyerToken(h);
    const agreed = await agreedNegotiation(h, { productId: 'raw-act', quantity: 1, token });
    const messageId = randomUUIDv7();
    const refused = await sendOrder(
      h,
      token,
      orderMessage('PLACE_ORDER', agreed, { messageId, extensions: [] }),
    );
    expect(errorOf(refused).reason).toBe('ORDER_EXTENSION_NOT_ACTIVATED');
    const placed = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { messageId }));
    expect(
      (placed.json['result'] as { task: { status: { state: string } } }).task.status.state,
    ).toBe('TASK_STATE_COMPLETED');
    expect(await stockOf(h, 'raw-act')).toBe(2);
  });
});

describe('buyer response validation (seller test double)', () => {
  it.each([
    ['missing', null],
    ['different', ['urn:example:other']],
    ['both URIs', [ORDER_URI, 'urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72']],
  ])(
    'status.message.extensions %s → INVALID_SELLER_RESPONSE; nothing recorded as confirmed',
    async (_l, extensions) => {
      double.respond = placedResponder({ extensions });
      const nid = double.agreement(store);
      const r = await createOrderClient({ config: h.personal.config, store }).place(nid);
      expect(r).toMatchObject({ status: 'UNCONFIRMED', reason: 'INVALID_SELLER_RESPONSE' });
      expect(getBuyerOrder(store.db, nid)).toMatchObject({
        request_state: 'REQUESTED',
        order_id: null,
      });
    },
  );
});
