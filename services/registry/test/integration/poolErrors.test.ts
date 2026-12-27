// SPDX-License-Identifier: Apache-2.0
// R1 (T100): a real idle-client failure is logged safely, the pool recovers on its own, and query
// errors still reject normally.
import { Writable } from 'node:stream';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApiPool } from '../../src/main.js';
import { createLogger } from '../../src/observability/logger.js';
import { createWorkerPool } from '../../src/worker/main.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';

let db: TestDatabase;
beforeAll(async () => {
  db = await startPostgres({ migrationsDir: false });
});
afterAll(async () => {
  await db?.stop();
});

function capture() {
  const lines: string[] = [];
  const logger = createLogger({
    destination: new Writable({
      write(chunk: Buffer, _e, cb) {
        lines.push(chunk.toString());
        cb();
      },
    }),
  });
  return {
    logger,
    raw: () => lines.join(''),
    poolErrors: () =>
      lines
        .filter((l) => l.includes('"idle_client_error"'))
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

async function waitFor(predicate: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('condition not met');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe.each([
  ['api', createApiPool],
  ['worker', createWorkerPool],
] as const)('%s pool against a real PostgreSQL', (role, factory) => {
  it('logs a terminated idle connection once, drops that client, and keeps serving queries', async () => {
    const { logger, raw, poolErrors } = capture();
    const pool: pg.Pool = factory(db.connectionUri, logger);
    try {
      const { rows } = await pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      expect(pool.idleCount).toBe(1);
      // The server kills the idle connection (as on a database restart or failover).
      await db.pool.query('SELECT pg_terminate_backend($1)', [rows[0]?.pid]);
      await waitFor(() => poolErrors().length === 1);
      const entry = { ...(poolErrors()[0] as Record<string, unknown>) };
      delete entry['time'];
      expect(entry).toEqual({
        level: 50,
        service: 'aen-registry',
        serviceRole: role,
        component: 'postgres_pool',
        event: 'idle_client_error',
        errorCode: '57P01',
        msg: 'idle database client error',
      });
      await waitFor(() => pool.totalCount === 0); // pg-pool removed the failed client itself
      // The pool recovers with a fresh connection; nothing was recreated and the process is alive.
      expect((await pool.query<{ ok: number }>('SELECT 1 AS ok')).rows[0]).toEqual({ ok: 1 });
      // Query errors still reject through the normal promise path and are not logged as pool errors.
      await expect(pool.query('SELEC broken')).rejects.toMatchObject({ code: '42601' });
      expect(poolErrors()).toHaveLength(1);
      expect(raw()).not.toContain(db.connectionUri);
      expect(raw()).not.toContain('aen_test_only');
      expect(raw()).not.toContain('localhost');
    } finally {
      await pool.end();
    }
  });
});
