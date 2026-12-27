// SPDX-License-Identifier: Apache-2.0
// Testcontainers PostgreSQL 18 helper (T005, D-009, R-15).
// Starts an isolated, throwaway PostgreSQL 18 container per test file and applies
// node-pg-migrate migrations. Local/test-only: no shared or remote databases.
import path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { runner } from 'node-pg-migrate';
import { appendFileSync } from 'node:fs';
import pg from 'pg';

/** Pinned PostgreSQL 18.x image used by all integration tests (D-009). */
export const POSTGRES_IMAGE = 'postgres:18.7';

/** Repository migrations applied by default (T011–T017 populate this directory). */
export const DEFAULT_MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../db/migrations');

export const MIGRATIONS_TABLE = 'pgmigrations';

export interface TestDatabase {
  readonly container: StartedPostgreSqlContainer;
  readonly connectionUri: string;
  readonly pool: pg.Pool;
  stop(): Promise<void>;
}

export interface MigrateOptions {
  readonly dir?: string;
  readonly count?: number;
}

export async function migrate(
  databaseUrl: string,
  direction: 'up' | 'down',
  options: MigrateOptions = {},
): Promise<string[]> {
  const applied = await runner({
    databaseUrl,
    dir: options.dir ?? DEFAULT_MIGRATIONS_DIR,
    direction,
    migrationsTable: MIGRATIONS_TABLE,
    count: options.count ?? Infinity,
    checkOrder: true,
    singleTransaction: true,
    log: () => undefined,
  });
  return applied.map((m) => m.name);
}

/**
 * Optional container lifetime trace (T101): when AEN_TESTCONTAINER_TRACE names a file, each container
 * start and stop is appended as a JSON line, so the concurrency limit can be verified from a run.
 * Off by default; it records only the process ID, the event and a timestamp.
 */
function traceContainer(event: 'start' | 'stop'): void {
  const file = process.env['AEN_TESTCONTAINER_TRACE'];
  if (file === undefined || file === '') return;
  appendFileSync(file, `${JSON.stringify({ pid: process.pid, event, t: Date.now() })}\n`);
}

export interface StartPostgresOptions {
  /** Apply migrations from this directory after start; `false` skips migration. */
  readonly migrationsDir?: string | false;
}

export async function startPostgres(options: StartPostgresOptions = {}): Promise<TestDatabase> {
  traceContainer('start');
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase('aen_registry_test')
    .withUsername('aen_test')
    .withPassword('aen_test_only')
    .start();
  const connectionUri = container.getConnectionUri();
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  if (migrationsDir !== false) await migrate(connectionUri, 'up', { dir: migrationsDir });
  const pool = new pg.Pool({ connectionString: connectionUri, max: 5 });
  // pool.end() resolves once idle clients have been asked to close, not when their sockets have
  // closed. Stopping the container right after can deliver 57P01 ("terminating connection due to
  // administrator command") to a closing client that no longer has a listener, which Vitest reports as
  // an unhandled error. Only that expected shutdown error is absorbed; anything else is re-thrown.
  let stopping = false;
  pool.on('connect', (client) => {
    client.on('error', (error: Error & { code?: string }) => {
      if (stopping && error.code === '57P01') return;
      throw error;
    });
  });
  return {
    container,
    connectionUri,
    pool,
    async stop() {
      stopping = true;
      await pool.end();
      await container.stop();
      traceContainer('stop');
    },
  };
}
