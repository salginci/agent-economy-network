// SPDX-License-Identifier: Apache-2.0
// T013: per-agent SQLite storage (D-037, D-043; FR-015, FR-017, FR-021, FR-024, FR-027a).
// Real files in a temporary directory; a second process is a real child process (tsx), so WAL and
// BEGIN IMMEDIATE serialization are exercised across processes, as between a server and a CLI.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MARKET_MIGRATIONS } from '../../../src/market/store/schema.js';
import { PERSONAL_MIGRATIONS } from '../../../src/personal/store/schema.js';
import {
  REQUIRED_NODE_VERSION,
  StoreError,
  assertRuntime,
  openStore,
  type AgentStore,
  type Migration,
} from '../../../src/shared/store/sqlite.js';
import type { AgentRole } from '../../../src/shared/eventTypes.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-store-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const tsxLoader = createRequire(import.meta.url).resolve('tsx');
const childScript = path.resolve(import.meta.dirname, '../../support/storeChild.ts');
const now = '2026-12-10T12:00:00.000Z';

let n = 0;
const freshPath = () => path.join(dir, `store-${++n}.sqlite`);

function market(
  p: string,
  agentId: string,
  migrations: readonly Migration[] = MARKET_MIGRATIONS,
): AgentStore {
  return openStore({ path: p, role: 'MARKET_AGENT', agentId, migrations });
}

