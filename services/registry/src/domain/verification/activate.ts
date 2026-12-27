// SPDX-License-Identifier: Apache-2.0
// Atomic activation and attempt completion (T064; FR-015, FR-016, FR-019, FR-024, C-008, D-012;
// data-model.md Agent.status, Agent.activated_at, Agent.last_verified_at, Agent.ownership_truth_label,
// DomainChallenge.state, DomainChallenge.consumed_at).
// One transaction, lock order agent → attempt → challenge:
//   - the attempt must still be RUNNING (a reaped attempt is never activated);
//   - the agent must still be PENDING_VERIFICATION (deactivation always wins → AGENT_DEACTIVATED);
//   - the challenge must be the agent's current, OPEN, unexpired challenge for the checked origin
//     (otherwise CHALLENGE_INVALIDATED or CHALLENGE_EXPIRED);
//   - the partial unique index decides origin conflicts: a unique violation rolls back to a savepoint
//     and the attempt ends ORIGIN_CONFLICT with the challenge left OPEN (FR-020).
// On success: agent ACTIVE with the technical snapshot, challenge CONSUMED (single-use), skills
// rebuilt, attempt SUCCEEDED, AGENT_ACTIVATED event.
import type pg from 'pg';
import type { CardValidation } from '../../a2a/validateCard.js';
import { writeLifecycleEvent, type TruthLabel } from '../../observability/lifecycleEvents.js';
import { isUniqueViolation, withTransaction, type Queryable } from '../../persistence/db.js';
import type { ClaimedAttempt } from '../../worker/claim.js';

export type ActivationOutcome =
  | { readonly outcome: 'activated' }
  | { readonly outcome: 'failed'; readonly resultCode: string }
  /** The attempt was no longer RUNNING (for example reaped as ATTEMPT_ABANDONED); nothing changed. */
  | { readonly outcome: 'stale' };

type ValidCard = Extract<CardValidation, { ok: true }>;

async function markFailed(
  client: Queryable,
  claimed: ClaimedAttempt,
  resultCode: string,
  now: Date,
): Promise<void> {
  await client.query(
    `UPDATE verification_attempt SET status = 'FAILED', result_code = $2, finished_at = $3, lease_expires_at = NULL
      WHERE attempt_id = $1 AND status = 'RUNNING'`,
    [claimed.attemptId, resultCode, now],
  );
  await writeLifecycleEvent(client, {
    agentId: claimed.agentId,
    eventType: 'VERIFICATION_FAILED',
    actorType: 'SYSTEM',
    truthLabel: claimed.truthLabel,
    attemptId: claimed.attemptId,
    attemptNumber: claimed.attemptNumber,
    attemptStatus: 'FAILED',
    resultCode,
  });
}

/** Ends a RUNNING attempt as FAILED with a bounded code. Returns false if it was no longer RUNNING. */
export async function failAttempt(
  pool: pg.Pool,
  claimed: ClaimedAttempt,
  resultCode: string,
  now = new Date(),
): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const { rows } = await client.query<{ status: string }>(
      `SELECT status FROM verification_attempt WHERE attempt_id = $1 FOR UPDATE`,
      [claimed.attemptId],
    );
    if (rows[0]?.status !== 'RUNNING') return false;
    await markFailed(client, claimed, resultCode, now);
    return true;
  });
}

