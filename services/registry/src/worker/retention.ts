// SPDX-License-Identifier: Apache-2.0
// Retention of temporary Registry records (D-068). Each run deletes in small batches, so it never holds
// long locks, and can be repeated or run by several workers safely. Permanent history (agents, signing
// keys and their events, lifecycle events, verification attempts) is never touched.
// Of domain challenges, only replaced ones go; an agent's current challenge is always kept (D-069).
import { purgeExpiredIdempotency } from '../api/idempotency.js';
import { pruneRateBuckets } from '../api/rateLimit.js';
import type { Queryable } from '../persistence/db.js';

const HOUR_MS = 60 * 60 * 1000;
/** The longest rate window is 24 hours. */
export const RATE_BUCKET_RETENTION_MS = 25 * HOUR_MS;
/** Registration challenges live 10 minutes; expired ones are kept a day for diagnosis. */
export const KEY_CHALLENGE_RETENTION_MS = 24 * HOUR_MS;

/** A replaced domain challenge is never read again; it is kept a week for diagnosis. */
export const REPLACED_CHALLENGE_RETENTION_MS = 7 * 24 * HOUR_MS;

export interface RetentionResult {
  readonly rateBuckets: number;
  readonly idempotencyRecords: number;
  readonly replaySecrets: number;
  readonly keyChallenges: number;
  readonly domainChallenges: number;
}

export async function runRetention(
  client: Queryable,
  options: { readonly now?: Date; readonly batchSize?: number; readonly maxBatches?: number } = {},
): Promise<RetentionResult> {
  const { now = new Date(), batchSize = 1000, maxBatches = 20 } = options;
  const total = {
    rateBuckets: 0,
    idempotencyRecords: 0,
    replaySecrets: 0,
    keyChallenges: 0,
    domainChallenges: 0,
  };
  for (let batch = 0; batch < maxBatches; batch++) {
    const rateBuckets = await pruneRateBuckets(
      client,
      new Date(now.getTime() - RATE_BUCKET_RETENTION_MS),
      batchSize,
    );
    const idempotency = await purgeExpiredIdempotency(client, now, batchSize);
    const challenges = await client.query(
      `DELETE FROM agent_key_challenge WHERE ctid = ANY(ARRAY(
         SELECT ctid FROM agent_key_challenge WHERE expires_at < $1 LIMIT $2))`,
      [new Date(now.getTime() - KEY_CHALLENGE_RETENTION_MS), batchSize],
    );
    const keyChallenges = challenges.rowCount ?? 0;
    const replaced = await client.query(
      `DELETE FROM domain_challenge WHERE ctid = ANY(ARRAY(
         SELECT c.ctid FROM domain_challenge c
          WHERE c.state = 'INVALIDATED' AND c.invalidated_at < $1
            AND NOT EXISTS (SELECT 1 FROM agent a WHERE a.current_challenge_id = c.challenge_id)
          LIMIT $2))`,
      [new Date(now.getTime() - REPLACED_CHALLENGE_RETENTION_MS), batchSize],
    );
    const domainChallenges = replaced.rowCount ?? 0;
    total.domainChallenges += domainChallenges;
    total.rateBuckets += rateBuckets;
    total.idempotencyRecords += idempotency.records;
    total.replaySecrets += idempotency.secrets;
    total.keyChallenges += keyChallenges;
    const largest = Math.max(
      rateBuckets,
      idempotency.records,
      idempotency.secrets,
      keyChallenges,
      domainChallenges,
    );
    if (largest < batchSize) break;
  }
  return total;
}
