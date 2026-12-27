// SPDX-License-Identifier: Apache-2.0
// T029: idempotency service against PostgreSQL 18 (FR-014, D-017).
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  IdempotencyService,
  computeRequestDigest,
  parseIdempotencyKey,
  type IdempotencyScope,
} from '../../../src/api/idempotency.js';
import { ProblemError } from '../../../src/api/problems.js';
import { createReplaySecretCipher } from '../../../src/crypto/replaySecret.js';
import { withTransaction } from '../../../src/persistence/db.js';
import { insertPendingAgent } from '../../support/fixtures.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';

let db: TestDatabase;
const cipher = createReplaySecretCipher({
  activeKeyId: 'k1',
  keys: new Map([['k1', randomBytes(32)]]),
});
const CHALLENGE = 'aen-verification=PlaintextChallengeValueForReplay0001';

beforeAll(async () => {
  db = await startPostgres();
});

afterAll(async () => {
  await db?.stop();
});

const scope = (key: string): IdempotencyScope => ({
  ownerIssuer: 'https://issuer.aen-test.invalid',
  ownerSubject: 'owner-1',
  operation: 'register',
  idempotencyKey: key,
});

describe('parseIdempotencyKey', () => {
  it('requires 8 to 128 visible ASCII characters', () => {
    expect(parseIdempotencyKey('abcdefgh')).toBe('abcdefgh');
    expect(parseIdempotencyKey('k'.repeat(128))).toHaveLength(128);
    for (const bad of [
      undefined,
      '',
      'short',
      'k'.repeat(129),
      'has space1',
      'tab\tkey123',
      'ünïcödé-key',
    ]) {
      expect(() => parseIdempotencyKey(bad)).toThrow(ProblemError);
    }
  });
});

describe('computeRequestDigest', () => {
  it('ignores key order and differs for different requests', () => {
    const a = computeRequestDigest('post', '/v1/agents', { origin: 'https://a.test', x: 1 });
    const b = computeRequestDigest('POST', '/v1/agents', { x: 1, origin: 'https://a.test' });
    expect(a.equals(b)).toBe(true);
    expect(a.equals(computeRequestDigest('POST', '/v1/agents', { origin: 'https://b.test' }))).toBe(
      false,
    );
    expect(
      a.equals(computeRequestDigest('POST', '/v1/other', { origin: 'https://a.test', x: 1 })),
    ).toBe(false);
  });
});

describe('IdempotencyService', () => {
  const service = new IdempotencyService({ cipher });

  it('replays an exact repeat, re-attaching the encrypted secret, and stores no plaintext', async () => {
    const agent = await insertPendingAgent(db.pool);
    const s = scope('replay-key-0001');
    const digest = computeRequestDigest('POST', '/v1/agents', { origin: agent.origin });
    await withTransaction(db.pool, async (c) => {
      expect(await service.begin(c, s, digest)).toEqual({ kind: 'new' });
      await service.complete(c, s, digest, {
        status: 201,
        body: { agent: { agentId: agent.agentId } },
        agentId: agent.agentId,
        secret: CHALLENGE,
      });
    });
    const replay = await withTransaction(db.pool, (c) => service.begin(c, s, digest));
    expect(replay).toEqual({
      kind: 'replay',
      status: 201,
      body: { agent: { agentId: agent.agentId } },
      agentId: agent.agentId,
      secret: CHALLENGE,
    });
    const dump = await db.pool.query(
      `SELECT r.response_body::text AS body, encode(s.ciphertext, 'escape') AS ct
         FROM idempotency_record r JOIN idempotency_replay_secret s USING (owner_issuer, owner_subject, operation, idempotency_key)
        WHERE r.idempotency_key = $1`,
      [s.idempotencyKey],
    );
    expect(JSON.stringify(dump.rows)).not.toContain(CHALLENGE);
  });

  it('rejects the same key with a different request as IDEMPOTENCY_KEY_REUSED', async () => {
    const s = scope('reuse-key-0001');
    const d1 = computeRequestDigest('POST', '/v1/agents', { origin: 'https://a.shop-demo.net' });
    const d2 = computeRequestDigest('POST', '/v1/agents', { origin: 'https://b.shop-demo.net' });
    await withTransaction(db.pool, async (c) => {
      await service.begin(c, s, d1);
      await service.complete(c, s, d1, { status: 201, body: {} });
    });
    const error = await withTransaction(db.pool, (c) => service.begin(c, s, d2)).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ProblemError);
    expect((error as ProblemError).code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('scopes keys per owner and operation', async () => {
    const d = computeRequestDigest('POST', '/v1/agents', {});
    await withTransaction(db.pool, async (c) => {
      await service.begin(c, scope('scoped-key-01'), d);
      await service.complete(c, scope('scoped-key-01'), d, { status: 201, body: {} });
    });
    const other = await withTransaction(db.pool, (c) =>
      service.begin(c, { ...scope('scoped-key-01'), ownerSubject: 'owner-2' }, d),
    );
    expect(other).toEqual({ kind: 'new' });
  });

  it('refuses to store a body that contains the secret', async () => {
    const agent = await insertPendingAgent(db.pool);
    const s = scope('leaky-key-0001');
    const d = computeRequestDigest('POST', '/v1/agents', {});
    await expect(
      withTransaction(db.pool, async (c) => {
        await service.begin(c, s, d);
        await service.complete(c, s, d, {
          status: 201,
          body: { recordValue: CHALLENGE },
          agentId: agent.agentId,
          secret: CHALLENGE,
        });
      }),
    ).rejects.toThrow('must not contain the replay secret');
  });

  it('treats records past 24 h as absent and purges them', async () => {
    const past = new IdempotencyService({
      cipher,
      now: () => new Date(Date.now() - 25 * 3600 * 1000),
    });
    const agent = await insertPendingAgent(db.pool);
    const s = scope('expired-key-01');
    const d = computeRequestDigest('POST', '/v1/agents', {});
    await withTransaction(db.pool, async (c) => {
      await past.begin(c, s, d);
      await past.complete(c, s, d, {
        status: 201,
        body: {},
        agentId: agent.agentId,
        secret: CHALLENGE,
      });
    });
    expect(await withTransaction(db.pool, (c) => service.begin(c, s, d))).toEqual({ kind: 'new' });
    await withTransaction(db.pool, async (c) => {
      await past.begin(c, scope('expired-key-02'), d);
      await past.complete(c, scope('expired-key-02'), d, {
        status: 201,
        body: {},
        agentId: agent.agentId,
        secret: CHALLENGE,
      });
    });
    const purged = await service.purgeExpired(db.pool);
    expect(purged.records).toBeGreaterThanOrEqual(1);
    const left = await db.pool.query(`SELECT 1 FROM idempotency_record WHERE expires_at <= now()`);
    expect(left.rowCount).toBe(0);
  });

  it('serializes concurrent use of the same key (one new, one replay)', async () => {
    const agent = await insertPendingAgent(db.pool);
    const s = scope('concurrent-key-1');
    const d = computeRequestDigest('POST', '/v1/agents', { origin: agent.origin });
    const run = () =>
      withTransaction(db.pool, async (c) => {
        const lookup = await service.begin(c, s, d);
        if (lookup.kind === 'new') {
          await new Promise((r) => setTimeout(r, 100));
          await service.complete(c, s, d, { status: 201, body: { n: 1 }, agentId: agent.agentId });
        }
        return lookup.kind;
      });
    const results = await Promise.all([run(), run()]);
    expect(results.sort()).toEqual(['new', 'replay']);
  });
});
