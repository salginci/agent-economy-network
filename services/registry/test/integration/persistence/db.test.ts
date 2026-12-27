// SPDX-License-Identifier: Apache-2.0
// T019: transaction helper, FOR UPDATE helper and error classification against PostgreSQL 18.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  classifyDatabaseError,
  isUniqueViolation,
  selectForUpdate,
  withTransaction,
} from '../../../src/persistence/db.js';
import { activateAgent, insertPendingAgent } from '../../support/fixtures.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';

let db: TestDatabase;

beforeAll(async () => {
  db = await startPostgres();
});

afterAll(async () => {
  await db?.stop();
});

describe('withTransaction', () => {
  it('commits on success and rolls back on error', async () => {
    const committed = await withTransaction(db.pool, async (c) => insertPendingAgent(c));
    const failing = withTransaction(db.pool, async (c) => {
      await insertPendingAgent(c, { origin: 'https://rolled-back.shop-demo.net' });
      throw new Error('abort');
    });
    await expect(failing).rejects.toThrow('abort');
    const { rows } = await db.pool.query(
      `SELECT canonical_origin FROM agent WHERE canonical_origin IN ($1, 'https://rolled-back.shop-demo.net')`,
      [committed.origin],
    );
    expect(rows).toEqual([{ canonical_origin: committed.origin }]);
  });

  it('runs at the requested isolation level', async () => {
    const level = await withTransaction(
      db.pool,
      async (c) =>
        (await c.query<{ l: string }>("SELECT current_setting('transaction_isolation') AS l"))
          .rows[0]?.l,
      { isolationLevel: 'SERIALIZABLE' },
    );
    expect(level).toBe('serializable');
  });
});

describe('selectForUpdate', () => {
  it('locks rows so a concurrent SKIP LOCKED reader skips them', async () => {
    const agent = await insertPendingAgent(db.pool);
    const sql = 'SELECT agent_id FROM agent WHERE agent_id = $1';
    await withTransaction(db.pool, async (c1) => {
      expect(await selectForUpdate(c1, sql, [agent.agentId])).toHaveLength(1);
      const skipped = await withTransaction(db.pool, (c2) =>
        selectForUpdate(c2, sql, [agent.agentId], { skipLocked: true }),
      );
      expect(skipped).toHaveLength(0);
    });
  });

  it('refuses statements that already contain a locking clause', async () => {
    await expect(selectForUpdate(db.pool, 'SELECT 1 FOR UPDATE', [])).rejects.toThrow();
  });
});

describe('error classification', () => {
  it('maps a unique violation to its constraint name (internal use only)', async () => {
    const origin = 'https://classify.shop-demo.net';
    const a = await insertPendingAgent(db.pool, { origin });
    const b = await insertPendingAgent(db.pool, { origin });
    await activateAgent(db.pool, a.agentId);
    const error = await activateAgent(db.pool, b.agentId).catch((e: unknown) => e);
    expect(classifyDatabaseError(error)).toEqual({
      kind: 'unique_violation',
      constraint: 'agent_active_origin_unique',
    });
    expect(isUniqueViolation(error, 'agent_active_origin_unique')).toBe(true);
    expect(isUniqueViolation(error, 'other_constraint')).toBe(false);
  });

  it('returns null for non-database errors', () => {
    expect(classifyDatabaseError(new Error('plain'))).toBeNull();
    expect(isUniqueViolation('nope')).toBe(false);
  });
});
