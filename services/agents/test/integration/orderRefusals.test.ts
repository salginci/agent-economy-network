// SPDX-License-Identifier: Apache-2.0
// T049 (Feature 003, US4): product removal and insufficient stock are refused transparently (Q7, Q8;
// FR-007, FR-009; OD-1, OD-3, OD-8; D-051 refusal idempotency). Agreements are genuine (Feature 002
// flow through the Personal Agent), orders go through the buyer client, and stock is changed through
// the owner interfaces (OD-9: stock changes carry --expected-stock).
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCatalogCommand } from '../../src/cli/catalogCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { createOrderClient } from '../../src/personal/order/client.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { buyerCaller, putProduct, removeProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { agreedNegotiation, orderMessage, sendOrder, stockOf } from '../support/order.js';

let h: Harness;
let store: AgentStore;
let catalogConfig: string;

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
  catalogConfig = h.writeConfig('catalog-us4.env', {
    AEN_ENVIRONMENT_PROFILE: 'test',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_MARKET_AGENT_URL: `http://localhost:${h.market.port}`,
    AEN_OWNER_CREDENTIAL: await h.ownerCredential(h.market.ownerSubject),
  });
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

/** A genuine agreement on both sides at the round-0 list price. */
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
  if (!r.ok || r.outcome !== 'AGREED') throw new Error('not agreed');
  return r.negotiationId;
}

const client = () => createOrderClient({ config: h.personal.config, store });
const sellerOrders = (nid: string) =>
  h.market.runtime.store.db
    .prepare('SELECT * FROM market_order WHERE negotiation_id = ?')
    .all(nid) as Record<string, unknown>[];
const sellerNegotiation = (nid: string) =>
  h.market.runtime.store.db
    .prepare(
      'SELECT state, updated_at, agreed_unit_price_cents, agreed_total_cents FROM negotiation WHERE negotiation_id = ?',
    )
    .get(nid);
const catalog = async (args: string[]) => {
  const out: string[] = [];
  const code = await runCatalogCommand(['--config', catalogConfig, ...args], {
    stdout: (t) => out.push(t),
    stderr: (t) => out.push(t),
    shellEnv: {},
  });
  return { code, text: out.join('\n') };
};
const seller = (nid: string, type: string) =>
  exportEvents(h.market.runtime.store, { negotiationId: nid }).filter((e) => e.eventType === type);
const buyer = (nid: string, type: string) =>
  exportEvents(store, { negotiationId: nid }).filter((e) => e.eventType === type);

/** US4-AC4: both agents recorded the request and the refusal; neither shows an order. */
function bothRecordedRefusal(nid: string, reason: string) {
  expect(seller(nid, 'ORDER_REFUSED').at(-1)?.summary).toMatchObject({
    reason,
    inventoryChanged: false,
  });
  expect(buyer(nid, 'ORDER_REQUESTED').length).toBeGreaterThanOrEqual(1);
  expect(buyer(nid, 'ORDER_REFUSED').at(-1)?.summary).toMatchObject({ reason });
  expect(sellerOrders(nid)).toEqual([]);
  expect(getBuyerOrder(store.db, nid)).toMatchObject({
    request_state: 'REFUSED',
    last_refusal_reason: reason,
    order_id: null,
    observed_status: null,
  });
}

describe('Q7 / OD-8: product removed after the agreement', () => {
  it('removed while stock remains → PRODUCT_REMOVED; no substitute, stock and agreement unchanged', async () => {
    const nid = await agree('rf-removed', 2, 8);
    const agreement = sellerNegotiation(nid);
    await removeProduct(h, 'rf-removed');
    expect(await stockOf(h, 'rf-removed')).toBe(8); // stock remains
    expect(await client().place(nid)).toEqual({ status: 'REFUSED', reason: 'PRODUCT_REMOVED' });
    expect(await stockOf(h, 'rf-removed')).toBe(8);
    expect(sellerNegotiation(nid)).toEqual(agreement);
    expect(seller(nid, 'STOCK_CHECKED').at(-1)?.summary).toMatchObject({
      productId: 'rf-removed',
      available: 8,
      required: 2,
      productActive: false,
    });
    expect(seller(nid, 'STOCK_DECREMENTED')).toEqual([]);
    bothRecordedRefusal(nid, 'PRODUCT_REMOVED');
    // No substitute: no order exists for any product on this agreement.
    expect(
      h.market.runtime.store.db
        .prepare('SELECT COUNT(*) AS c FROM market_order WHERE negotiation_id = ?')
        .get(nid),
    ).toEqual({ c: 0 });
  });

  it('the owner re-adds it (keeping stock, new catalog price) → placeable at the agreed terms (A-7)', async () => {
    const nid = await agree('rf-readd', 2, 6, 500);
    await removeProduct(h, 'rf-readd');
    expect((await client().place(nid)).status).toBe('REFUSED');
    // Re-add without --stock (OD-9 keeps stock) and with a higher list price.
    const readd = await catalog([
      'put',
      'rf-readd',
      '--name',
      'Readded',
      '--unit',
      'each',
      '--list-price',
      '9.00',
      '--floor-price',
      '8.00',
    ]);
    expect(readd.code).toBe(0);
    expect(readd.text).toContain('stock 6');
    const r = await client().place(nid);
    expect(r.status).toBe('PLACED');
    expect(sellerOrders(nid)).toHaveLength(1);
    expect(sellerOrders(nid)[0]).toMatchObject({
      quantity: 2,
      unit_price_cents: 500,
      total_cents: 1000,
    });
    expect(await stockOf(h, 'rf-readd')).toBe(4);
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'CONFIRMED',
      last_refusal_reason: null,
    });
  });
});

