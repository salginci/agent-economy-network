// SPDX-License-Identifier: Apache-2.0
// T019 (Feature 003): Market Agent order repository (D-049, D-050; research R-5, R-11;
// data-model.md §1). Runs on a real store; every write goes through the store's transaction helper.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { removeProduct, upsertProduct } from '../../src/market/catalog/repository.js';
import { byId } from '../../src/market/negotiation/repository.js';
import {
  agreedAtOf,
  agreedOrderTerms,
  decrementStock,
  getOrderForCaller,
  getOrderForNegotiation,
  getOrderTaskForCaller,
  insertOrder,
  insertOrderTask,
  markCanceled,
  restoreStock,
  type OrderRow,
} from '../../src/market/order/repository.js';
import { MARKET_MIGRATIONS } from '../../src/market/store/schema.js';
import { openStore, type AgentStore } from '../../src/shared/store/sqlite.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-order-repo-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
let s: AgentStore;
const buyer = randomUUID();
const t0 = '2026-12-12T10:00:00.000Z';

const product = (productId: string, stockQuantity: number) =>
  upsertProduct(s, productId, {
    name: `Test item ${productId}`,
    unit: 'each',
    currency: 'USD',
    listPriceCents: 500,
    floorPriceCents: 400,
    stockQuantity,
  });

function must<T>(v: T | undefined): T {
  if (v === undefined) throw new Error('missing');
  return v;
}

const stock = (productId: string) =>
  (
    s.db
      .prepare('SELECT stock_quantity FROM catalog_product WHERE product_id = ?')
      .get(productId) as {
      stock_quantity: number;
    }
  ).stock_quantity;

/** A negotiation row in the given state (test-only data) with its agreed offer when AGREED. */
function negotiation(
  state: 'AGREED' | 'OFFERED' | 'REJECTED',
  productId = 'p1',
  quantity = 2,
): string {
  const id = randomUUID();
  const offerId = randomUUID();
  s.transaction((db) => {
    db.prepare(
      `INSERT INTO negotiation (negotiation_id, task_id, context_id, buyer_agent_id, product_id, quantity, state,
         task_state, current_offer_id, outcome, agreed_unit_price_cents, agreed_total_cents, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'OFFERED', 'TASK_STATE_INPUT_REQUIRED', NULL, NULL, NULL, NULL, ?, ?)`,
    ).run(id, randomUUID(), randomUUID(), buyer, productId, quantity, t0, t0);
    db.prepare(
      `INSERT INTO offer (negotiation_id, offer_id, kind, round, product_id, product_name, unit, quantity,
         unit_price_cents, total_cents, issued_at, expires_at)
       VALUES (?, ?, 'OFFER', 0, ?, 'Agreed name', 'agreed-unit', ?, 450, ?, ?, ?)`,
    ).run(id, offerId, productId, quantity, 450 * quantity, t0, t0);
    if (state === 'AGREED') {
      db.prepare(
        `UPDATE negotiation SET state = 'AGREED', outcome = 'AGREED', task_state = 'TASK_STATE_COMPLETED',
           current_offer_id = ?, agreed_unit_price_cents = 450, agreed_total_cents = ?, updated_at = ?
         WHERE negotiation_id = ?`,
      ).run(offerId, 450 * quantity, '2026-12-12T10:05:00.000Z', id);
    } else if (state === 'REJECTED') {
      db.prepare(
        `UPDATE negotiation SET state = 'REJECTED', outcome = 'REJECTED', task_state = 'TASK_STATE_COMPLETED',
           outcome_reason = 'BUYER_DECLINED', updated_at = ? WHERE negotiation_id = ?`,
      ).run(t0, id);
    }
  });
  return id;
}

function orderRow(negotiationId: string, quantity = 2): OrderRow {
  return {
    order_id: randomUUID(),
    negotiation_id: negotiationId,
    buyer_agent_id: buyer,
    seller_agent_id: s.agentId,
    product_id: 'p1',
    product_name: 'Agreed name',
    unit: 'agreed-unit',
    quantity,
    currency: 'USD',
    unit_price_cents: 450,
    total_cents: 450 * quantity,
    agreed_at: '2026-12-12T10:05:00.000Z',
    status: 'PLACED',
    placed_at: t0,
    canceled_at: null,
    creation_task_id: randomUUID(),
    cancel_task_id: null,
  };
}

beforeEach(() => {
  s?.close();
  s = openStore({
    path: path.join(dir, `r${++n}.sqlite`),
    role: 'MARKET_AGENT',
    agentId: randomUUID(),
    migrations: MARKET_MIGRATIONS,
  });
});

