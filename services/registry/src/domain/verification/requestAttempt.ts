// SPDX-License-Identifier: Apache-2.0
// Verification request service (T061; FR-018, FR-020, C-009, C-013, R-11).
// Order (plan.md §2.2 and §5):
//   1. Owner-scoped lookup → the same 404 for unknown and non-owned agents.
//   2. Per-owner verification-request limit (60/h). Counted in its own statement, so every request
//      counts, including duplicates that return an existing attempt and requests rejected with 409.
//   3. One transaction holding the agent row lock:
//        DEACTIVATED → 409 AGENT_DEACTIVATED; ACTIVE → 409 AGENT_NOT_PENDING;
//        existing QUEUED/RUNNING attempt → 200 with that attempt (no new job, not counted);
//        current challenge not OPEN or expired → 409 CHALLENGE_EXPIRED;
//        attempts_started = 5 → 409 CHALLENGE_ATTEMPTS_EXHAUSTED;
//        otherwise insert a QUEUED attempt → 202. Accepting does NOT count toward the 5-attempt
//        limit; the worker's claim does (C-009).
import type pg from 'pg';
import type { Principal } from '../../auth/principal.js';
import { ProblemError } from '../../api/problems.js';
import type { RateLimiter } from '../../api/rateLimit.js';
import { writeLifecycleEvent, type TruthLabel } from '../../observability/lifecycleEvents.js';
import { withTransaction } from '../../persistence/db.js';
import { MAX_ATTEMPTS_PER_CHALLENGE } from '../challenges/issue.js';
import { uuidv7 } from '../ids.js';
import { findOwnedAgent } from '../agents/ownedAgent.js';
import {
  ATTEMPT_COLUMNS,
  toAttemptView,
  type AttemptRow,
  type AttemptView,
} from './attemptView.js';

export interface VerificationRequestDependencies {
  readonly pool: pg.Pool;
  readonly rateLimiter: RateLimiter;
  readonly now?: () => Date;
}

export interface VerificationRequestResult {
  readonly status: 200 | 202;
  readonly attempt: AttemptView;
}

export async function requestVerification(
  deps: VerificationRequestDependencies,
  principal: Principal,
  rawAgentId: unknown,
): Promise<VerificationRequestResult> {
  const now = deps.now ?? (() => new Date());
  // 1. Ownership first; nothing about the agent is revealed to non-owners.
  const owned = await findOwnedAgent(deps.pool, rawAgentId, principal);
  if (owned === null) throw new ProblemError('NOT_FOUND');

  // 2. Per-owner limit, counted for every request from here on.
  await deps.rateLimiter.enforce(
    deps.pool,
    'verification_requests_owner',
    JSON.stringify([principal.issuer, principal.subject]),
  );

  return withTransaction(deps.pool, async (client) => {
    const { rows: agents } = await client.query<{
      status: string;
      canonical_origin: string;
      current_challenge_id: string | null;
    }>(
      `SELECT status, canonical_origin, current_challenge_id FROM agent WHERE agent_id = $1 FOR NO KEY UPDATE`,
      [owned.agent_id],
    );
    const agent = agents[0];
    if (agent === undefined) throw new ProblemError('NOT_FOUND');
    if (agent.status === 'DEACTIVATED') throw new ProblemError('AGENT_DEACTIVATED');
    if (agent.status === 'ACTIVE') throw new ProblemError('AGENT_NOT_PENDING');

    const { rows: active } = await client.query<AttemptRow>(
      `SELECT ${ATTEMPT_COLUMNS} FROM verification_attempt WHERE agent_id = $1 AND status IN ('QUEUED','RUNNING')`,
      [owned.agent_id],
    );
    if (active[0]) return { status: 200, attempt: toAttemptView(active[0]) };

    const { rows: challenges } = await client.query<{
      challenge_id: string;
      state: string;
      expires_at: Date;
      attempts_started: number;
      truth_label: TruthLabel;
    }>(
      `SELECT challenge_id, state, expires_at, attempts_started, truth_label FROM domain_challenge WHERE challenge_id = $1`,
      [agent.current_challenge_id],
    );
    const challenge = challenges[0];
    if (challenge === undefined || challenge.state !== 'OPEN' || challenge.expires_at <= now()) {
      throw new ProblemError('CHALLENGE_EXPIRED');
    }
    if (challenge.attempts_started >= MAX_ATTEMPTS_PER_CHALLENGE)
      throw new ProblemError('CHALLENGE_ATTEMPTS_EXHAUSTED');

    const attemptId = uuidv7();
    const { rows: inserted } = await client.query<AttemptRow>(
      `INSERT INTO verification_attempt (attempt_id, agent_id, challenge_id, checked_origin, status, truth_label, queued_at)
       VALUES ($1, $2, $3, $4, 'QUEUED', $5, $6)
       RETURNING ${ATTEMPT_COLUMNS}`,
      [
        attemptId,
        owned.agent_id,
        challenge.challenge_id,
        agent.canonical_origin,
        challenge.truth_label,
        now(),
      ],
    );
    await writeLifecycleEvent(client, {
      agentId: owned.agent_id,
      eventType: 'VERIFICATION_REQUESTED',
      actorType: 'OWNER',
      truthLabel: challenge.truth_label,
      attemptId,
      attemptStatus: 'QUEUED',
    });
    const row = inserted[0];
    if (row === undefined) throw new Error('attempt insert returned no row');
    return { status: 202, attempt: toAttemptView(row) };
  });
}

export async function getOwnedAttempt(
  pool: pg.Pool,
  principal: Principal,
  rawAgentId: unknown,
  rawAttemptId: unknown,
): Promise<AttemptView> {
  const owned = await findOwnedAgent(pool, rawAgentId, principal);
  if (owned === null || typeof rawAttemptId !== 'string' || !/^[0-9a-f-]{36}$/.test(rawAttemptId)) {
    throw new ProblemError('NOT_FOUND');
  }
  const { rows } = await pool.query<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM verification_attempt WHERE agent_id = $1 AND attempt_id = $2`,
    [owned.agent_id, rawAttemptId],
  );
  if (!rows[0]) throw new ProblemError('NOT_FOUND');
  return toAttemptView(rows[0]);
}
