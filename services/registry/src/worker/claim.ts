// SPDX-License-Identifier: Apache-2.0
// Worker claim transaction (T063; FR-020, C-009; data-model.md DomainChallenge.attempts_started,
// VerificationAttempt.attempt_number, VerificationAttempt.started_at,
// VerificationAttempt.lease_expires_at).
// Lock order everywhere is agent → attempt → challenge, and agent/attempt rows are taken with
// SKIP LOCKED, so the claim never waits on (or deadlocks with) owner operations.
// - Valid claim: QUEUED → RUNNING, attempts_started + 1, attempt_number assigned, lease set,
//   VERIFICATION_STARTED event. The attempt now counts toward the five-attempt limit.
// - Invalid at claim time: FAILED (AGENT_DEACTIVATED / CHALLENGE_INVALIDATED / CHALLENGE_EXPIRED),
//   not counted, no outbound request.
import type pg from 'pg';
import type { OriginKind } from '../domain/origin/normalize.js';
import { MAX_ATTEMPTS_PER_CHALLENGE } from '../domain/challenges/issue.js';
import { writeLifecycleEvent, type TruthLabel } from '../observability/lifecycleEvents.js';
import { withTransaction } from '../persistence/db.js';

export interface ClaimedAttempt {
  readonly kind: 'claimed';
  readonly attemptId: string;
  readonly agentId: string;
  readonly attemptNumber: number;
  readonly challengeId: string;
  readonly recordName: string;
  readonly valueHash: Buffer;
  readonly truthLabel: TruthLabel;
  readonly canonicalOrigin: string;
  readonly originKind: OriginKind;
  readonly host: string;
  readonly port: string;
}

export interface PreClaimFailure {
  readonly kind: 'failed';
  readonly attemptId: string;
  readonly agentId: string;
  readonly resultCode: 'AGENT_DEACTIVATED' | 'CHALLENGE_INVALIDATED' | 'CHALLENGE_EXPIRED';
}

export type ClaimResult = ClaimedAttempt | PreClaimFailure | null;

/** Hostname of a canonical origin (`https://host` or `http://localhost:port`). */
export function originHost(canonicalOrigin: string | null): string {
  if (canonicalOrigin === null) return '';
  return /^https?:\/\/([^:/]+)/.exec(canonicalOrigin)?.[1]?.toLowerCase() ?? '';
}

export interface ClaimOptions {
  /** Hostnames with an attempt already running in this worker (per-hostname limit of 1). */
  readonly busyHosts: readonly string[];
  readonly leaseMs: number;
  readonly now?: Date;
}

