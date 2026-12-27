// SPDX-License-Identifier: Apache-2.0
// Signing keys (D-054, D-060-A, D-064; D-055 specification AC-01 to 03, 37 to 40).
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publicJwkOf, signRegistrationProof, thumbprintOf } from '../../src/crypto/agentKeys.js';
import {
  buildRegistryTestApp,
  newIdempotencyKey,
  type RegistryTestApp,
} from '../support/registryApp.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';

const REGISTRY = 'https://registry.aen-demo.net';
let db: TestDatabase;
let t: RegistryTestApp;

beforeAll(async () => {
  db = await startPostgres();
  t = await buildRegistryTestApp(db, {
    signingKeys: 'required',
    registryOrigin: REGISTRY,
    ratePolicies: {
      registration_owner: [{ limit: 1000, windowSeconds: 3600 }],
      challenge_issuance_owner: [{ limit: 1000, windowSeconds: 3600 }],
      key_challenge_owner: [{ limit: 1000, windowSeconds: 3600 }],
      public_read_ip: [{ limit: 1000, windowSeconds: 10 }],
    },
  });
});
afterAll(async () => {
  await t.close();
  await db.stop();
});

let n = 0;
const nextOrigin = (): string => `https://k${++n}.shop-demo.net`;
const newKey = (): KeyObject => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

async function challenge(origin: string, key: KeyObject, subject: string) {
  const res = await t.app.inject({
    method: 'POST',
    url: '/v1/agents/registration-challenges',
    headers: { authorization: await t.bearer(subject) },
    payload: { origin, publicKey: publicJwkOf(key) },
  });
  return { res, body: res.json() };
}

/** The request body an owner tool sends: challenge, then a proof over the server's values. */
async function registration(origin: string, key: KeyObject, subject: string) {
  const { res, body } = await challenge(origin, key, subject);
  expect(res.statusCode).toBe(201);
  const input = {
    registryOrigin: body.registry,
    ownerIssuer: body.ownerIssuer,
    ownerSubject: body.ownerSubject,
    canonicalOrigin: body.origin,
    challengeId: body.challengeId,
    challenge: body.challenge,
    thumbprint: thumbprintOf(publicJwkOf(key)),
    expires: Math.floor(Date.parse(body.expiresAt) / 1000),
  };
  return {
    input,
    payload: {
      origin,
      publicKey: publicJwkOf(key),
      registrationChallengeId: body.challengeId as string,
      challenge: body.challenge as string,
      proof: signRegistrationProof(key, input),
    },
  };
}

const register = async (payload: unknown, subject: string, idempotencyKey = newIdempotencyKey()) =>
  t.app.inject({
    method: 'POST',
    url: '/v1/agents',
    headers: { authorization: await t.bearer(subject), 'idempotency-key': idempotencyKey },
    payload: payload as object,
  });

const counts = async () => {
  const { rows } = await db.pool.query<{ agents: string; keys: string; events: string }>(
    `SELECT (SELECT count(*) FROM agent) AS agents, (SELECT count(*) FROM agent_signing_key) AS keys,
            (SELECT count(*) FROM agent_signing_key_event) AS events`,
  );
  return rows[0];
};

const lookup = (agentId: string) =>
  t.app.inject({ method: 'GET', url: `/v1/agents/${agentId}/signing-key` });

async function registerActive(subject: string) {
  const origin = nextOrigin();
  const key = newKey();
  const res = await register((await registration(origin, key, subject)).payload, subject);
  expect(res.statusCode).toBe(201);
  const agentId = res.json().agent.agentId as string;
  // Ownership verification has its own tests; here only the status matters.
  await db.pool.query(
    `UPDATE agent SET status = 'ACTIVE', activated_at = now(), last_verified_at = now(),
            ownership_truth_label = 'SIMULATED', current_challenge_id = NULL, a2a_protocol_version = '1.0',
            card_snapshot = '{}'::jsonb, card_digest = decode(repeat('00', 32), 'hex') WHERE agent_id = $1`,
    [agentId],
  );
  return { agentId, origin, key, keyId: res.json().signingKey.keyId as string };
}