function child(args: string[]): {
  proc: ReturnType<typeof spawn>;
  done: Promise<number>;
  stdout: () => string;
} {
  const proc = spawn(process.execPath, ['--import', tsxLoader, childScript, ...args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  proc.stdout?.on('data', (c: Buffer) => (out += c.toString()));
  proc.stderr?.on('data', (c: Buffer) => (err += c.toString()));
  const done = new Promise<number>((resolve) =>
    proc.on('exit', (code) => {
      if (code !== 0) process.stderr.write(err);
      resolve(code ?? -1);
    }),
  );
  return { proc, done, stdout: () => out };
}

function insertEvent(s: AgentStore, role: AgentRole): void {
  s.db
    .prepare(
      `INSERT INTO agent_event (event_id, occurred_at, agent_role, agent_id, event_type, truth_label, summary_json)
       VALUES (?, ?, ?, ?, 'DECISION', 'LIVE', '{}')`,
    )
    .run(randomUUID(), now, role, s.agentId);
}

function insertProduct(s: AgentStore, id = 'p-1', stock = 0): void {
  s.db
    .prepare(
      `INSERT INTO catalog_product (product_id, name, unit, currency, list_price_cents, floor_price_cents,
         stock_quantity, created_at, updated_at) VALUES (?, 'Test item', 'each', 'USD', 500, 400, ?, ?, ?)`,
    )
    .run(id, stock, now, now);
}

describe('runtime pin (D-037)', () => {
  it(`requires Node ${REQUIRED_NODE_VERSION}`, () => {
    expect(process.versions.node).toBe(REQUIRED_NODE_VERSION);
    expect(() => assertRuntime()).not.toThrow();
    expect(() => assertRuntime('26.14.0')).toThrow(StoreError);
    expect(() => assertRuntime('24.11.0')).toThrow(/release-candidate/);
  });
});

describe('opening a store', () => {
  it('uses WAL mode and foreign keys', () => {
    const s = market(freshPath(), randomUUID());
    expect(
      (s.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode,
    ).toBe('wal');
    expect(
      (s.db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys,
    ).toBe(1);
    s.close();
  });

  it('applies versioned migrations exactly once and only new ones later', () => {
    const p = freshPath();
    const id = randomUUID();
    market(p, id).close();
    const again = market(p, id);
    const versions = again.db
      .prepare('SELECT version FROM schema_migration ORDER BY version')
      .all();
    // Feature 003 adds migration v2; the test counts the shipped migrations instead of assuming one.
    const shipped = MARKET_MIGRATIONS.map((m) => ({ version: m.version }));
    expect(versions).toEqual(shipped);
    again.close();
    const next = MARKET_MIGRATIONS.length + 1;
    const extra: Migration = {
      version: next,
      description: 'test-only next migration',
      sql: 'CREATE TABLE extra (x INTEGER) STRICT;',
    };
    const upgraded = market(p, id, [...MARKET_MIGRATIONS, extra]);
    expect(
      upgraded.db.prepare('SELECT version FROM schema_migration ORDER BY version').all(),
    ).toEqual([...shipped, { version: next }]);
    expect(
      (
        upgraded.db.prepare('SELECT schema_version FROM store_identity').get() as {
          schema_version: number;
        }
      ).schema_version,
    ).toBe(next);
    upgraded.close();
    expect(() => market(p, id)).toThrow(/newer schema/);
  });

  it('refuses gaps in migration numbering', () => {
    const bad: Migration = {
      version: MARKET_MIGRATIONS.length + 2,
      description: 'gap',
      sql: 'SELECT 1;',
    };
    expect(() => market(freshPath(), randomUUID(), [...MARKET_MIGRATIONS, bad])).toThrow(
      /without gaps/,
    );
  });

  it('refuses a relative path', () => {
    expect(() =>
      openStore({
        path: 'relative.sqlite',
        role: 'MARKET_AGENT',
        agentId: randomUUID(),
        migrations: MARKET_MIGRATIONS,
      }),
    ).toThrow(/absolute/);
  });
});

describe('store identity (D-043)', () => {
  it('is written once at creation and is immutable', () => {
    const p = freshPath();
    const id = randomUUID();
    const s = market(p, id);
    expect(s.db.prepare('SELECT agent_role, agent_id FROM store_identity').get()).toEqual({
      agent_role: 'MARKET_AGENT',
      agent_id: id,
    });
    expect(() => s.db.prepare("UPDATE store_identity SET agent_id = 'other'").run()).toThrow(
      /immutable/,
    );
    expect(() => s.db.prepare('DELETE FROM store_identity').run()).toThrow(/immutable/);
    s.close();
  });

  it('refuses to open as another agent ID or another role', () => {
    const p = freshPath();
    const id = randomUUID();
    market(p, id).close();
    const other = randomUUID();
    const e1 = (() => {
      try {
        market(p, other);
      } catch (e) {
        return e as Error;
      }
      return null;
    })();
    expect(e1).toBeInstanceOf(StoreError);
    expect(e1?.message).not.toContain(id);
    expect(e1?.message).not.toContain(other);
    expect(() =>
      openStore({ path: p, role: 'PERSONAL_AGENT', agentId: id, migrations: PERSONAL_MIGRATIONS }),
    ).toThrow(StoreError);
    // The original owner still opens it.
    market(p, id).close();
  });

  it('refuses another agent from a separate process', async () => {
    const p = freshPath();
    market(p, randomUUID()).close();
    const c = child(['open', p, 'MARKET_AGENT', randomUUID()]);
    expect(await c.done).not.toBe(0);
  });
});

describe('persistence and concurrency', () => {
  it('persists data across a process restart (a child writes, the parent reopens)', async () => {
    const p = freshPath();
    const id = randomUUID();
    market(p, id).close();
    const c = child(['write-event', p, 'MARKET_AGENT', id]);
    expect(await c.done).toBe(0);
    const s = market(p, id);
    expect((s.db.prepare('SELECT COUNT(*) AS c FROM agent_event').get() as { c: number }).c).toBe(
      1,
    );
    s.close();
  });

  it('keeps idempotent replay data across a restart', async () => {
    const p = freshPath();
    const id = randomUUID();
    market(p, id).close();
    expect(await child(['write-event', p, 'MARKET_AGENT', id]).done).toBe(0);
    const s = market(p, id);
    expect(
      s.db
        .prepare(
          "SELECT response_json FROM processed_message WHERE caller_agent_id = 'caller-1' AND message_id = 'msg-from-child'",
        )
        .get(),
    ).toEqual({ response_json: '{"result":"stored"}' });
    s.close();
  });

  it('serializes a server process and a CLI process with BEGIN IMMEDIATE (no lost update)', async () => {
    const p = freshPath();
    const id = randomUUID();
    const s = market(p, id);
    insertProduct(s, 'counter', 0);
    const perProcess = 300;
    const c = child(['increment', p, 'MARKET_AGENT', id, String(perProcess)]);
    await new Promise<void>((resolve) => {
      const check = setInterval(() => {
        if (c.stdout().includes('ready')) {
          clearInterval(check);
          resolve();
        }
      }, 10);
    });
    c.proc.stdin?.write('go\n');
    for (let i = 0; i < perProcess; i++) {
      s.transaction((db) => {
        const row = db
          .prepare("SELECT stock_quantity FROM catalog_product WHERE product_id = 'counter'")
          .get() as {
          stock_quantity: number;
        };
        db.prepare(
          "UPDATE catalog_product SET stock_quantity = ? WHERE product_id = 'counter'",
        ).run(row.stock_quantity + 1);
      });
      if (i % 25 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    expect(await c.done).toBe(0);
    const final = s.db
      .prepare("SELECT stock_quantity FROM catalog_product WHERE product_id = 'counter'")
      .get() as {
      stock_quantity: number;
    };
    expect(final.stock_quantity).toBe(2 * perProcess);
    s.close();
  }, 60_000);

  it('rolls a transaction back atomically', () => {
    const s = market(freshPath(), randomUUID());
    expect(() =>
      s.transaction(() => {
        insertProduct(s, 'p-rollback');
        insertEvent(s, 'MARKET_AGENT');
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(
      (s.db.prepare('SELECT COUNT(*) AS c FROM catalog_product').get() as { c: number }).c,
    ).toBe(0);
    expect((s.db.prepare('SELECT COUNT(*) AS c FROM agent_event').get() as { c: number }).c).toBe(
      0,
    );
    expect(s.db.isTransaction).toBe(false);
    s.close();
  });

  it('refuses nested and asynchronous transactions', () => {
    const s = market(freshPath(), randomUUID());
    expect(() => s.transaction(() => s.transaction(() => 1))).toThrow(/Nested/);
    expect(() => s.transaction(() => Promise.resolve(1))).toThrow(/synchronous/);
    expect(s.db.isTransaction).toBe(false);
    s.close();
  });
});

describe('Market Agent schema (T015)', () => {
  it('ships no seed rows', () => {
    const s = market(freshPath(), randomUUID());
    for (const table of [
      'catalog_product',
      'negotiation',
      'offer',
      'processed_message',
      'agent_event',
    ]) {
      expect(
        (s.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c,
        table,
      ).toBe(0);
    }
    s.close();
  });

  it('enforces catalog_product constraints', () => {
    const s = market(freshPath(), randomUUID());
    const ins = (id: string, list: number, floor: number, stock: number, currency = 'USD') =>
      s.db
        .prepare(
          `INSERT INTO catalog_product (product_id, name, unit, currency, list_price_cents, floor_price_cents,
             stock_quantity, created_at, updated_at) VALUES (?, 'n', 'kg', ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, currency, list, floor, stock, now, now);
    expect(() => ins('ok-1', 500, 500, 0)).not.toThrow();
    expect(() => ins('floor-above', 500, 501, 0)).toThrow(/CHECK/);
    expect(() => ins('zero-list', 0, 0, 0)).toThrow(/CHECK/);
    expect(() => ins('neg-stock', 500, 400, -1)).toThrow(/CHECK/);
    expect(() => ins('bad id!', 500, 400, 0)).toThrow(/CHECK/);
    expect(() => ins('x'.repeat(65), 500, 400, 0)).toThrow(/CHECK/);
    expect(() => ins('eur', 500, 400, 0, 'EUR')).toThrow(/CHECK/);
    expect(() => ins('too-big', 100_000_001, 400, 0)).toThrow(/CHECK/);
    expect(() =>
      s.db.prepare("DELETE FROM catalog_product WHERE product_id = 'ok-1'").run(),
    ).toThrow(/soft-deleted/);
    s.close();
  });

  it('enforces negotiation constraints, the unique key and final-state immutability', () => {
    const s = market(freshPath(), randomUUID());
    const ins = (nid: string, buyer: string, qty = 1, rounds = 0) =>
      s.db
        .prepare(
          `INSERT INTO negotiation (negotiation_id, task_id, context_id, buyer_agent_id, product_id, quantity, state,
             task_state, buyer_rounds_used, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'p', ?, 'OFFERED', 'TASK_STATE_INPUT_REQUIRED', ?, ?, ?)`,
        )
        .run(nid, randomUUID(), randomUUID(), buyer, qty, rounds, now, now);
    ins('n-1', 'buyer-a');
    expect(() => ins('n-1', 'buyer-a')).toThrow(/UNIQUE|PRIMARY/);
    expect(() => ins('n-q0', 'buyer-a', 0)).toThrow(/CHECK/);
    expect(() => ins('n-q', 'buyer-a', 10_001)).toThrow(/CHECK/);
    expect(() => ins('n-r', 'buyer-a', 1, 4)).toThrow(/CHECK/);
    expect(() =>
      s.db
        .prepare(
          "UPDATE negotiation SET state = 'AGREED', outcome = 'AGREED' WHERE negotiation_id = 'n-1'",
        )
        .run(),
    ).toThrow(/CHECK/); // AGREED needs terms
    s.db
      .prepare(
        `UPDATE negotiation SET state = 'NO_AGREEMENT', outcome = 'NO_AGREEMENT', task_state = 'TASK_STATE_COMPLETED'
         WHERE negotiation_id = 'n-1'`,
      )
      .run();
    expect(() =>
      s.db
        .prepare(
          "UPDATE negotiation SET state = 'OFFERED', outcome = NULL WHERE negotiation_id = 'n-1'",
        )
        .run(),
    ).toThrow(/final/);
    expect(() =>
      s.db.prepare("DELETE FROM negotiation WHERE negotiation_id = 'n-1'").run(),
    ).toThrow(/never deleted/);
    s.close();
  });

  it('keeps offers immutable and consistent', () => {
    const s = market(freshPath(), randomUUID());
    s.db
      .prepare(
        `INSERT INTO negotiation (negotiation_id, task_id, context_id, buyer_agent_id, product_id, quantity, state,
           task_state, created_at, updated_at) VALUES ('n-1', 't', 'c', 'b', 'p', 2, 'OFFERED', 'TASK_STATE_INPUT_REQUIRED', ?, ?)`,
      )
      .run(now, now);
    const ins = (
      id: string,
      kind: string,
      round: number,
      unit: number,
      total: number,
      isFinal = 0,
    ) =>
      s.db
        .prepare(
          `INSERT INTO offer (negotiation_id, offer_id, kind, round, is_final, product_id, product_name, unit, quantity,
             unit_price_cents, total_cents, issued_at, expires_at) VALUES ('n-1', ?, ?, ?, ?, 'p', 'n', 'kg', 2, ?, ?, ?, ?)`,
        )
        .run(id, kind, round, isFinal, unit, total, now, now);
    ins('o-0', 'OFFER', 0, 500, 1000);
    expect(() => ins('o-bad-total', 'OFFER', 0, 500, 999)).toThrow(/CHECK/);
    expect(() => ins('o-round4', 'OFFER', 4, 500, 1000)).toThrow(/CHECK/);
    expect(() => ins('c-round0', 'COUNTER_OFFER', 0, 400, 800)).toThrow(/CHECK/);
    expect(() => ins('o-final-r2', 'OFFER', 2, 500, 1000, 1)).toThrow(/CHECK/);
    expect(() =>
      s.db.prepare("UPDATE offer SET unit_price_cents = 1 WHERE offer_id = 'o-0'").run(),
    ).toThrow(/immutable/);
    expect(() => s.db.prepare("DELETE FROM offer WHERE offer_id = 'o-0'").run()).toThrow(
      /immutable/,
    );
    expect(() =>
      s.db
        .prepare(
          `INSERT INTO offer (negotiation_id, offer_id, kind, round, product_id, product_name, unit, quantity,
             unit_price_cents, total_cents, issued_at, expires_at) VALUES ('no-such', 'o-x', 'OFFER', 0, 'p', 'n', 'kg', 1, 1, 1, ?, ?)`,
        )
        .run(now, now),
    ).toThrow(/FOREIGN KEY/);
    s.close();
  });

  it('keys processed_message by caller and message ID, and keeps it immutable', () => {
    const s = market(freshPath(), randomUUID());
    const ins = (caller: string, msg: string) =>
      s.db
        .prepare(
          `INSERT INTO processed_message (caller_agent_id, message_id, request_digest, response_json, created_at)
           VALUES (?, ?, 'd', '{}', ?)`,
        )
        .run(caller, msg, now);
    ins('a', 'm-1');
    ins('b', 'm-1'); // same message ID from another caller is independent
    expect(() => ins('a', 'm-1')).toThrow(/UNIQUE|PRIMARY/);
    expect(() => s.db.prepare("UPDATE processed_message SET response_json = '{}'").run()).toThrow(
      /immutable/,
    );
    s.close();
  });

  it('keeps agent_event append-only, LIVE-only and role-bound', () => {
    const s = market(freshPath(), randomUUID());
    insertEvent(s, 'MARKET_AGENT');
    expect(() => s.db.prepare("UPDATE agent_event SET summary_json = '{}'").run()).toThrow(
      /append-only/,
    );
    expect(() => s.db.prepare('DELETE FROM agent_event').run()).toThrow(/append-only/);
    const insert = (role: string, type: string, label: string) =>
      s.db
        .prepare(
          `INSERT INTO agent_event (event_id, occurred_at, agent_role, agent_id, event_type, truth_label, summary_json)
           VALUES (?, ?, ?, 'a', ?, ?, '{}')`,
        )
        .run(randomUUID(), now, role, type, label);
    expect(() => insert('MARKET_AGENT', 'DECISION', 'SIMULATED')).toThrow(/CHECK/);
    expect(() => insert('PERSONAL_AGENT', 'DECISION', 'LIVE')).toThrow(/CHECK/);
    expect(() => insert('MARKET_AGENT', 'NOT_A_TYPE', 'LIVE')).toThrow(/CHECK/);
    s.close();
  });
});

describe('Personal Agent schema (T016)', () => {
  const personal = (p: string) =>
    openStore({
      path: p,
      role: 'PERSONAL_AGENT',
      agentId: randomUUID(),
      migrations: PERSONAL_MIGRATIONS,
    });

  it('enforces buyer_limit constraints', () => {
    const s = personal(freshPath());
    const ins = (id: string, target: number, max: number) =>
      s.db
        .prepare(
          `INSERT INTO buyer_limit (product_id, currency, target_price_cents, max_price_cents, updated_at)
           VALUES (?, 'USD', ?, ?, ?)`,
        )
        .run(id, target, max, now);
    expect(() => ins('ok', 400, 400)).not.toThrow();
    expect(() => ins('max-below', 400, 399)).toThrow(/CHECK/);
    expect(() => ins('zero', 0, 10)).toThrow(/CHECK/);
    s.close();
  });

  it('records outcome_observed_by only for final states and freezes final negotiations', () => {
    const s = personal(freshPath());
    const ins = (id: string, state: string, observed: string | null, outcome: string | null) =>
      s.db
        .prepare(
          `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label, product_id,
             quantity, state, outcome, outcome_observed_by, created_at, updated_at)
           VALUES (?, 's', 'http://localhost:1/a2a/jsonrpc', 'LIVE', 'p', 1, ?, ?, ?, ?, ?)`,
        )
        .run(id, state, outcome, observed, now, now);
    ins('n-open', 'QUOTE_REQUESTED', null, null);
    expect(() => ins('n-bad', 'QUOTE_REQUESTED', 'BOTH', null)).toThrow(/CHECK/);
    expect(() => ins('n-bad2', 'FAILED', null, 'FAILED')).toThrow(/CHECK/);
    ins('n-failed', 'FAILED', 'BUYER_ONLY', 'FAILED');
    expect(() =>
      s.db
        .prepare(
          "UPDATE negotiation SET outcome_observed_by = 'BOTH' WHERE negotiation_id = 'n-failed'",
        )
        .run(),
    ).toThrow(/final/);
    s.close();
  });

  it('records outbound messages once, with only the first response', () => {
    const s = personal(freshPath());
    s.db
      .prepare(
        `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label, product_id,
           quantity, state, created_at, updated_at) VALUES ('n-1', 's', 'e', 'LIVE', 'p', 1, 'QUOTE_REQUESTED', ?, ?)`,
      )
      .run(now, now);
    s.db
      .prepare(
        "INSERT INTO outbound_message (message_id, negotiation_id, payload_json, created_at) VALUES ('m-1', 'n-1', '{}', ?)",
      )
      .run(now);
    expect(() =>
      s.db.prepare('UPDATE outbound_message SET payload_json = \'{"x":1}\'').run(),
    ).toThrow(/sent once/);
    s.db
      .prepare(
        "UPDATE outbound_message SET response_json = '{\"ok\":true}' WHERE message_id = 'm-1'",
      )
      .run();
    expect(() =>
      s.db
        .prepare("UPDATE outbound_message SET response_json = '{}' WHERE message_id = 'm-1'")
        .run(),
    ).toThrow(/sent once/);
    expect(() =>
      s.db.prepare("INSERT INTO outbound_message VALUES ('m-1', 'n-1', '{}', NULL, 'x')").run(),
    ).toThrow(/UNIQUE|PRIMARY/);
    s.close();
  });

  it('keeps agent_event append-only for the Personal Agent role', () => {
    const s = personal(freshPath());
    insertEvent(s, 'PERSONAL_AGENT');
    expect(() => s.db.prepare('DELETE FROM agent_event').run()).toThrow(/append-only/);
    expect(() => insertEvent(s, 'MARKET_AGENT')).toThrow(/CHECK/);
    s.close();
  });
});
