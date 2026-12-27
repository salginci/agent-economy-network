// SPDX-License-Identifier: Apache-2.0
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
      domainChallenges: 0,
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

// An agent with a current challenge and older ones that were replaced.
async function agentWithChallenges(invalidatedDaysAgo: readonly number[]) {
  const agentId = randomUUID();
  await db.pool.query(
    `INSERT INTO agent (agent_id, owner_issuer, owner_subject, canonical_origin, origin_kind,
       agent_card_url, status)
     VALUES ($1, 'i', 's', 'https://a.example', 'PRODUCTION', 'https://a.example/card',
       'PENDING_VERIFICATION')`,
    [agentId],
  );
  const insert = async (state: string, days: number) => {
    const challengeId = randomUUID();
    await db.pool.query(
      `INSERT INTO domain_challenge (challenge_id, agent_id, bound_origin, dns_record_name,
         value_hash, issued_at, expires_at, state, invalidation_reason, invalidated_at, truth_label)
       VALUES ($1, $2, 'https://a.example', '_aen.a.example', $3,
         now() - make_interval(days => $5 + 1), now() - make_interval(days => $5), $4,
         CASE WHEN $4 = 'INVALIDATED' THEN 'SUPERSEDED' END,
         CASE WHEN $4 = 'INVALIDATED' THEN now() - make_interval(days => $5) END, 'SIMULATED')`,
      [challengeId, agentId, Buffer.alloc(32), state, days],
    );
    return challengeId;
  };
  const old = [];
  for (const days of invalidatedDaysAgo) old.push(await insert('INVALIDATED', days));
  const current = await insert('INVALIDATED', 30);
  await db.pool.query('UPDATE agent SET current_challenge_id = $2 WHERE agent_id = $1', [
    agentId,
    current,
  ]);
  return { agentId, old, current };
}

const challengesOf = async (agentId: string) =>
  (
    await db.pool.query<{ challenge_id: string }>(
      'SELECT challenge_id FROM domain_challenge WHERE agent_id = $1',
      [agentId],
    )
  ).rows.map((r) => r.challenge_id);

describe('replaced domain challenges (D-069)', () => {
  it('are removed after a week; the current one and recent ones stay', async () => {
    const { agentId, old, current } = await agentWithChallenges([8, 6]);
    expect(await runRetention(db.pool)).toMatchObject({ domainChallenges: 1 });
    expect((await challengesOf(agentId)).sort()).toEqual([old[1], current].sort());
  });

  it('can be removed by the application role, keeping the attempt history', async () => {
    const { agentId, old } = await agentWithChallenges([8]);
    const attemptId = randomUUID();
    await db.pool.query(
      `INSERT INTO verification_attempt (attempt_id, agent_id, challenge_id, status, result_code,
         finished_at, truth_label)
       VALUES ($1, $2, $3, 'FAILED', 'DNS_TIMEOUT', now(), 'SIMULATED')`,
      [attemptId, agentId, old[0]],
    );
    const pool = new pg.Pool({
      connectionString: db.connectionUri,
      options: '-c role=aen_registry_app',
    });
    try {
      expect(await runRetention(pool)).toMatchObject({ domainChallenges: 1 });
    } finally {
      await pool.end();
    }
    const { rows } = await db.pool.query(
      'SELECT challenge_id FROM verification_attempt WHERE attempt_id = $1',
      [attemptId],
    );
    expect(rows).toEqual([{ challenge_id: null }]);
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