export async function claimNextAttempt(pool: pg.Pool, options: ClaimOptions): Promise<ClaimResult> {
  const now = options.now ?? new Date();
  return withTransaction(pool, async (client) => {
    const { rows: candidates } = await client.query<{ attempt_id: string; agent_id: string }>(
      `SELECT attempt_id, agent_id FROM verification_attempt
        WHERE status = 'QUEUED'
          AND NOT (COALESCE(lower(substring(checked_origin from '^https?://([^:/]+)')), '') = ANY($1::text[]))
        ORDER BY queued_at, attempt_id
        LIMIT 20`,
      [options.busyHosts],
    );
    for (const candidate of candidates) {
      const { rows: agents } = await client.query<{
        status: string;
        canonical_origin: string;
        origin_kind: OriginKind | null;
        current_challenge_id: string | null;
      }>(
        `SELECT status, canonical_origin, origin_kind, current_challenge_id FROM agent WHERE agent_id = $1 FOR NO KEY UPDATE SKIP LOCKED`,
        [candidate.agent_id],
      );
      const agent = agents[0];
      if (agent === undefined) continue; // locked by an owner operation: try the next candidate
      const { rows: attempts } = await client.query<{
        challenge_id: string | null;
        checked_origin: string | null;
      }>(
        `SELECT challenge_id, checked_origin FROM verification_attempt
          WHERE attempt_id = $1 AND status = 'QUEUED' FOR UPDATE SKIP LOCKED`,
        [candidate.attempt_id],
      );
      const attempt = attempts[0];
      if (attempt === undefined) continue;
      const { rows: challenges } = await client.query<{
        state: string;
        invalidation_reason: string | null;
        expires_at: Date;
        attempts_started: number;
        dns_record_name: string;
        value_hash: Buffer;
        truth_label: TruthLabel;
      }>(
        `SELECT state, invalidation_reason, expires_at, attempts_started, dns_record_name, value_hash, truth_label
           FROM domain_challenge WHERE challenge_id = $1 FOR UPDATE`,
        [attempt.challenge_id],
      );
      const challenge = challenges[0];

      let failure: PreClaimFailure['resultCode'] | null = null;
      if (agent.status === 'DEACTIVATED') failure = 'AGENT_DEACTIVATED';
      else if (
        agent.status !== 'PENDING_VERIFICATION' ||
        challenge === undefined ||
        attempt.challenge_id !== agent.current_challenge_id ||
        attempt.checked_origin !== agent.canonical_origin ||
        challenge.attempts_started >= MAX_ATTEMPTS_PER_CHALLENGE
      ) {
        failure =
          challenge?.invalidation_reason === 'EXPIRED'
            ? 'CHALLENGE_EXPIRED'
            : 'CHALLENGE_INVALIDATED';
      } else if (challenge.state !== 'OPEN') {
        failure =
          challenge.invalidation_reason === 'EXPIRED'
            ? 'CHALLENGE_EXPIRED'
            : 'CHALLENGE_INVALIDATED';
      } else if (challenge.expires_at <= now) failure = 'CHALLENGE_EXPIRED';

      const truthLabel: TruthLabel = challenge?.truth_label ?? 'LIVE';
      if (failure !== null) {
        await client.query(
          `UPDATE verification_attempt SET status = 'FAILED', result_code = $2, finished_at = $3 WHERE attempt_id = $1`,
          [candidate.attempt_id, failure, now],
        );
        await writeLifecycleEvent(client, {
          agentId: candidate.agent_id,
          eventType: 'VERIFICATION_FAILED',
          actorType: 'SYSTEM',
          truthLabel,
          attemptId: candidate.attempt_id,
          attemptStatus: 'FAILED',
          resultCode: failure,
        });
        return {
          kind: 'failed',
          attemptId: candidate.attempt_id,
          agentId: candidate.agent_id,
          resultCode: failure,
        };
      }

      if (challenge === undefined) continue; // unreachable: covered by the checks above
      // Counted claim (C-009): attempts_started + 1 and attempt_number in the same transaction.
      const { rows: counted } = await client.query<{ attempts_started: number }>(
        `UPDATE domain_challenge SET attempts_started = attempts_started + 1 WHERE challenge_id = $1 RETURNING attempts_started`,
        [attempt.challenge_id],
      );
      const attemptNumber = counted[0]?.attempts_started ?? 0;
      await client.query(
        `UPDATE verification_attempt
            SET status = 'RUNNING', attempt_number = $2, started_at = $3, lease_expires_at = $4
          WHERE attempt_id = $1`,
        [candidate.attempt_id, attemptNumber, now, new Date(now.getTime() + options.leaseMs)],
      );
      await writeLifecycleEvent(client, {
        agentId: candidate.agent_id,
        eventType: 'VERIFICATION_STARTED',
        actorType: 'SYSTEM',
        truthLabel,
        attemptId: candidate.attempt_id,
        attemptNumber,
        attemptStatus: 'RUNNING',
      });
      const url = new URL(agent.canonical_origin);
      return {
        kind: 'claimed',
        attemptId: candidate.attempt_id,
        agentId: candidate.agent_id,
        attemptNumber,
        challengeId: attempt.challenge_id as string,
        recordName: challenge.dns_record_name,
        valueHash: challenge.value_hash,
        truthLabel,
        canonicalOrigin: agent.canonical_origin,
        originKind: agent.origin_kind ?? 'PRODUCTION',
        host: url.hostname,
        port: url.port,
      };
    }
    return null;
  });
}
