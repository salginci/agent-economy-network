// SPDX-License-Identifier: Apache-2.0
// T011 (Feature 003): Market Agent store v2 constraints and triggers (data-model.md §1.1, §1.2).
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { MARKET_MIGRATIONS } from '../../../src/market/store/schema.js';
import { openStore, type AgentStore } from '../../../src/shared/store/sqlite.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-market-order-schema-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
let s: AgentStore;
const now = '2026-12-12T10:00:00.000Z';

/** A genuine-looking AGREED negotiation row (test-only data), so foreign keys resolve. */
function negotiation(): string {
  const id = randomUUID();
  s.db
    .prepare(
      `INSERT INTO negotiation (negotiation_id, task_id, context_id, buyer_agent_id, product_id, quantity, state,
         task_state, outcome, agreed_unit_price_cents, agreed_total_cents, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'test-item', 2, 'AGREED', 'TASK_STATE_COMPLETED', 'AGREED', 450, 900, ?, ?)`,
    )
    .run(id, randomUUID(), randomUUID(), randomUUID(), now, now);
  return id;
}

const order = (o: Record<string, unknown> = {}) => ({
  order_id: randomUUID(),
  negotiation_id: o['negotiation_id'] ?? negotiation(),
  buyer_agent_id: randomUUID(),
  seller_agent_id: randomUUID(),
  product_id: 'test-item',
  product_name: 'Test item',
  unit: 'each',
  quantity: 2,
  currency: 'USD',
  unit_price_cents: 450,
  total_cents: 900,
  agreed_at: now,
  status: 'PLACED',
  placed_at: now,
  canceled_at: null,
  creation_task_id: randomUUID(),
  cancel_task_id: null,
  ...o,
});

function insert(row: Record<string, unknown>): void {
  const cols = Object.keys(row);
  s.db
    .prepare(
      `INSERT INTO market_order (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    )
    .run(...(Object.values(row) as (string | number | null)[]));
}

beforeEach(() => {
  s?.close();
  s = openStore({
    path: path.join(dir, `s${++n}.sqlite`),
    role: 'MARKET_AGENT',
    agentId: randomUUID(),
    migrations: MARKET_MIGRATIONS,
  });
});

describe('market_order constraints (data-model.md §1.1)', () => {
  it('accepts a valid PLACED order', () => {
    expect(() => insert(order())).not.toThrow();
  });

  it('market_order.negotiation_id is UNIQUE: one order per agreement ever (OD-3)', () => {
    const negotiation_id = negotiation();
    insert(order({ negotiation_id }));
    expect(() => insert(order({ negotiation_id }))).toThrow(/UNIQUE/);
  });

  it('market_order.negotiation_id must reference a negotiation', () => {
    expect(() => insert(order({ negotiation_id: randomUUID() }))).toThrow(/FOREIGN KEY/);
  });

  it.each([
    ['status outside PLACED/CANCELED', { status: 'PAID' }],
    ['total_cents not unit × quantity', { total_cents: 901 }],
    ['currency other than USD', { currency: 'EUR' }],
    ['quantity 0', { quantity: 0 }],
    ['quantity above 10000', { quantity: 10001, total_cents: 450 * 10001 }],
    ['empty product_name', { product_name: '' }],
    ['product_name over 200', { product_name: 'x'.repeat(201) }],
    ['empty unit', { unit: '' }],
    ['unit over 32', { unit: 'x'.repeat(33) }],
    ['non-positive unit price', { unit_price_cents: 0, total_cents: 0 }],
    ['PLACED with canceled_at', { canceled_at: now }],
    ['CANCELED without canceled_at', { status: 'CANCELED', cancel_task_id: randomUUID() }],
    ['CANCELED without cancel_task_id', { status: 'CANCELED', canceled_at: now }],
  ])('refuses %s', (_l, o) => {
    expect(() => insert(order(o))).toThrow();
  });

  it('market_order.creation_task_id is unique', () => {
    const t = randomUUID();
    insert(order({ creation_task_id: t }));
    expect(() => insert(order({ creation_task_id: t }))).toThrow(/UNIQUE/);
  });
});

describe('market_order transition trigger (OD-2)', () => {
  const cancel = (id: string, task = randomUUID()) =>
    s.db
      .prepare(
        "UPDATE market_order SET status = 'CANCELED', canceled_at = ?, cancel_task_id = ? WHERE order_id = ?",
      )
      .run(now, task, id);

  it('allows PLACED → CANCELED once, and nothing else', () => {
    const row = order();
    insert(row);
    expect(cancel(row.order_id).changes).toBe(1);
    expect(() => cancel(row.order_id)).toThrow(/order/i);
    expect(() =>
      s.db
        .prepare(
          "UPDATE market_order SET status = 'PLACED', canceled_at = NULL, cancel_task_id = NULL WHERE order_id = ?",
        )
        .run(row.order_id),
    ).toThrow();
  });

  it.each([
    ['quantity', 3],
    ['unit_price_cents', 1],
    ['product_id', 'other'],
    ['negotiation_id', randomUUID()],
    ['buyer_agent_id', randomUUID()],
    ['agreed_at', '2026-01-01T00:00:00.000Z'],
    ['placed_at', '2026-01-01T00:00:00.000Z'],
    ['creation_task_id', randomUUID()],
  ])('refuses any change to %s', (col, v) => {
    const row = order();
    insert(row);
    expect(() =>
      s.db.prepare(`UPDATE market_order SET ${col} = ? WHERE order_id = ?`).run(v, row.order_id),
    ).toThrow();
  });

  it('forbids DELETE', () => {
    const row = order();
    insert(row);
    expect(() => s.db.prepare('DELETE FROM market_order').run()).toThrow(/never deleted/);
  });
});

describe('order_task (data-model.md §1.2)', () => {
  const task = (o: Record<string, unknown> = {}) => ({
    task_id: randomUUID(),
    context_id: randomUUID(),
    buyer_agent_id: randomUUID(),
    negotiation_id: negotiation(),
    order_id: null,
    request_type: 'PLACE_ORDER',
    task_state: 'TASK_STATE_COMPLETED',
    task_json: '{"id":"x"}',
    created_at: now,
    ...o,
  });
  const put = (row: Record<string, unknown>) => {
    const cols = Object.keys(row);
    s.db
      .prepare(
        `INSERT INTO order_task (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
      )
      .run(...(Object.values(row) as (string | number | null)[]));
  };

  it('accepts valid tasks and refuses invalid enums or JSON', () => {
    expect(() => put(task())).not.toThrow();
    expect(() => put(task({ request_type: 'PAY_ORDER' }))).toThrow();
    expect(() => put(task({ task_state: 'TASK_STATE_WORKING' }))).toThrow();
    expect(() => put(task({ task_json: 'not json' }))).toThrow();
  });

  it('is immutable', () => {
    const row = task();
    put(row);
    expect(() => s.db.prepare("UPDATE order_task SET task_json = '{}'").run()).toThrow(/immutable/);
    expect(() => s.db.prepare('DELETE FROM order_task').run()).toThrow(/immutable/);
  });
});
