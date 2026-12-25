// Retention of temporary Registry records (D-068). Each run deletes in small batches, so it never holds
// long locks, and can be repeated or run by several workers safely. Permanent history (agents, signing
// keys and their events, lifecycle events, verification attempts) is never touched.
import { purgeExpiredIdempotency } from '../api/idempotency.js';
import { pruneRateBuckets } from '../api/rateLimit.js';
import type { Queryable } from '../persistence/db.js';

const HOUR_MS = 60 * 60 * 1000;
/** The longest rate window is 24 hours. */
export const RATE_BUCKET_RETENTION_MS = 25 * HOUR_MS;
/** Registration challenges live 10 minutes; expired ones are kept a day for diagnosis. */
export const KEY_CHALLENGE_RETENTION_MS = 24 * HOUR_MS;

export interface RetentionResult {
  readonly rateBuckets: number;
  readonly idempotencyRecords: number;
  readonly replaySecrets: number;
  readonly keyChallenges: number;
}

export async function runRetention(
  client: Queryable,
  options: { readonly now?: Date; readonly batchSize?: number; readonly maxBatches?: number } = {},
): Promise<RetentionResult> {
  const { now = new Date(), batchSize = 1000, maxBatches = 20 } = options;
  const total = { rateBuckets: 0, idempotencyRecords: 0, replaySecrets: 0, keyChallenges: 0 };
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
    total.rateBuckets += rateBuckets;
    total.idempotencyRecords += idempotency.records;
    total.replaySecrets += idempotency.secrets;
    total.keyChallenges += keyChallenges;
    if (Math.max(rateBuckets, idempotency.records, idempotency.secrets, keyChallenges) < batchSize)
      break;
  }
  return total;
}
