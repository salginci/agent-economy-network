// SPDX-License-Identifier: Apache-2.0
// T030: PostgreSQL fixed-window rate limiter (FR-020, R-11, D-017).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProblemError } from '../../../src/api/problems.js';
import { DEFAULT_RATE_POLICIES, RateLimiter } from '../../../src/api/rateLimit.js';
import { Metrics } from '../../../src/observability/metrics.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';

let db: TestDatabase;

beforeAll(async () => {
  db = await startPostgres();
});

afterAll(async () => {
  await db?.stop();
});

/** A controllable clock aligned to the start of a 24-hour window. */
function clock(start = Date.UTC(2026, 11, 10, 0, 0, 0)) {
  let now = start;
  return { now: () => new Date(now), advance: (ms: number) => (now += ms) };
}

describe('RateLimiter', () => {
  it('uses the R-11 defaults', () => {
    expect(DEFAULT_RATE_POLICIES.registration_owner).toEqual([{ limit: 20, windowSeconds: 3600 }]);
    expect(DEFAULT_RATE_POLICIES.verification_requests_owner).toEqual([
      { limit: 60, windowSeconds: 3600 },
    ]);
    expect(DEFAULT_RATE_POLICIES.challenge_issuance_agent).toEqual([
      { limit: 3, windowSeconds: 3600 },
      { limit: 10, windowSeconds: 86_400 },
    ]);
    expect(DEFAULT_RATE_POLICIES.challenge_issuance_owner).toEqual([
      { limit: 30, windowSeconds: 3600 },
    ]);
  });

  it('allows up to the limit, then rejects with RATE_LIMITED and Retry-After', async () => {
    const c = clock();
    const metrics = new Metrics();
    const limiter = new RateLimiter({ now: c.now, metrics });
    for (let i = 0; i < 20; i++) {
      await expect(
        limiter.enforce(db.pool, 'registration_owner', 'owner-a'),
      ).resolves.toBeUndefined();
    }
    c.advance(600_000); // 10 minutes into the hour window
    const error = await limiter
      .enforce(db.pool, 'registration_owner', 'owner-a')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).code).toBe('RATE_LIMITED');
    expect((error as ProblemError).options.retryAfterSeconds).toBe(3000);
    expect(metrics.value('rate_limit_hits_total', { policy: 'registration_owner' })).toBe(1);
  });

  it('keeps subjects independent and resets in the next window', async () => {
    const c = clock(Date.UTC(2026, 11, 11, 0, 0, 0));
    const limiter = new RateLimiter({
      now: c.now,
      policies: { tiny: [{ limit: 2, windowSeconds: 60 }] },
    });
    expect((await limiter.consume(db.pool, 'tiny', 'x')).allowed).toBe(true);
    expect((await limiter.consume(db.pool, 'tiny', 'x')).allowed).toBe(true);
    expect((await limiter.consume(db.pool, 'tiny', 'x')).allowed).toBe(false);
    expect((await limiter.consume(db.pool, 'tiny', 'y')).allowed).toBe(true);
    c.advance(60_000);
    expect((await limiter.consume(db.pool, 'tiny', 'x')).allowed).toBe(true);
  });

  it('enforces every window of a multi-window policy (per-agent issuance 3/h and 10/24 h)', async () => {
    const c = clock(Date.UTC(2026, 11, 12, 0, 0, 0));
    const limiter = new RateLimiter({ now: c.now });
    const allowedPerHour: number[] = [];
    for (let hour = 0; hour < 5; hour++) {
      let allowed = 0;
      for (let i = 0; i < 4; i++)
        if ((await limiter.consume(db.pool, 'challenge_issuance_agent', 'agent-1')).allowed)
          allowed++;
      allowedPerHour.push(allowed);
      c.advance(3_600_000);
    }
    // 3 per hour until the 10-per-day window is used up. Rejected requests also count, so the daily
    // window fills after the third hour (4 + 4 + 4 counted).
    expect(allowedPerHour).toEqual([3, 3, 2, 0, 0]);
  });

  it('applies the public burst window (20 per 10 s) within the 60-per-minute limit', async () => {
    const c = clock(Date.UTC(2026, 11, 13, 0, 0, 0));
    const limiter = new RateLimiter({ now: c.now });
    let served = 0;
    for (let i = 0; i < 21; i++)
      if ((await limiter.consume(db.pool, 'public_read_ip', '203.0.113.9')).allowed) served++;
    expect(served).toBe(20);
    const rejected = await limiter.consume(db.pool, 'public_read_ip', '203.0.113.9');
    expect(rejected).toEqual({ allowed: false, retryAfterSeconds: 10 });
  });

  it('stores only hashed subjects, never raw IPs or principals', async () => {
    const limiter = new RateLimiter({ now: clock(Date.UTC(2026, 11, 14)).now });
    await limiter.consume(db.pool, 'public_read_ip', '198.51.100.77');
    await limiter.consume(db.pool, 'registration_owner', 'https://issuer.invalid|secret-subject');
    const { rows } = await db.pool.query<{ scope_key: string }>(
      `SELECT scope_key FROM rate_limit_bucket`,
    );
    const keys = rows.map((r) => r.scope_key).join(' ');
    expect(keys).not.toContain('198.51.100.77');
    expect(keys).not.toContain('secret-subject');
  });

  it('prunes windows older than the longest window plus grace', async () => {
    const c = clock(Date.UTC(2026, 11, 15));
    const limiter = new RateLimiter({ now: c.now });
    await limiter.consume(db.pool, 'registration_owner', 'old-owner');
    c.advance(3 * 86_400_000);
    expect(await limiter.prune(db.pool)).toBeGreaterThanOrEqual(1);
  });

  it('rejects unknown policies and invalid configuration', async () => {
    const limiter = new RateLimiter();
    await expect(limiter.consume(db.pool, 'unknown_policy', 'x')).rejects.toThrow();
    expect(() => new RateLimiter({ policies: { bad: [] } })).toThrow();
    expect(
      () => new RateLimiter({ policies: { bad_limit: [{ limit: 0, windowSeconds: 60 }] } }),
    ).toThrow();
  });
});
