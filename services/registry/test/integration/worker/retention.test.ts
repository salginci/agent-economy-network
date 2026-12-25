// D-068: expired temporary records are removed in batches; active ones and permanent history stay.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../../../src/api/rateLimit.js';
import { sweepExpiredChallenges } from '../../../src/worker/expirySweeper.js';
import { reapExpiredLeases } from '../../../src/worker/leaseReaper.js';
import { runRetention } from '../../../src/worker/retention.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';

let db: TestDatabase;
beforeAll(async () => {
  db = await startPostgres();
});
afterAll(async () => {
  await db.stop();
});

const count = async (table: string): Promise<number> =>
  Number((await db.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]?.n);

const idempotency = (expires: string) =>
  db.pool.query(
    `INSERT INTO idempotency_record (owner_issuer, owner_subject, operation, idempotency_key,
       request_digest, response_status, response_body, created_at, expires_at)
     VALUES ('i', 's', 'register_agent', $1, $2, 201, '{}', now() - interval '2 days',
       now() + $3::interval)`,
    [`key-${randomUUID()}`, Buffer.alloc(32), expires],
  );

const keyChallenge = (expires: string) =>
  db.pool.query(
    `INSERT INTO agent_key_challenge (challenge_id, owner_issuer, owner_subject, canonical_origin,
       thumbprint, challenge_hash, created_at, expires_at)
     VALUES ($1, 'i', 's', 'https://a.example', 't', $2, now() - interval '3 days',
       now() + $3::interval)`,
    [randomUUID(), Buffer.alloc(32), expires],
  );

describe('retention', () => {
  it('removes only what has expired, in batches, and can run again', async () => {
    const day = 86_400_000;
    for (const ago of [3 * day, 2 * day, 0])
      await new RateLimiter({ now: () => new Date(Date.now() - ago) }).consume(
        db.pool,
        'registration_owner',
        `owner-${ago}`,
      );
    for (let i = 0; i < 5; i++) await idempotency('-1 hour');
    await idempotency('1 hour');
    await keyChallenge('-2 days');
    await keyChallenge('-1 hour');
    await keyChallenge('5 minutes');

    const first = await runRetention(db.pool, { batchSize: 2 });
    expect(first).toMatchObject({ rateBuckets: 2, idempotencyRecords: 5, keyChallenges: 1 });
    expect(await count('rate_limit_bucket')).toBe(1);
    expect(await count('idempotency_record')).toBe(1);
    expect(await count('agent_key_challenge')).toBe(2);
    expect(await runRetention(db.pool)).toEqual({
      rateBuckets: 0,
      idempotencyRecords: 0,
      replaySecrets: 0,
      keyChallenges: 0,
    });
  });

  it('stops after the batch limit instead of running without end', async () => {
    for (let i = 0; i < 5; i++) await idempotency('-1 hour');
    expect(await runRetention(db.pool, { batchSize: 2, maxBatches: 1 })).toMatchObject({
      idempotencyRecords: 2,
    });
    await runRetention(db.pool);
  });
});

describe('the application role (D-068)', () => {
  it('is enough for the worker: retention, lease reaping and expiry sweeping', async () => {
    const pool = new pg.Pool({
      connectionString: db.connectionUri,
      options: '-c role=aen_registry_app',
    });
    try {
      await idempotency('-1 hour');
      await keyChallenge('-2 days');
      expect(await runRetention(pool)).toMatchObject({ idempotencyRecords: 1, keyChallenges: 1 });
      await reapExpiredLeases(pool);
      await sweepExpiredChallenges(pool);
    } finally {
      await pool.end();
    }
  });
});