describe('registration with a key', () => {
  it('creates a pending agent and one ACTIVE key together, and replays exactly', async () => {
    const { payload } = await registration(nextOrigin(), newKey(), 'alice');
    const idempotencyKey = newIdempotencyKey();
    const res = await register(payload, 'alice', idempotencyKey);
    expect(res.statusCode).toBe(201);
    expect(res.json().signingKey).toMatchObject({ status: 'ACTIVE' });
    const replay = await register(payload, 'alice', idempotencyKey);
    expect(replay.json()).toEqual(res.json());
    const { rows } = await db.pool.query(
      'SELECT status FROM agent_signing_key WHERE agent_id = $1',
      [res.json().agent.agentId],
    );
    expect(rows).toEqual([{ status: 'ACTIVE' }]);
  });

  it.each<[string, (r: Awaited<ReturnType<typeof registration>>) => object, string, number]>([
    ['no key at all', (r) => ({ origin: r.payload.origin }), 'bob', 400],
    [
      'a proof by another key',
      (r) => ({ ...r.payload, proof: signRegistrationProof(newKey(), r.input) }),
      'bob',
      409,
    ],
    ['a proof for another origin', (r) => ({ ...r.payload, origin: nextOrigin() }), 'bob', 409],
    [
      'another key than challenged',
      (r) => ({ ...r.payload, publicKey: publicJwkOf(newKey()) }),
      'bob',
      409,
    ],
    ['another challenge value', (r) => ({ ...r.payload, challenge: 'A'.repeat(43) }), 'bob', 409],
    ['another owner', (r) => r.payload, 'mallory', 409],
    [
      'a private key member',
      (r) => ({ ...r.payload, publicKey: { ...r.payload.publicKey, d: 'x' } }),
      'bob',
      409,
    ],
  ])('commits nothing for %s', async (_name, change, subject, status) => {
    const r = await registration(nextOrigin(), newKey(), 'bob');
    const before = await counts();
    const res = await register(change(r), subject);
    expect(res.statusCode).toBe(status);
    expect(await counts()).toEqual(before);
    // A failed attempt consumes nothing: the genuine request still succeeds.
    expect((await register(r.payload, 'bob')).statusCode).toBe(201);
  });

  it('accepts a challenge once, also under concurrency', async () => {
    const r = await registration(nextOrigin(), newKey(), 'carol');
    const results = await Promise.all([1, 2, 3, 4].map(() => register(r.payload, 'carol')));
    expect(results.map((x) => x.statusCode).sort()).toEqual([201, 409, 409, 409]);
  });

  it('registers one public key only once, also under concurrency', async () => {
    const key = newKey();
    const a = await registration(nextOrigin(), key, 'dave');
    const b = await registration(nextOrigin(), key, 'dave');
    const before = await counts();
    const results = await Promise.all([register(a.payload, 'dave'), register(b.payload, 'dave')]);
    expect(results.map((x) => x.statusCode).sort()).toEqual([201, 409]);
    const after = await counts();
    expect(Number(after?.agents) - Number(before?.agents)).toBe(1);
    expect(Number(after?.keys) - Number(before?.keys)).toBe(1);
  });

  it('refuses an expired challenge', async () => {
    const r = await registration(nextOrigin(), newKey(), 'erin');
    await db.pool.query(
      `UPDATE agent_key_challenge SET expires_at = now() - interval '1 second' WHERE challenge_id = $1`,
      [r.payload.registrationChallengeId],
    );
    const res = await register(r.payload, 'erin');
    expect(res.json().code).toBe('CHALLENGE_EXPIRED');
  });

  it('rolls everything back when a write inside the transaction fails', async () => {
    const r = await registration(nextOrigin(), newKey(), 'frank');
    await db.pool.query(
      `CREATE FUNCTION test_fail() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''injected''; END'`,
    );
    await db.pool.query(
      'CREATE TRIGGER test_fail BEFORE INSERT ON agent_signing_key_event FOR EACH ROW EXECUTE FUNCTION test_fail()',
    );
    const before = await counts();
    try {
      expect((await register(r.payload, 'frank')).statusCode).toBe(500);
    } finally {
      await db.pool.query('DROP TRIGGER test_fail ON agent_signing_key_event');
      await db.pool.query('DROP FUNCTION test_fail()');
    }
    expect(await counts()).toEqual(before);
    expect((await register(r.payload, 'frank')).statusCode).toBe(201);
  });

  it('limits open challenges to 10 per owner', async () => {
    const statuses = [];
    for (let i = 0; i < 11; i++)
      statuses.push((await challenge(nextOrigin(), newKey(), 'grace')).res.statusCode);
    expect(statuses).toEqual([...Array<number>(10).fill(201), 429]);
  });
});

