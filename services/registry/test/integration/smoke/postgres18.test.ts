// SPDX-License-Identifier: Apache-2.0
// PostgreSQL 18 + pg + node-pg-migrate smoke test (T002 compatibility check, T005 helper).
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MIGRATIONS_TABLE,
  migrate,
  startPostgres,
  type TestDatabase,
} from '../../support/postgres.js';

const SMOKE_DIR = path.resolve(import.meta.dirname, '../../support/fixtures/smoke-migrations');

let db: TestDatabase;

beforeAll(async () => {
  db = await startPostgres({ migrationsDir: false });
});

afterAll(async () => {
  await db?.stop();
});

async function tableExists(name: string): Promise<boolean> {
  const { rows } = await db.pool.query<{ exists: boolean }>(
    'SELECT to_regclass($1) IS NOT NULL AS exists',
    [`public.${name}`],
  );
  return rows[0]?.exists === true;
}

describe('PostgreSQL 18 smoke test', () => {
  it('connects with pg to a PostgreSQL 18.x server', async () => {
    const { rows } = await db.pool.query<{ v: string; n: string }>(
      "SELECT version() AS v, current_setting('server_version_num') AS n",
    );
    expect(rows[0]?.v).toMatch(/^PostgreSQL 18\./);
    expect(Number(rows[0]?.n)).toBeGreaterThanOrEqual(180000);
    expect(Number(rows[0]?.n)).toBeLessThan(190000);
  });

  it('applies and reverts a migration with node-pg-migrate', async () => {
    const up = await migrate(db.connectionUri, 'up', { dir: SMOKE_DIR });
    expect(up).toEqual(['1_smoke_check']);
    expect(await tableExists('smoke_check')).toBe(true);
    const { rows } = await db.pool.query<{ name: string }>(`SELECT name FROM ${MIGRATIONS_TABLE}`);
    expect(rows.map((r) => r.name)).toEqual(['1_smoke_check']);

    const down = await migrate(db.connectionUri, 'down', { dir: SMOKE_DIR });
    expect(down).toEqual(['1_smoke_check']);
    expect(await tableExists('smoke_check')).toBe(false);
    const after = await db.pool.query(`SELECT name FROM ${MIGRATIONS_TABLE}`);
    expect(after.rowCount).toBe(0);
  });

  it('applies and fully reverts the repository migrations (T011–T017)', async () => {
    const expected = [
      '001_agent',
      '002_agent_skill',
      '003_domain_challenge',
      '004_verification_attempt',
      '005_lifecycle_event',
      '006_idempotency',
      '007_rate_limit_bucket',
      '008_agent_signing_key',
      '009_retention',
      '010_challenge_retention',
    ];
    expect(await migrate(db.connectionUri, 'up')).toEqual(expected);
    for (const table of ['agent', 'lifecycle_event', 'rate_limit_bucket']) {
      expect(await tableExists(table)).toBe(true);
    }
    expect(await migrate(db.connectionUri, 'down')).toEqual([...expected].reverse());
    for (const table of ['agent', 'lifecycle_event', 'rate_limit_bucket']) {
      expect(await tableExists(table)).toBe(false);
    }
    expect(await migrate(db.connectionUri, 'up')).toEqual(expected);
  });
});
