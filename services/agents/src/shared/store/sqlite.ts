// SPDX-License-Identifier: Apache-2.0
// Per-agent SQLite store helpers (Feature 002 T014; D-037, D-043). Small helpers only, with no
// persistence framework:
// - open in WAL mode with a busy timeout and foreign keys on;
// - apply versioned migrations once each, in an immediate transaction;
// - write the store identity (role and agent ID) once at creation and verify it on every open;
// - a synchronous `transaction` helper using BEGIN IMMEDIATE, so the server process and CLI
//   processes serialize their writes on the same database file.
// node:sqlite is a release-candidate API in Node 26.13.1, so the runtime is pinned and asserted.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AGENT_ROLES, sqlList, type AgentRole } from '../eventTypes.js';

/** The pinned runtime (D-037). node:sqlite is Stability 1.2 (release candidate) in this version. */
export const REQUIRED_NODE_VERSION = '26.13.1';

export class StoreError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'StoreError';
  }
}

export function assertRuntime(version: string = process.versions.node): void {
  if (version !== REQUIRED_NODE_VERSION) {
    throw new StoreError(
      `Node.js ${REQUIRED_NODE_VERSION} is required (node:sqlite is a release-candidate API; D-037); running ${version}`,
    );
  }
}

export interface Migration {
  readonly version: number;
  readonly description: string;
  readonly sql: string;
}

export interface OpenStoreOptions {
  readonly path: string;
  readonly role: AgentRole;
  readonly agentId: string;
  readonly migrations: readonly Migration[];
  /** Busy timeout in milliseconds for lock contention between processes. */
  readonly busyTimeoutMs?: number;
  readonly now?: () => Date;
}

const IDENTITY_SQL = `
CREATE TABLE IF NOT EXISTS store_identity (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  agent_role TEXT NOT NULL CHECK (agent_role IN (${sqlList(AGENT_ROLES)})),
  agent_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  created_at TEXT NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS store_identity_no_delete BEFORE DELETE ON store_identity
BEGIN SELECT RAISE(ABORT, 'store_identity is immutable'); END;
CREATE TRIGGER IF NOT EXISTS store_identity_fixed BEFORE UPDATE ON store_identity
WHEN NEW.agent_role IS NOT OLD.agent_role OR NEW.agent_id IS NOT OLD.agent_id
  OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT, 'store_identity is immutable'); END;
CREATE TABLE IF NOT EXISTS schema_migration (
  version INTEGER PRIMARY KEY,
  description TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;
`;

export class AgentStore {
  public readonly db: DatabaseSync;
  public readonly role: AgentRole;
  public readonly agentId: string;
  public readonly path: string;
  private readonly clock: () => Date;
  private inTransaction = false;

  public constructor(db: DatabaseSync, options: OpenStoreOptions) {
    this.db = db;
    this.role = options.role;
    this.agentId = options.agentId;
    this.path = options.path;
    this.clock = options.now ?? (() => new Date());
  }

  public now(): Date {
    return this.clock();
  }

  /** ISO 8601 UTC with milliseconds (data-model.md conventions). */
  public nowIso(): string {
    return this.clock().toISOString();
  }

  /**
   * Runs `fn` in a BEGIN IMMEDIATE transaction: the write lock is taken up front, so concurrent
   * writers (other processes) wait for the busy timeout instead of failing at commit. Any thrown
   * error rolls the whole transaction back. `fn` must be synchronous.
   */
  public transaction<T>(fn: (db: DatabaseSync) => T): T {
    if (this.inTransaction) throw new StoreError('Nested transactions are not supported');
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true;
    try {
      const result = fn(this.db);
      if (result instanceof Promise)
        throw new StoreError('Transaction callbacks must be synchronous');
      this.commitGuard?.();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.inTransaction = false;
    }
  }

  private commitGuard: (() => void) | undefined;

  /**
   * Runs synchronous work whose every transaction calls `guard` while holding the write lock, just
   * before committing; a throw rolls that transaction back (D-055 specification §9.5).
   */
  public withCommitGuard<T>(guard: () => void, work: () => T): T {
    this.commitGuard = guard;
    try {
      return work();
    } finally {
      this.commitGuard = undefined;
    }
  }

  public close(): void {
    if (this.db.isOpen) this.db.close();
  }
}

function applyMigrations(store: AgentStore, migrations: readonly Migration[]): number {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1)
      throw new StoreError('Migrations must be numbered 1, 2, 3, … without gaps');
  });
  return store.transaction((db) => {
    db.exec(IDENTITY_SQL);
    const applied = new Set(
      (db.prepare('SELECT version FROM schema_migration').all() as { version: number }[]).map(
        (r) => r.version,
      ),
    );
    for (const m of sorted) {
      if (applied.has(m.version)) continue;
      db.exec(m.sql);
      db.prepare(
        'INSERT INTO schema_migration (version, description, applied_at) VALUES (?, ?, ?)',
      ).run(m.version, m.description, store.nowIso());
    }
    const latest = sorted.at(-1)?.version ?? 0;
    const known = Math.max(0, ...applied);
    if (known > latest) {
      throw new StoreError(
        'The store was created by a newer schema version than this software supports',
      );
    }
    return latest;
  });
}

function verifyIdentity(store: AgentStore, schemaVersion: number): void {
  store.transaction((db) => {
    const row = db.prepare('SELECT agent_role, agent_id FROM store_identity WHERE id = 1').get() as
      { agent_role: string; agent_id: string } | undefined;
    if (row === undefined) {
      db.prepare(
        'INSERT INTO store_identity (id, agent_role, agent_id, schema_version, created_at) VALUES (1, ?, ?, ?, ?)',
      ).run(store.role, store.agentId, schemaVersion, store.nowIso());
      return;
    }
    if (row.agent_role !== store.role || row.agent_id !== store.agentId) {
      // Names neither identity's value beyond the role, so a log never reveals more than needed.
      throw new StoreError(
        `This store belongs to a different agent (stored role ${row.agent_role}); refusing to open it as ${store.role} with the configured AEN_AGENT_ID (D-043)`,
      );
    }
    db.prepare('UPDATE store_identity SET schema_version = ? WHERE id = 1').run(schemaVersion);
  });
}

/** Opens (creating if needed) an agent's own store. Refuses a store that belongs to another agent. */
export function openStore(options: OpenStoreOptions): AgentStore {
  assertRuntime();
  if (!path.isAbsolute(options.path)) throw new StoreError('The store path must be absolute');
  mkdirSync(path.dirname(options.path), { recursive: true });
  const db = new DatabaseSync(options.path, { timeout: options.busyTimeoutMs ?? 10_000 });
  const store = new AgentStore(db, options);
  try {
    const mode = (db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode: string })
      .journal_mode;
    if (mode.toLowerCase() !== 'wal')
      throw new StoreError('The store could not switch to WAL mode');
    db.exec('PRAGMA foreign_keys = ON; PRAGMA synchronous = FULL;');
    const version = applyMigrations(store, options.migrations);
    verifyIdentity(store, version);
    return store;
  } catch (error) {
    store.close();
    throw error;
  }
}