describe('the key of an agent', () => {
  it('is public only while the agent is ACTIVE, and history is permanent', async () => {
    const a = await registerActive('heidi');
    const found = await lookup(a.agentId);
    expect(found.statusCode).toBe(200);
    expect(found.headers['cache-control']).toBe('no-store');
    expect(found.json()).toEqual({
      agentId: a.agentId,
      keyId: a.keyId,
      algorithm: 'ecdsa-p256-sha256',
      publicKey: publicJwkOf(a.key),
      status: 'ACTIVE',
      ownerGroup: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
    });
    // The group follows the owner and names neither the issuer nor the subject (D-068).
    const group = async (id: string) => (await lookup(id)).json().ownerGroup as string;
    expect(await group((await registerActive('heidi')).agentId)).toBe(await group(a.agentId));
    expect(await group((await registerActive('ivan')).agentId)).not.toBe(await group(a.agentId));
    expect(found.body).not.toContain('heidi');
    await expect(
      db.pool.query('DELETE FROM agent_signing_key WHERE key_id = $1', [a.keyId]),
    ).rejects.toThrow(/permanent/);

    const off = await t.app.inject({
      method: 'DELETE',
      url: `/v1/agents/${a.agentId}`,
      headers: { authorization: await t.bearer('heidi') },
    });
    expect(off.statusCode).toBe(200);
    expect((await lookup(a.agentId)).statusCode).toBe(404);
    const { rows } = await db.pool.query(
      'SELECT status, revocation_reason FROM agent_signing_key WHERE key_id = $1',
      [a.keyId],
    );
    expect(rows).toEqual([{ status: 'REVOKED', revocation_reason: 'AGENT_DEACTIVATED' }]);
    await expect(
      db.pool.query(
        `UPDATE agent_signing_key SET status = 'ACTIVE', revoked_at = NULL, revocation_reason = NULL WHERE key_id = $1`,
        [a.keyId],
      ),
    ).rejects.toThrow(/immutable/);
    // The same key cannot come back under another agent.
    const again = await registration(nextOrigin(), a.key, 'heidi');
    expect((await register(again.payload, 'heidi')).json().code).toBe('PUBLIC_KEY_ALREADY_USED');
  });

  it('cannot change origin, before or after activation', async () => {
    const origin = nextOrigin();
    const pending = await register((await registration(origin, newKey(), 'ivan')).payload, 'ivan');
    const active = await registerActive('ivan');
    for (const agentId of [pending.json().agent.agentId as string, active.agentId]) {
      const res = await t.app.inject({
        method: 'PATCH',
        url: `/v1/agents/${agentId}`,
        headers: { authorization: await t.bearer('ivan'), 'idempotency-key': newIdempotencyKey() },
        payload: { origin: nextOrigin() },
      });
      expect(res.json().code).toBe('KEY_AUTHORIZATION_REQUIRED');
    }
  });

  it('has its own rate limit, separate from discovery', async () => {
    const limited = await buildRegistryTestApp(db, {
      ratePolicies: { key_resolution_ip: [{ limit: 2, windowSeconds: 3600 }] },
    });
    try {
      const url = '/v1/agents/01900000-0000-7000-8000-000000000000';
      const get = async (path: string) =>
        (await limited.app.inject({ method: 'GET', url: path })).statusCode;
      expect([
        await get(`${url}/signing-key`),
        await get(`${url}/signing-key`),
        await get(`${url}/signing-key`),
      ]).toEqual([404, 404, 429]);
      expect(await get(url)).toBe(404);
    } finally {
      await limited.close();
    }
  });
});
