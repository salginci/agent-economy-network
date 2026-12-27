// SPDX-License-Identifier: Apache-2.0
// T013 (Feature 003): Personal Agent store v2, buyer_order constraints (data-model.md §2.1).
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PERSONAL_MIGRATIONS } from '../../../src/personal/store/schema.js';
import { openStore, type AgentStore } from '../../../src/shared/store/sqlite.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-buyer-order-schema-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
let s: AgentStore;
const now = '2026-12-12T10:00:00.000Z';

function negotiation(): string {
  const id = randomUUID();
  s.db
    .prepare(
      `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label, task_id,
         context_id, product_id, quantity, state, task_state, outcome, agreed_unit_price_cents, agreed_total_cents,
         outcome_observed_by, created_at, updated_at)
       VALUES (?, ?, 'http://localhost:1/a2a/jsonrpc', 'SIMULATED', ?, ?, 'test-item', 2, 'AGREED',
         'TASK_STATE_COMPLETED', 'AGREED', 450, 900, 'BOTH', ?, ?)`,
    )
    .run(id, randomUUID(), randomUUID(), randomUUID(), now, now);
  return id;
}

function insert(o: Record<string, unknown> = {}): string {
  const row: Record<string, unknown> = {
    negotiation_id: negotiation(),
    request_state: 'REQUESTED',
    created_at: now,
    updated_at: now,
    ...o,
  };
  const cols = Object.keys(row);
  s.db
    .prepare(
      `INSERT INTO buyer_order (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    )
    .run(...(Object.values(row) as (string | number | null)[]));
  return row['negotiation_id'] as string;
}

beforeEach(() => {
  s?.close();
  s = openStore({
    path: path.join(dir, `s${++n}.sqlite`),
    role: 'PERSONAL_AGENT',
    agentId: randomUUID(),
    migrations: PERSONAL_MIGRATIONS,
  });
});

describe('buyer_order (data-model.md §2.1)', () => {
  it('buyer_order.negotiation_id is the key and references negotiation; cancel_state defaults to NONE', () => {
    const id = insert();
    expect(
      (
        s.db.prepare('SELECT cancel_state FROM buyer_order WHERE negotiation_id = ?').get(id) as {
          cancel_state: string;
        }
      ).cancel_state,
    ).toBe('NONE');
    expect(() => insert({ negotiation_id: id })).toThrow(/UNIQUE|PRIMARY/);
    expect(() => insert({ negotiation_id: randomUUID() })).toThrow(/FOREIGN KEY/);
  });

  it.each([
    ['request_state', 'PAID'],
    ['observed_status', 'SHIPPED'],
    ['cancel_state', 'MAYBE'],
    ['mismatch_json', 'not json'],
  ])('refuses an invalid buyer_order.%s', (col, v) => {
    expect(() => insert({ [col]: v })).toThrow();
  });

  it('accepts every allowed state value', () => {
    for (const request_state of ['REQUESTED', 'CONFIRMED', 'REFUSED', 'FAILED', 'DISPUTED'])
      insert({ request_state });
    for (const observed_status of ['PLACED', 'CANCELED', null]) insert({ observed_status });
    for (const cancel_state of ['NONE', 'REQUESTED', 'CONFIRMED', 'REFUSED', 'FAILED'])
      insert({ cancel_state });
  });

  it('buyer_order.order_id is unique', () => {
    const oid = randomUUID();
    insert({ order_id: oid });
    expect(() => insert({ order_id: oid })).toThrow(/UNIQUE/);
  });

  it('forbids changing negotiation_id, clearing a set order_id, and deletion', () => {
    const id = insert({ order_id: randomUUID() });
    const other = negotiation();
    expect(() =>
      s.db
        .prepare('UPDATE buyer_order SET negotiation_id = ? WHERE negotiation_id = ?')
        .run(other, id),
    ).toThrow();
    expect(() =>
      s.db.prepare('UPDATE buyer_order SET order_id = NULL WHERE negotiation_id = ?').run(id),
    ).toThrow();
    expect(() =>
      s.db
        .prepare('UPDATE buyer_order SET order_id = ? WHERE negotiation_id = ?')
        .run(randomUUID(), id),
    ).toThrow();
    expect(() => s.db.prepare('DELETE FROM buyer_order').run()).toThrow();
    // Ordinary state updates are allowed.
    expect(
      s.db
        .prepare(
          "UPDATE buyer_order SET request_state = 'CONFIRMED', observed_status = 'PLACED' WHERE negotiation_id = ?",
        )
        .run(id).changes,
    ).toBe(1);
  });

  it('an order_id may be set once on a row that had none', () => {
    const id = insert();
    expect(
      s.db
        .prepare('UPDATE buyer_order SET order_id = ? WHERE negotiation_id = ?')
        .run(randomUUID(), id).changes,
    ).toBe(1);
  });
});