export async function activateAttempt(
  pool: pg.Pool,
  claimed: ClaimedAttempt,
  card: ValidCard,
  now = new Date(),
): Promise<ActivationOutcome> {
  return withTransaction(pool, async (client) => {
    const { rows: agents } = await client.query<{
      status: string;
      canonical_origin: string;
      current_challenge_id: string | null;
    }>(
      `SELECT status, canonical_origin, current_challenge_id FROM agent WHERE agent_id = $1 FOR NO KEY UPDATE`,
      [claimed.agentId],
    );
    const { rows: attempts } = await client.query<{ status: string }>(
      `SELECT status FROM verification_attempt WHERE attempt_id = $1 FOR UPDATE`,
      [claimed.attemptId],
    );
    if (attempts[0]?.status !== 'RUNNING') return { outcome: 'stale' };
    const agent = agents[0];
    if (agent === undefined || agent.status === 'DEACTIVATED') {
      await markFailed(client, claimed, 'AGENT_DEACTIVATED', now);
      return { outcome: 'failed', resultCode: 'AGENT_DEACTIVATED' };
    }
    const { rows: challenges } = await client.query<{
      state: string;
      expires_at: Date;
      invalidation_reason: string | null;
    }>(
      `SELECT state, expires_at, invalidation_reason FROM domain_challenge WHERE challenge_id = $1 FOR UPDATE`,
      [claimed.challengeId],
    );
    const challenge = challenges[0];
    let failure: string | null = null;
    if (
      agent.status !== 'PENDING_VERIFICATION' ||
      challenge === undefined ||
      agent.current_challenge_id !== claimed.challengeId ||
      agent.canonical_origin !== claimed.canonicalOrigin
    ) {
      failure = 'CHALLENGE_INVALIDATED';
    } else if (challenge.state !== 'OPEN') {
      failure =
        challenge.invalidation_reason === 'EXPIRED' ? 'CHALLENGE_EXPIRED' : 'CHALLENGE_INVALIDATED';
    } else if (challenge.expires_at <= now) {
      failure = 'CHALLENGE_EXPIRED';
    }
    if (failure !== null) {
      await markFailed(client, claimed, failure, now);
      return { outcome: 'failed', resultCode: failure };
    }

    const truthLabel: TruthLabel = claimed.truthLabel;
    await client.query('SAVEPOINT activate_agent');
    try {
      await client.query(
        `UPDATE agent
            SET status = 'ACTIVE', card_snapshot = $2::jsonb, card_digest = $3, a2a_protocol_version = $4,
                ownership_truth_label = $5, activated_at = $6, last_verified_at = $6, updated_at = $6
          WHERE agent_id = $1`,
        [
          claimed.agentId,
          JSON.stringify(card.snapshot),
          card.digest,
          card.protocolVersion,
          truthLabel,
          now,
        ],
      );
    } catch (error) {
      if (!isUniqueViolation(error, 'agent_active_origin_unique')) throw error;
      await client.query('ROLLBACK TO SAVEPOINT activate_agent');
      await markFailed(client, claimed, 'ORIGIN_CONFLICT', now);
      return { outcome: 'failed', resultCode: 'ORIGIN_CONFLICT' };
    }
    await client.query('RELEASE SAVEPOINT activate_agent');

    await client.query(`DELETE FROM agent_skill WHERE agent_id = $1`, [claimed.agentId]);
    for (const skill of card.skills) {
      await client.query(`INSERT INTO agent_skill (agent_id, skill_id, tags) VALUES ($1, $2, $3)`, [
        claimed.agentId,
        skill.skillId,
        skill.tags,
      ]);
    }
    await client.query(
      `UPDATE domain_challenge SET state = 'CONSUMED', consumed_at = $2 WHERE challenge_id = $1`,
      [claimed.challengeId, now],
    );
    await client.query(
      `UPDATE verification_attempt SET status = 'SUCCEEDED', result_code = 'SUCCEEDED_ACTIVATED', finished_at = $2,
              lease_expires_at = NULL WHERE attempt_id = $1`,
      [claimed.attemptId, now],
    );
    await writeLifecycleEvent(client, {
      agentId: claimed.agentId,
      eventType: 'AGENT_ACTIVATED',
      actorType: 'SYSTEM',
      truthLabel,
      fromStatus: 'PENDING_VERIFICATION',
      toStatus: 'ACTIVE',
      attemptId: claimed.attemptId,
      attemptNumber: claimed.attemptNumber,
      attemptStatus: 'SUCCEEDED',
      resultCode: 'SUCCEEDED_ACTIVATED',
    });
    return { outcome: 'activated' };
  });
}
