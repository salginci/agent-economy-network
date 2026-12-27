// SPDX-License-Identifier: Apache-2.0
// T018: every schema constraint from T011–T017 rejects invalid rows (FR-019, FR-020, FR-025).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { classifyDatabaseError } from '../../../src/persistence/db.js';
import { uuidv7 } from '../../../src/domain/ids.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';
import {
  activateAgent,
  asAppRole,
  insertChallenge,
  insertPendingAgent,
  insertQueuedAttempt,
} from '../../support/fixtures.js';

let db: TestDatabase;

beforeAll(async () => {
  db = await startPostgres();
});

afterAll(async () => {
  await db?.stop();
});

async function expectViolation(
  promise: Promise<unknown>,
  kind: string,
  constraint?: string,
): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error, 'expected the statement to be rejected').toBeDefined();
  const classified = classifyDatabaseError(error);
  expect(classified?.kind).toBe(kind);
  if (constraint !== undefined) expect(classified?.constraint).toBe(constraint);
}

describe('agent constraints (T011)', () => {
  it('allows several pending agents for one origin but only one ACTIVE (FR-019)', async () => {
    const origin = 'https://one-active.shop-demo.net';
    const a = await insertPendingAgent(db.pool, { origin });
    const b = await insertPendingAgent(db.pool, { origin, ownerSubject: 'owner-2' });
    await activateAgent(db.pool, a.agentId);
    await expectViolation(
      activateAgent(db.pool, b.agentId),
      'unique_violation',
      'agent_active_origin_unique',
    );
  });

  it('frees the origin once the ACTIVE agent is deactivated (tombstones hold no origin)', async () => {
    const origin = 'https://reuse.shop-demo.net';
    const a = await insertPendingAgent(db.pool, { origin });
    await activateAgent(db.pool, a.agentId);
    await db.pool.query(
      `UPDATE agent SET status = 'DEACTIVATED', deactivated_at = now(), origin_kind = NULL, agent_card_url = NULL,
         card_snapshot = NULL, card_digest = NULL, a2a_protocol_version = NULL, ownership_truth_label = NULL,
         updated_at = NULL, activated_at = NULL, last_verified_at = NULL WHERE agent_id = $1`,
      [a.agentId],
    );
    const b = await insertPendingAgent(db.pool, { origin });
    await expect(activateAgent(db.pool, b.agentId)).resolves.toBeUndefined();
  });

  it('requires deactivated_at exactly when DEACTIVATED', async () => {
    const a = await insertPendingAgent(db.pool);
    await expectViolation(
      db.pool.query(`UPDATE agent SET deactivated_at = now() WHERE agent_id = $1`, [a.agentId]),
      'check_violation',
      'agent_deactivated_at_matches_status',
    );
  });

  it('rejects a tombstone that keeps non-tombstone fields (C-012)', async () => {
    const a = await insertPendingAgent(db.pool);
    await expectViolation(
      db.pool.query(
        `UPDATE agent SET status = 'DEACTIVATED', deactivated_at = now() WHERE agent_id = $1`,
        [a.agentId],
      ),
      'check_violation',
      'agent_tombstone_minimal',
    );
  });

  it('rejects unknown statuses and origin kinds', async () => {
    await expectViolation(
      db.pool.query(
        `INSERT INTO agent (agent_id, owner_issuer, owner_subject, canonical_origin, origin_kind, agent_card_url, status)
         VALUES ($1, 'i', 's', 'https://x.shop-demo.net', 'PRODUCTION', 'u', 'SUSPENDED')`,
        [uuidv7()],
      ),
      'check_violation',
    );
  });
});

describe('agent_skill constraints (T012)', () => {
  it('rejects duplicate skill ids per agent and non-lowercase tags', async () => {
    const a = await insertPendingAgent(db.pool);
    await db.pool.query(
      `INSERT INTO agent_skill (agent_id, skill_id, tags) VALUES ($1, 'search', '{groceries}')`,
      [a.agentId],
    );
    await expectViolation(
      db.pool.query(
        `INSERT INTO agent_skill (agent_id, skill_id, tags) VALUES ($1, 'search', '{}')`,
        [a.agentId],
      ),
      'unique_violation',
    );
    await expectViolation(
      db.pool.query(
        `INSERT INTO agent_skill (agent_id, skill_id, tags) VALUES ($1, 'other', '{Groceries}')`,
        [a.agentId],
      ),
      'check_violation',
      'agent_skill_tags_lowercase',
    );
  });
});

