// SPDX-License-Identifier: Apache-2.0
// DNS TXT challenge issuance (T042; FR-016, R-07; data-model.md DomainChallenge.dns_record_name,
// DomainChallenge.value_hash, DomainChallenge.expires_at, DomainChallenge.attempts_started,
// DomainChallenge.state, DomainChallenge.truth_label, DomainChallenge.bound_origin).
// The plaintext value is returned to the caller exactly once and is never stored or logged; only its
// SHA-256 digest is persisted.
import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from '../../persistence/db.js';
import { uuidv7 } from '../ids.js';

export const CHALLENGE_TTL_MS = 60 * 60 * 1000;
export const MAX_ATTEMPTS_PER_CHALLENGE = 5;
export const CHALLENGE_RECORD_PREFIX = '_aen-verification.';
export const CHALLENGE_VALUE_PREFIX = 'aen-verification=';

export type ChallengeTruthLabel = 'LIVE' | 'SIMULATED';
export type SupersedeReason = 'SUPERSEDED' | 'ORIGIN_CHANGED';

export interface IssueChallengeInput {
  readonly agentId: string;
  readonly canonicalOrigin: string;
  /** Lowercase ASCII host of the canonical origin. */
  readonly host: string;
  readonly truthLabel: ChallengeTruthLabel;
  /** Reason recorded on the previous OPEN challenge, if one exists. */
  readonly supersedeReason?: SupersedeReason;
  readonly now?: Date;
}

export interface IssuedChallenge {
  readonly challengeId: string;
  readonly recordName: string;
  /** Plaintext TXT value. Returned once; never persisted or logged. */
  readonly recordValue: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
  readonly attemptsRemaining: number;
  readonly truthLabel: ChallengeTruthLabel;
  /** Whether a previous OPEN challenge was invalidated. */
  readonly supersededPrevious: boolean;
}

export function hashChallengeValue(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function challengeRecordName(host: string): string {
  return `${CHALLENGE_RECORD_PREFIX}${host}`;
}

/** Issues a new OPEN challenge inside the caller's transaction (the agent row must exist). */
export async function issueChallenge(
  client: Queryable,
  input: IssueChallengeInput,
): Promise<IssuedChallenge> {
  const issuedAt = input.now ?? new Date();
  const expiresAt = new Date(issuedAt.getTime() + CHALLENGE_TTL_MS);
  const challengeId = uuidv7();
  const recordName = challengeRecordName(input.host);
  const recordValue = CHALLENGE_VALUE_PREFIX + randomBytes(32).toString('base64url');

  const superseded = await client.query(
    `UPDATE domain_challenge
        SET state = 'INVALIDATED', invalidation_reason = $2, invalidated_at = $3
      WHERE agent_id = $1 AND state = 'OPEN'`,
    [input.agentId, input.supersedeReason ?? 'SUPERSEDED', issuedAt],
  );
  await client.query(
    `INSERT INTO domain_challenge
       (challenge_id, agent_id, bound_origin, dns_record_name, value_hash, issued_at, expires_at,
        attempts_started, state, truth_label)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'OPEN', $8)`,
    [
      challengeId,
      input.agentId,
      input.canonicalOrigin,
      recordName,
      hashChallengeValue(recordValue),
      issuedAt,
      expiresAt,
      input.truthLabel,
    ],
  );
  await client.query(
    `UPDATE agent SET current_challenge_id = $2, updated_at = $3 WHERE agent_id = $1`,
    [input.agentId, challengeId, issuedAt],
  );
  return {
    challengeId,
    recordName,
    recordValue,
    issuedAt,
    expiresAt,
    attemptsRemaining: MAX_ATTEMPTS_PER_CHALLENGE,
    truthLabel: input.truthLabel,
    supersededPrevious: (superseded.rowCount ?? 0) > 0,
  };
}
