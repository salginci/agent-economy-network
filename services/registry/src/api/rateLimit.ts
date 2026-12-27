// SPDX-License-Identifier: Apache-2.0
// PostgreSQL fixed-window rate limiter (T030; FR-020, R-11, D-017; data-model.md §1.8).
// Default limits are the R-11 demo defaults and can be overridden per policy. Subjects (owner
// principal, agent ID, client IP) are stored only as SHA-256 hashes inside `scope_key`.
// Every request is counted, including ones that are rejected.
import { createHash } from 'node:crypto';
import type { Metrics } from '../observability/metrics.js';
import type { Queryable } from '../persistence/db.js';
import { ProblemError } from './problems.js';

export interface RateWindow {
  readonly limit: number;
  readonly windowSeconds: number;
}

export type RatePolicies = Readonly<Record<string, readonly RateWindow[]>>;

/**
 * R-11 initial demo defaults (configurable). `public_read_ip` is two independent fixed windows,
 * 60 per 60 s and 20 per 10 s (D-022). It is a fixed-window counter, not a token bucket.
 */
export const DEFAULT_RATE_POLICIES = {
  registration_owner: [{ limit: 20, windowSeconds: 3600 }],
  challenge_issuance_agent: [
    { limit: 3, windowSeconds: 3600 },
    { limit: 10, windowSeconds: 86_400 },
  ],
  challenge_issuance_owner: [{ limit: 30, windowSeconds: 3600 }],
  verification_requests_owner: [{ limit: 60, windowSeconds: 3600 }],
  key_challenge_owner: [{ limit: 30, windowSeconds: 3600 }],
  // Separate from discovery (H-07; D-055 specification §10.4).
  key_resolution_ip: [
    { limit: 300, windowSeconds: 10 },
    { limit: 1800, windowSeconds: 60 },
  ],
  public_read_ip: [
    { limit: 20, windowSeconds: 10 },
    { limit: 60, windowSeconds: 60 },
  ],
} as const satisfies RatePolicies;

export type DefaultPolicyName = keyof typeof DEFAULT_RATE_POLICIES;

export interface RateDecision {
  readonly allowed: boolean;
  /** Seconds until every exceeded window resets; 0 when allowed. */
  readonly retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  readonly policies?: RatePolicies;
  readonly metrics?: Metrics;
  readonly now?: () => Date;
}

export function hashSubject(subject: string): string {
  return createHash('sha256').update(subject, 'utf8').digest('hex').slice(0, 40);
}

/** Deletes at most `limit` buckets whose window started before `cutoff`. */
export async function pruneRateBuckets(
  client: Queryable,
  cutoff: Date,
  limit: number | null = null,
): Promise<number> {
  const result = await client.query(
    `DELETE FROM rate_limit_bucket WHERE ctid = ANY(ARRAY(
       SELECT ctid FROM rate_limit_bucket WHERE window_start < $1 LIMIT $2))`,
    [cutoff, limit],
  );
  return result.rowCount ?? 0;
}

export class RateLimiter {
  private readonly policies: RatePolicies;
  private readonly metrics: Metrics | undefined;
  private readonly now: () => Date;

  public constructor(options: RateLimiterOptions = {}) {
    this.policies = { ...DEFAULT_RATE_POLICIES, ...options.policies };
    for (const [name, windows] of Object.entries(this.policies)) {
      if (!/^[a-z][a-z0-9_]{1,60}$/.test(name)) throw new Error(`Invalid policy name: ${name}`);
      if (windows.length === 0) throw new Error(`Policy ${name} has no windows`);
      for (const w of windows) {
        if (!Number.isInteger(w.limit) || w.limit < 1) throw new Error(`Invalid limit in ${name}`);
        if (!Number.isInteger(w.windowSeconds) || w.windowSeconds < 1)
          throw new Error(`Invalid window in ${name}`);
      }
    }
    this.metrics = options.metrics;
    this.now = options.now ?? (() => new Date());
  }

  /** Counts one request against every window of `policy` and reports whether it is allowed. */
  public async consume(client: Queryable, policy: string, subject: string): Promise<RateDecision> {
    const windows = this.policies[policy];
    if (windows === undefined) throw new Error(`Unknown rate-limit policy: ${policy}`);
    const nowMs = this.now().getTime();
    const subjectHash = hashSubject(subject);
    let retryAfterSeconds = 0;
    for (const w of windows) {
      const windowMs = w.windowSeconds * 1000;
      const windowStart = new Date(Math.floor(nowMs / windowMs) * windowMs);
      const { rows } = await client.query<{ count: number }>(
        `INSERT INTO rate_limit_bucket (scope_key, window_start, count)
         VALUES ($1, $2, 1)
         ON CONFLICT (scope_key, window_start) DO UPDATE SET count = rate_limit_bucket.count + 1
         RETURNING count`,
        [`${policy}:${w.windowSeconds}:${subjectHash}`, windowStart],
      );
      if ((rows[0]?.count ?? 0) > w.limit) {
        const resetMs = windowStart.getTime() + windowMs - nowMs;
        retryAfterSeconds = Math.max(retryAfterSeconds, Math.max(1, Math.ceil(resetMs / 1000)));
      }
    }
    const allowed = retryAfterSeconds === 0;
    if (!allowed) this.metrics?.recordRateLimitHit(policy);
    return { allowed, retryAfterSeconds };
  }

  /** Like `consume`, but throws a 429 RATE_LIMITED problem (with Retry-After) when not allowed. */
  public async enforce(client: Queryable, policy: string, subject: string): Promise<void> {
    const decision = await this.consume(client, policy, subject);
    if (!decision.allowed) {
      throw new ProblemError('RATE_LIMITED', { retryAfterSeconds: decision.retryAfterSeconds });
    }
  }

  /** Deletes buckets whose window ended more than `graceSeconds` ago (longest window is 24 h). */
  public async prune(client: Queryable, graceSeconds = 86_400): Promise<number> {
    const cutoff = new Date(this.now().getTime() - (86_400 + graceSeconds) * 1000);
    return pruneRateBuckets(client, cutoff);
  }
}