describe('domain_challenge constraints (T013)', () => {
  it('allows only one OPEN challenge per agent', async () => {
    const a = await insertPendingAgent(db.pool);
    await insertChallenge(db.pool, a.agentId);
    await insertChallenge(db.pool, a.agentId, { state: 'INVALIDATED' });
    await expectViolation(
      insertChallenge(db.pool, a.agentId),
      'unique_violation',
      'domain_challenge_one_open_per_agent',
    );
  });

  it('caps attempts_started at 5 (FR-020)', async () => {
    const a = await insertPendingAgent(db.pool);
    const c = await insertChallenge(db.pool, a.agentId, { attemptsStarted: 5 });
    await expectViolation(
      db.pool.query(
        `UPDATE domain_challenge SET attempts_started = attempts_started + 1 WHERE challenge_id = $1`,
        [c],
      ),
      'check_violation',
      'domain_challenge_attempts_range',
    );
  });

  it('rejects EXPIRED as a persisted state and a deactivation invalidation reason', async () => {
    const a = await insertPendingAgent(db.pool);
    const c = await insertChallenge(db.pool, a.agentId);
    await expectViolation(
      db.pool.query(`UPDATE domain_challenge SET state = 'EXPIRED' WHERE challenge_id = $1`, [c]),
      'check_violation',
    );
    await expectViolation(
      db.pool.query(
        `UPDATE domain_challenge SET state = 'INVALIDATED', invalidated_at = now(), invalidation_reason = 'AGENT_DEACTIVATED' WHERE challenge_id = $1`,
        [c],
      ),
      'check_violation',
    );
  });
});

describe('verification_attempt constraints (T014)', () => {
  it('allows only one QUEUED or RUNNING attempt per agent (FR-020)', async () => {
    const a = await insertPendingAgent(db.pool);
    const c = await insertChallenge(db.pool, a.agentId);
    await insertQueuedAttempt(db.pool, a.agentId, c);
    await expectViolation(
      insertQueuedAttempt(db.pool, a.agentId, c),
      'unique_violation',
      'verification_attempt_one_active_per_agent',
    );
  });

  it('accepts ATTEMPT_ABANDONED and keeps attempts when their challenge is deleted (SET NULL)', async () => {
    const a = await insertPendingAgent(db.pool);
    const c = await insertChallenge(db.pool, a.agentId);
    const attempt = await insertQueuedAttempt(db.pool, a.agentId, c);
    await db.pool.query(
      `UPDATE verification_attempt SET status = 'RUNNING', attempt_number = 1, started_at = now(),
         lease_expires_at = now() + interval '1 minute' WHERE attempt_id = $1`,
      [attempt],
    );
    await db.pool.query(
      `UPDATE verification_attempt SET status = 'ATTEMPT_ABANDONED', result_code = 'ATTEMPT_ABANDONED',
         finished_at = now(), lease_expires_at = NULL WHERE attempt_id = $1`,
      [attempt],
    );
    await db.pool.query(`UPDATE agent SET current_challenge_id = NULL WHERE agent_id = $1`, [
      a.agentId,
    ]);
    await db.pool.query(`DELETE FROM domain_challenge WHERE challenge_id = $1`, [c]);
    const { rows } = await db.pool.query(
      `SELECT status, challenge_id FROM verification_attempt WHERE attempt_id = $1`,
      [attempt],
    );
    expect(rows[0]).toEqual({ status: 'ATTEMPT_ABANDONED', challenge_id: null });
  });

  it('rejects inconsistent claim fields', async () => {
    const a = await insertPendingAgent(db.pool);
    const attempt = await insertQueuedAttempt(db.pool, a.agentId, null);
    await expectViolation(
      db.pool.query(`UPDATE verification_attempt SET status = 'RUNNING' WHERE attempt_id = $1`, [
        attempt,
      ]),
      'check_violation',
      'verification_attempt_claim_fields',
    );
  });
});

