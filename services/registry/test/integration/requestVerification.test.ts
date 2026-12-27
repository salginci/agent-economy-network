// SPDX-License-Identifier: Apache-2.0
// T051: requesting verification (FR-018, FR-020, C-009, C-013, R-11).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let port = 19000;

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
});

afterAll(async () => {
  await h?.close();
  await db?.stop();
});

async function challengeCounter(agentId: string): Promise<number> {
  const { rows } = await db.pool.query<{ n: number }>(
    `SELECT c.attempts_started AS n FROM domain_challenge c JOIN agent a ON a.current_challenge_id = c.challenge_id WHERE a.agent_id = $1`,
    [agentId],
  );
  return rows[0]?.n ?? -1;
}

describe('requesting verification', () => {
  it('queues one attempt (202) without counting it, and returns the same attempt for duplicates (200)', async () => {
    const reg = await h.register(`http://localhost:${++port}`);
    const first = await h.requestVerification(reg.agentId, reg.subject);
    expect(first.statusCode).toBe(202);
    const attempt = first.json() as Record<string, unknown>;
    expect(attempt).toMatchObject({
      agentId: reg.agentId,
      status: 'QUEUED',
      attemptNumber: null,
      truthLabel: 'SIMULATED',
    });
    for (let i = 0; i < 3; i++) {
      const dup = await h.requestVerification(reg.agentId, reg.subject);
      expect(dup.statusCode).toBe(200);
      expect((dup.json() as { attemptId: string }).attemptId).toBe(attempt['attemptId']);
    }
    expect(await challengeCounter(reg.agentId)).toBe(0); // accepting never counts (C-009)
    const { rows } = await db.pool.query(
      `SELECT count(*)::int AS n FROM verification_attempt WHERE agent_id = $1`,
      [reg.agentId],
    );
    expect(rows[0]).toEqual({ n: 1 });
    const events = await db.pool.query(
      `SELECT event_type, attempt_status FROM lifecycle_event WHERE agent_id = $1 AND event_type = 'VERIFICATION_REQUESTED'`,
      [reg.agentId],
    );
    expect(events.rows).toEqual([
      { event_type: 'VERIFICATION_REQUESTED', attempt_status: 'QUEUED' },
    ]);
  });

  it('returns 404 for unknown, malformed and non-owned agent IDs', async () => {
    const reg = await h.register(`http://localhost:${++port}`);
    expect(
      (await h.requestVerification('00000000-0000-7000-8000-000000000000', reg.subject)).statusCode,
    ).toBe(404);
    expect((await h.requestVerification('not-a-uuid', reg.subject)).statusCode).toBe(404);
    const other = await h.requestVerification(reg.agentId, 'intruder');
    expect(other.statusCode).toBe(404);
    expect(other.json()).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects ACTIVE (AGENT_NOT_PENDING), DEACTIVATED, expired and exhausted challenges with 409', async () => {
    const active = await h.register(`http://localhost:${++port}`);
    await db.pool.query(
      `UPDATE agent SET status = 'ACTIVE', card_snapshot = '{}', card_digest = 'd', a2a_protocol_version = '1.0.1',
         ownership_truth_label = 'SIMULATED', activated_at = now(), last_verified_at = now() WHERE agent_id = $1`,
      [active.agentId],
    );
    expect((await h.requestVerification(active.agentId, active.subject)).json()).toMatchObject({
      code: 'AGENT_NOT_PENDING',
    });

    const gone = await h.register(`http://localhost:${++port}`);
    await db.pool.query(
      `UPDATE agent SET status = 'DEACTIVATED', deactivated_at = now(), current_challenge_id = NULL, origin_kind = NULL,
         agent_card_url = NULL, updated_at = NULL WHERE agent_id = $1`,
      [gone.agentId],
    );
    expect((await h.requestVerification(gone.agentId, gone.subject)).json()).toMatchObject({
      code: 'AGENT_DEACTIVATED',
    });

    const expired = await h.register(`http://localhost:${++port}`);
    await db.pool.query(
      `UPDATE domain_challenge SET issued_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE agent_id = $1`,
      [expired.agentId],
    );
    expect((await h.requestVerification(expired.agentId, expired.subject)).json()).toMatchObject({
      code: 'CHALLENGE_EXPIRED',
    });

    const exhausted = await h.register(`http://localhost:${++port}`);
    await db.pool.query(`UPDATE domain_challenge SET attempts_started = 5 WHERE agent_id = $1`, [
      exhausted.agentId,
    ]);
    expect(
      (await h.requestVerification(exhausted.agentId, exhausted.subject)).json(),
    ).toMatchObject({ code: 'CHALLENGE_ATTEMPTS_EXHAUSTED' });
  });

  it('limits one owner to 60 verification requests per hour, counting duplicates (429 with Retry-After)', async () => {
    const subject = 'busy-requester';
    const reg = await h.register(`http://localhost:${++port}`, subject);
    for (let i = 0; i < 60; i++) {
      const res = await h.requestVerification(reg.agentId, subject);
      expect([200, 202]).toContain(res.statusCode);
    }
    const limited = await h.requestVerification(reg.agentId, subject);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(await challengeCounter(reg.agentId)).toBe(0);
  });
});