describe('decrementStock (OD-1, D-050)', () => {
  it('decrements exactly once when the product is active and stock suffices', () => {
    product('p1', 5);
    const r = s.transaction(() => decrementStock(s, 'p1', 2));
    expect(r).toEqual({ changed: true, before: 5, after: 3 });
    expect(stock('p1')).toBe(3);
  });

  it('changes nothing when stock is insufficient', () => {
    product('p1', 1);
    expect(s.transaction(() => decrementStock(s, 'p1', 2))).toEqual({
      changed: false,
      before: 1,
      after: 1,
    });
    expect(stock('p1')).toBe(1);
  });

  it('changes nothing for a removed product, even with stock left (OD-8)', () => {
    product('p1', 5);
    removeProduct(s, 'p1');
    expect(s.transaction(() => decrementStock(s, 'p1', 2)).changed).toBe(false);
    expect(stock('p1')).toBe(5);
  });

  it('decrements to exactly zero and never below', () => {
    product('p1', 2);
    expect(s.transaction(() => decrementStock(s, 'p1', 2)).after).toBe(0);
    expect(s.transaction(() => decrementStock(s, 'p1', 1)).changed).toBe(false);
    expect(stock('p1')).toBe(0);
  });
});

describe('restoreStock (OD-2, Q-R1)', () => {
  it('adds the quantity to an active product', () => {
    product('p1', 3);
    expect(s.transaction(() => restoreStock(s, 'p1', 2))).toEqual({
      before: 3,
      after: 5,
      productRemoved: false,
    });
  });

  it('restores to a removed product and leaves it removed', () => {
    product('p1', 3);
    const removedAt = removeProduct(s, 'p1')?.removedAt;
    expect(s.transaction(() => restoreStock(s, 'p1', 2))).toEqual({
      before: 3,
      after: 5,
      productRemoved: true,
    });
    const row = s.db
      .prepare('SELECT removed_at FROM catalog_product WHERE product_id = ?')
      .get('p1') as {
      removed_at: string | null;
    };
    expect(row.removed_at).toBe(removedAt);
  });
});

describe('orders', () => {
  it('insertOrder / getOrderForNegotiation / getOrderForCaller (caller-scoped)', () => {
    const nid = negotiation('AGREED');
    const row = orderRow(nid);
    s.transaction(() => insertOrder(s.db, row));
    expect(getOrderForNegotiation(s.db, nid)).toEqual(row);
    expect(getOrderForCaller(s.db, row.order_id, buyer)).toEqual(row);
    expect(getOrderForCaller(s.db, row.order_id, randomUUID())).toBeUndefined();
    expect(getOrderForNegotiation(s.db, randomUUID())).toBeUndefined();
  });

  it('markCanceled changes 1 row only from PLACED and only for the owning buyer', () => {
    const nid = negotiation('AGREED');
    const row = orderRow(nid);
    s.transaction(() => insertOrder(s.db, row));
    expect(
      s.transaction(() => markCanceled(s.db, row.order_id, randomUUID(), t0, randomUUID())),
    ).toBe(0);
    expect(s.transaction(() => markCanceled(s.db, row.order_id, buyer, t0, randomUUID()))).toBe(1);
    expect(s.transaction(() => markCanceled(s.db, row.order_id, buyer, t0, randomUUID()))).toBe(0);
    expect(getOrderForNegotiation(s.db, nid)?.status).toBe('CANCELED');
  });
});

describe('order tasks', () => {
  it('are stored and read back only by their caller', () => {
    const nid = negotiation('AGREED');
    const taskId = randomUUID();
    s.transaction(() =>
      insertOrderTask(s.db, {
        task_id: taskId,
        context_id: randomUUID(),
        buyer_agent_id: buyer,
        negotiation_id: nid,
        order_id: null,
        request_type: 'GET_ORDER',
        task_state: 'TASK_STATE_COMPLETED',
        task_json: JSON.stringify({ id: taskId }),
        created_at: t0,
      }),
    );
    expect(getOrderTaskForCaller(s.db, taskId, buyer)?.task_json).toBe(
      JSON.stringify({ id: taskId }),
    );
    expect(getOrderTaskForCaller(s.db, taskId, randomUUID())).toBeUndefined();
  });
});

describe('agreement source (D-049, R-11)', () => {
  it('agreedAtOf is updated_at of an AGREED negotiation and undefined otherwise', () => {
    const agreed = must(byId(s.db, negotiation('AGREED')));
    expect(agreedAtOf(agreed)).toBe('2026-12-12T10:05:00.000Z');
    expect(agreedAtOf(must(byId(s.db, negotiation('OFFERED'))))).toBeUndefined();
    expect(agreedAtOf(must(byId(s.db, negotiation('REJECTED'))))).toBeUndefined();
  });

  it('agreedOrderTerms come from the negotiation and its agreed offer, never the catalog', () => {
    product('p1', 10); // catalog name 'Test item p1', list price 500
    const agreed = must(byId(s.db, negotiation('AGREED', 'p1', 3)));
    expect(agreedOrderTerms(s.db, agreed)).toEqual({
      productId: 'p1',
      productName: 'Agreed name',
      unit: 'agreed-unit',
      quantity: 3,
      unitPriceCents: 450,
      totalCents: 1350,
    });
  });
});