describe('lifecycle_event append-only audit trail (T015, FR-025)', () => {
  it('lets the application role insert and read but never update or delete', async () => {
    const a = await insertPendingAgent(db.pool);
    const eventId = uuidv7();
    await asAppRole(db.pool, async (client) => {
      await client.query(
        `INSERT INTO lifecycle_event (event_id, agent_id, event_type, actor_type, to_status, truth_label)
         VALUES ($1, $2, 'AGENT_REGISTERED', 'OWNER', 'PENDING_VERIFICATION', 'SIMULATED')`,
        [eventId, a.agentId],
      );
      const read = await client.query(
        `SELECT event_type FROM lifecycle_event WHERE event_id = $1`,
        [eventId],
      );
      expect(read.rows).toEqual([{ event_type: 'AGENT_REGISTERED' }]);
      await expectViolation(
        client.query(`UPDATE lifecycle_event SET actor_type = 'SYSTEM' WHERE event_id = $1`, [
          eventId,
        ]),
        'insufficient_privilege',
      );
      await expectViolation(
        client.query(`DELETE FROM lifecycle_event WHERE event_id = $1`, [eventId]),
        'insufficient_privilege',
      );
    });
  });

  it('has exactly the allowlisted columns and no free-form metadata', async () => {
    const { rows } = await db.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'lifecycle_event' ORDER BY column_name`,
    );
    expect(rows.map((r) => r.column_name)).toEqual([
      'actor_type',
      'agent_id',
      'attempt_id',
      'attempt_number',
      'attempt_status',
      'event_id',
      'event_type',
      'from_status',
      'occurred_at',
      'result_code',
      'to_status',
      'truth_label',
    ]);
  });

  it('accepts all four truth labels and rejects unknown event types', async () => {
    const a = await insertPendingAgent(db.pool);
    for (const label of ['LIVE', 'SIMULATED', 'EXPLORATORY', 'FUTURE']) {
      await db.pool.query(
        `INSERT INTO lifecycle_event (event_id, agent_id, event_type, actor_type, truth_label) VALUES ($1, $2, 'CHALLENGE_ISSUED', 'OWNER', $3)`,
        [uuidv7(), a.agentId, label],
      );
    }
    await expectViolation(
      db.pool.query(
        `INSERT INTO lifecycle_event (event_id, agent_id, event_type, actor_type, truth_label) VALUES ($1, $2, 'AGENT_SUSPENDED', 'OWNER', 'LIVE')`,
        [uuidv7(), a.agentId],
      ),
      'check_violation',
    );
  });

  it('does not let the application role delete agents or verification attempts', async () => {
    const a = await insertPendingAgent(db.pool);
    const attempt = await insertQueuedAttempt(db.pool, a.agentId, null);
    await asAppRole(db.pool, async (client) => {
      await expectViolation(
        client.query(`DELETE FROM verification_attempt WHERE attempt_id = $1`, [attempt]),
        'insufficient_privilege',
      );
      await expectViolation(
        client.query(`DELETE FROM agent WHERE agent_id = $1`, [a.agentId]),
        'insufficient_privilege',
      );
    });
  });
});

describe('idempotency and rate-limit constraints (T016, T017)', () => {
  it('enforces key length and digest size, and cascades replay secrets', async () => {
    const insert = (key: string, digest: Buffer) =>
      db.pool.query(
        `INSERT INTO idempotency_record (owner_issuer, owner_subject, operation, idempotency_key, request_digest, response_status, response_body, expires_at)
         VALUES ('i', 's', 'register', $1, $2, 201, '{}', now() + interval '1 day')`,
        [key, digest],
      );
    await expectViolation(insert('short', Buffer.alloc(32)), 'check_violation');
    await expectViolation(insert('k'.repeat(129), Buffer.alloc(32)), 'check_violation');
    await expectViolation(insert('valid-key-1', Buffer.alloc(16)), 'check_violation');
    await insert('valid-key-2', Buffer.alloc(32));
    const a = await insertPendingAgent(db.pool);
    await db.pool.query(
      `INSERT INTO idempotency_replay_secret (owner_issuer, owner_subject, operation, idempotency_key, agent_id, ciphertext, nonce, key_id, expires_at)
       VALUES ('i', 's', 'register', 'valid-key-2', $1, $2, $3, 'k1', now() + interval '1 day')`,
      [a.agentId, Buffer.alloc(40), Buffer.alloc(12)],
    );
    await db.pool.query(`DELETE FROM idempotency_record WHERE idempotency_key = 'valid-key-2'`);
    const left = await db.pool.query(
      `SELECT 1 FROM idempotency_replay_secret WHERE idempotency_key = 'valid-key-2'`,
    );
    expect(left.rowCount).toBe(0);
  });

  it('rejects negative rate-limit counts and duplicate windows', async () => {
    const w = new Date('2026-12-09T10:00:00Z');
    await db.pool.query(
      `INSERT INTO rate_limit_bucket (scope_key, window_start, count) VALUES ('p:1:x', $1, 1)`,
      [w],
    );
    await expectViolation(
      db.pool.query(
        `INSERT INTO rate_limit_bucket (scope_key, window_start, count) VALUES ('p:1:x', $1, 1)`,
        [w],
      ),
      'unique_violation',
    );
    await expectViolation(
      db.pool.query(
        `INSERT INTO rate_limit_bucket (scope_key, window_start, count) VALUES ('p:1:y', $1, -1)`,
        [w],
      ),
      'check_violation',
    );
  });
});
