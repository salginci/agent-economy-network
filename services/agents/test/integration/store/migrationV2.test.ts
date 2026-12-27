// SPDX-License-Identifier: Apache-2.0
// T009 (Feature 003): migration v2 and the agent_event rebuild (R-8, D-050; data-model.md §3).
// Preservation boundary: the agent_event table definition is the one intentional exception
// (extended event-type CHECK, added order_id). Every Feature 002 row keeps its persisted values and
// order, numbering continues, the recreated index and triggers keep their definitions, every other
// Feature 002 schema object is byte-identical, a failure rolls back completely, and fresh and
// upgraded stores converge.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MARKET_MIGRATIONS } from '../../../src/market/store/schema.js';
import { PERSONAL_MIGRATIONS } from '../../../src/personal/store/schema.js';
import { appendEvent } from '../../../src/shared/events.js';
import { FEATURE_002_EVENT_TYPES, type AgentRole } from '../../../src/shared/eventTypes.js';
import {
  StoreError,
  openStore,
  type AgentStore,
  type Migration,
} from '../../../src/shared/store/sqlite.js';

const dir = mkdtempSync(path.join(tmpdir(), 'aen-migration-v2-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;

interface MasterRow {
  type: string;
  name: string;
  tbl_name: string;
  sql: string | null;
}

const master = (s: AgentStore): MasterRow[] =>
  s.db
    .prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name')
    .all() as unknown as MasterRow[];
const norm = (sql: string | null) => (sql ?? '').replace(/\s+/g, ' ').trim();
const eventRows = (s: AgentStore) =>
  s.db.prepare('SELECT * FROM agent_event ORDER BY seq').all() as Record<string, unknown>[];
const seqOf = (s: AgentStore, name: string) =>
  (
    s.db.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(name) as
      { seq: number } | undefined
  )?.seq;
const versions = (s: AgentStore) =>
  (
    s.db.prepare('SELECT version FROM schema_migration ORDER BY version').all() as {
      version: number;
    }[]
  ).map((r) => r.version);

const v2Objects: Record<AgentRole, readonly string[]> = {
  MARKET_AGENT: ['market_order', 'order_task'],
  PERSONAL_AGENT: ['buyer_order'],
};

const cases: { role: AgentRole; migrations: readonly Migration[] }[] = [
  { role: 'MARKET_AGENT', migrations: MARKET_MIGRATIONS.slice(0, 2) }, // v2 only; v3 is D-064
  { role: 'PERSONAL_AGENT', migrations: PERSONAL_MIGRATIONS },
];

/** A v1 store with Feature 002 events of every type, written as raw rows (exact values). */
function v1StoreWithEvents(role: AgentRole, migrations: readonly Migration[]) {
  const file = path.join(dir, `m${++n}.sqlite`);
  const agentId = randomUUID();
  const s = openStore({ path: file, role, agentId, migrations: migrations.slice(0, 1) });
  const insert = s.db.prepare(
    `INSERT INTO agent_event (event_id, occurred_at, agent_role, agent_id, negotiation_id, message_id,
       event_type, truth_label, summary_json) VALUES (?, ?, ?, ?, ?, ?, ?, 'LIVE', ?)`,
  );
  FEATURE_002_EVENT_TYPES.forEach((type, i) => {
    insert.run(
      randomUUID(),
      new Date(Date.UTC(2026, 11, 10, 12, 0, i)).toISOString(),
      role,
      agentId,
      i % 3 === 0 ? null : randomUUID(),
      i % 2 === 0 ? null : randomUUID(),
      type,
      JSON.stringify({ i, nested: { list: [1, 'two', null], unicode: 'café ✓' }, type }),
    );
  });
  return { file, agentId, s };
}

describe.each(cases)('migration v2 — $role', ({ role, migrations }) => {
  it('(a) preserves every Feature 002 event row exactly, in order; order_id is NULL', () => {
    const { file, agentId, s } = v1StoreWithEvents(role, migrations);
    const before = eventRows(s);
    s.close();
    const up = openStore({ path: file, role, agentId, migrations });
    const after = eventRows(up);
    expect(after).toHaveLength(before.length);
    after.forEach((row, i) => {
      const { order_id, ...rest } = row;
      expect(order_id).toBeNull();
      expect(rest).toEqual(before[i]);
    });
    expect(versions(up)).toEqual([1, 2]);
    expect(() => up.db.prepare('UPDATE agent_event SET truth_label = truth_label').run()).toThrow(
      /append-only/,
    );
    expect(() => up.db.prepare('DELETE FROM agent_event').run()).toThrow(/append-only/);
    up.close();
  });

  it('(b) continues numbering after the old maximum; sqlite_sequence carried over', () => {
    const { file, agentId, s } = v1StoreWithEvents(role, migrations);
    const maxSeq = Math.max(...eventRows(s).map((r) => r['seq'] as number));
    const oldSequence = seqOf(s, 'agent_event');
    s.close();
    const up = openStore({ path: file, role, agentId, migrations });
    expect(seqOf(up, 'agent_event')).toBe(oldSequence);
    expect(seqOf(up, 'agent_event_v2')).toBeUndefined();
    const next = appendEvent(up, { type: 'DECISION', summary: {} });
    expect(next.seq).toBe(maxSeq + 1);
    up.close();
  });

  it('(c) leaves every other Feature 002 schema object unchanged; recreated agent_event index and triggers keep their definitions', () => {
    const { file, agentId, s } = v1StoreWithEvents(role, migrations);
    const before = master(s);
    s.close();
    const up = openStore({ path: file, role, agentId, migrations });
    const after = master(up);
    const byKey = (rows: MasterRow[]) => new Map(rows.map((r) => [`${r.type}:${r.name}`, r]));
    const afterMap = byKey(after);
    const recreated = new Set([
      'index:agent_event_negotiation',
      'trigger:agent_event_no_update',
      'trigger:agent_event_no_delete',
    ]);
    for (const old of before) {
      const key = `${old.type}:${old.name}`;
      const now = afterMap.get(key);
      expect(now, key).toBeDefined();
      if (key === 'table:agent_event') continue; // the one intentional exception
      if (recreated.has(key)) expect(norm(now?.sql ?? null), key).toBe(norm(old.sql));
      else expect(now?.sql, key).toBe(old.sql); // byte-identical
    }
    // The agent_event table changed only by the CHECK list and order_id.
    const table = afterMap.get('table:agent_event')?.sql ?? '';
    expect(table).toMatch(/order_id TEXT/);
    expect(table).toMatch(/'ORDER_PLACED'/);
    // New objects are only the v2 tables, their triggers/indexes and agent_event_order.
    const beforeKeys = new Set(before.map((r) => `${r.type}:${r.name}`));
    const added = after.filter((r) => !beforeKeys.has(`${r.type}:${r.name}`));
    for (const r of added) {
      const ok =
        r.name === 'agent_event_order' ||
        v2Objects[role].includes(r.tbl_name) ||
        r.name.startsWith('sqlite_autoindex_');
      expect(ok, `unexpected new object ${r.type}:${r.name}`).toBe(true);
    }
    expect(added.map((r) => r.name)).toContain('agent_event_order');
    for (const t of v2Objects[role]) expect(added.map((r) => r.name)).toContain(t);
    up.close();
  });

  it.each([
    ['after the whole v2 script', (sql: string) => `${sql}\nTHIS IS NOT SQL;`],
    [
      'between the copy and the rename',
      (sql: string) =>
        sql.replace(
          'DROP TABLE agent_event;',
          'SELECT no_such_function();\nDROP TABLE agent_event;',
        ),
    ],
  ])('(d) a failure %s rolls back completely; a later correct open upgrades', (_label, inject) => {
    const { file, agentId, s } = v1StoreWithEvents(role, migrations);
    const beforeMaster = master(s);
    const beforeRows = eventRows(s);
    s.close();
    const v2 = migrations[1] as Migration;
    const broken = inject(v2.sql);
    expect(broken).not.toBe(v2.sql); // the injection point exists
    expect(() =>
      openStore({
        path: file,
        role,
        agentId,
        migrations: [migrations[0] as Migration, { ...v2, sql: broken }],
      }),
    ).toThrow();
    const check = openStore({ path: file, role, agentId, migrations: migrations.slice(0, 1) });
    expect(master(check)).toEqual(beforeMaster);
    expect(eventRows(check)).toEqual(beforeRows);
    expect(versions(check)).toEqual([1]);
    expect(master(check).some((r) => r.name === 'agent_event_v2')).toBe(false);
    check.close();
    const up = openStore({ path: file, role, agentId, migrations });
    expect(versions(up)).toEqual([1, 2]);
    expect(eventRows(up)).toHaveLength(beforeRows.length);
    up.close();
  });

  it('(e) refuses to open a v2 store with v1-only software', () => {
    const { file, agentId, s } = v1StoreWithEvents(role, migrations);
    s.close();
    openStore({ path: file, role, agentId, migrations }).close();
    expect(() =>
      openStore({ path: file, role, agentId, migrations: migrations.slice(0, 1) }),
    ).toThrow(StoreError);
  });

  it('(f) fresh and upgraded installations converge on the same schema', () => {
    const fresh = openStore({
      path: path.join(dir, `fresh${++n}.sqlite`),
      role,
      agentId: randomUUID(),
      migrations,
    });
    const { file, agentId, s } = v1StoreWithEvents(role, migrations);
    s.close();
    const upgraded = openStore({ path: file, role, agentId, migrations });
    const shape = (st: AgentStore) =>
      master(st)
        .filter((r) => r.name !== 'sqlite_sequence')
        .map((r) => `${r.type}|${r.name}|${r.tbl_name}|${norm(r.sql)}`);
    expect(shape(upgraded)).toEqual(shape(fresh));
    fresh.close();
    upgraded.close();
  });
});