describe('Q8 / OD-1, OD-3: insufficient stock', () => {
  it('stock below q → INSUFFICIENT_STOCK, no partial order; a restock with --expected-stock → placed', async () => {
    const nid = await agree('rf-low', 4, 10);
    expect(
      (
        await catalog([
          'put',
          'rf-low',
          '--name',
          'Low',
          '--unit',
          'each',
          '--list-price',
          '5.00',
          '--floor-price',
          '4.00',
          '--stock',
          '3',
          '--expected-stock',
          '10',
        ])
      ).code,
    ).toBe(0);
    expect(await client().place(nid)).toEqual({ status: 'REFUSED', reason: 'INSUFFICIENT_STOCK' });
    expect(await stockOf(h, 'rf-low')).toBe(3); // nothing partially taken
    expect(seller(nid, 'STOCK_CHECKED').at(-1)?.summary).toMatchObject({
      available: 3,
      required: 4,
      productActive: true,
    });
    bothRecordedRefusal(nid, 'INSUFFICIENT_STOCK');
    expect(sellerNegotiation(nid)).toMatchObject({ state: 'AGREED' });

    const restock = await catalog([
      'put',
      'rf-low',
      '--name',
      'Low',
      '--unit',
      'each',
      '--list-price',
      '5.00',
      '--floor-price',
      '4.00',
      '--stock',
      '9',
      '--expected-stock',
      '3',
    ]);
    expect(restock.code).toBe(0);
    expect((await client().place(nid)).status).toBe('PLACED');
    expect(await stockOf(h, 'rf-low')).toBe(5);
    expect(sellerOrders(nid)).toHaveLength(1);
  });

  it('stock set to 0 → INSUFFICIENT_STOCK', async () => {
    const nid = await agree('rf-zero', 1, 5);
    expect(
      (
        await catalog([
          'put',
          'rf-zero',
          '--name',
          'Zero',
          '--unit',
          'each',
          '--list-price',
          '5.00',
          '--floor-price',
          '4.00',
          '--stock',
          '0',
          '--expected-stock',
          '5',
        ])
      ).code,
    ).toBe(0);
    expect(await client().place(nid)).toEqual({ status: 'REFUSED', reason: 'INSUFFICIENT_STOCK' });
    expect(await stockOf(h, 'rf-zero')).toBe(0);
    bothRecordedRefusal(nid, 'INSUFFICIENT_STOCK');
  });
});

describe('D-051: replay and retry of these refusals (raw A2A)', () => {
  it.each([
    ['PRODUCT_REMOVED', 'rf-rp-removed'],
    ['INSUFFICIENT_STOCK', 'rf-rp-low'],
  ] as const)(
    '%s: the same messageId replays the refusal after the cause is fixed; a new messageId is evaluated now',
    async (reason, productId) => {
      const token = await buyerCaller(h);
      await putProduct(h, productId, {
        listPriceCents: 500,
        floorPriceCents: 400,
        stockQuantity: 5,
      });
      const agreed = await agreedNegotiation(h, { productId, quantity: 3, token });
      if (reason === 'PRODUCT_REMOVED') await removeProduct(h, productId);
      else
        await putProduct(h, productId, {
          listPriceCents: 500,
          floorPriceCents: 400,
          stockQuantity: 1,
        });
      const stockBefore = await stockOf(h, productId);

      const messageId = randomUUIDv7();
      const first = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { messageId }));
      const data = (r: { json: Record<string, unknown> }) =>
        (
          r.json['result'] as {
            task: {
              status: { state: string; message: { parts: { data: Record<string, unknown> }[] } };
            };
          }
        ).task;
      expect(data(first).status.state).toBe('TASK_STATE_REJECTED');
      expect(data(first).status.message.parts[0]?.data).toMatchObject({
        result: 'REFUSED',
        reason,
      });
      expect(await stockOf(h, productId)).toBe(stockBefore);

      // Fix the cause: re-add (stock kept) or restock.
      await putProduct(h, productId, {
        listPriceCents: 500,
        floorPriceCents: 400,
        stockQuantity: 5,
      });

      const replay = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed, { messageId }));
      expect(replay.json['result']).toEqual(first.json['result']);
      expect(sellerOrders(agreed.negotiationId)).toEqual([]);
      expect(await stockOf(h, productId)).toBe(5);

      const fresh = await sendOrder(h, token, orderMessage('PLACE_ORDER', agreed));
      expect(data(fresh).status.state).toBe('TASK_STATE_COMPLETED');
      expect(await stockOf(h, productId)).toBe(2);
      expect(sellerOrders(agreed.negotiationId)).toHaveLength(1);
    },
  );
});
