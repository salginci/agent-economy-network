// SPDX-License-Identifier: Apache-2.0
// T079: ownership isolation for every owner operation (FR-002, FR-010, US-005.1, US-005.5;
// plan.md §5 information-leak rules).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NOT_FOUND_BODY } from '../../src/api/problems.js';
import {
  freshLocalOrigin,
  fingerprint,
  ownerClient,
  type OwnerCall,
} from '../support/ownerClient.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { createHarness, type Harness, type Registration } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let call: OwnerCall;
const A = 'owner-iso-a';
const B = 'owner-iso-b';
let pendingA: Registration;
let deactivatedA: Registration;
let exhaustedA: Registration;
let attemptOfA: string;
const unknownId = '01900000-0000-7000-8000-000000000001';

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  call = ownerClient(h.api);
  pendingA = await h.register(freshLocalOrigin(), A);
  deactivatedA = await h.register(freshLocalOrigin(), A);
  exhaustedA = await h.register(freshLocalOrigin(), A);
  await h.register(freshLocalOrigin(), B);
  // An attempt owned by A (queued, never run).
  h.zone.addTxt(pendingA.recordName, pendingA.recordValue);
  attemptOfA = ((await h.requestVerification(pendingA.agentId, A)).json() as { attemptId: string })
    .attemptId;
  expect((await call('DELETE', `/v1/agents/${deactivatedA.agentId}`, A)).statusCode).toBe(200);
  // Exhaust exhaustedA's per-agent issuance limit (registration + 2 origin changes = 3 per hour).
  for (let i = 0; i < 2; i++) {
    expect(
      (
        await call('PATCH', `/v1/agents/${exhaustedA.agentId}`, A, {
          payload: { origin: freshLocalOrigin() },
        })
      ).statusCode,
    ).toBe(200);
  }
  expect(
    (
      await call('PATCH', `/v1/agents/${exhaustedA.agentId}`, A, {
        payload: { origin: freshLocalOrigin() },
      })
    ).statusCode,
  ).toBe(429);
});

afterAll(async () => {
  await h?.close();
  await db?.stop();
});

async function snapshotOfA(): Promise<string> {
  const q = async (sql: string) =>
    JSON.stringify((await db.pool.query(sql, [h.api.issuer.issuer, A])).rows);
  return [
    await q(
      `SELECT a.* FROM agent a WHERE a.owner_issuer = $1 AND a.owner_subject = $2 ORDER BY agent_id`,
    ),
    await q(
      `SELECT c.* FROM domain_challenge c JOIN agent a USING (agent_id) WHERE a.owner_issuer = $1 AND a.owner_subject = $2 ORDER BY challenge_id`,
    ),
    await q(
      `SELECT v.* FROM verification_attempt v JOIN agent a USING (agent_id) WHERE a.owner_issuer = $1 AND a.owner_subject = $2 ORDER BY attempt_id`,
    ),
    await q(
      `SELECT e.event_id FROM lifecycle_event e JOIN agent a USING (agent_id) WHERE a.owner_issuer = $1 AND a.owner_subject = $2 ORDER BY event_id`,
    ),
    await q(
      `SELECT s.agent_id FROM idempotency_replay_secret s JOIN agent a USING (agent_id) WHERE a.owner_issuer = $1 AND a.owner_subject = $2 ORDER BY 1`,
    ),
  ].join('\n');
}

describe('owner listing (US-005.1)', () => {
  it('returns only the caller’s agents, including tombstones', async () => {
    const listA = (
      await call('GET', '/v1/owners/me/agents', A, { idempotencyKey: null })
    ).json() as { data: { agentId: string; status: string }[] };
    expect(listA.data.map((a) => a.agentId).sort()).toEqual(
      [pendingA.agentId, deactivatedA.agentId, exhaustedA.agentId].sort(),
    );
    expect(listA.data.find((a) => a.agentId === deactivatedA.agentId)?.status).toBe('DEACTIVATED');
    const listB = (
      await call('GET', '/v1/owners/me/agents', B, { idempotencyKey: null })
    ).json() as { data: { agentId: string }[] };
    expect(listB.data).toHaveLength(1);
    expect(listB.data.map((a) => a.agentId)).not.toContain(pendingA.agentId);
    const fresh = (
      await call('GET', '/v1/owners/me/agents', 'owner-iso-empty', { idempotencyKey: null })
    ).json();
    expect(fresh).toEqual({ data: [], nextCursor: null });
  });

  it('pages with an owner-bound cursor that other owners and discovery cannot use', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let first: string | null = null;
    do {
      const res = await call(
        'GET',
        `/v1/owners/me/agents?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        A,
        { idempotencyKey: null },
      );
      expect(res.statusCode).toBe(200);
      const body = res.json() as { data: { agentId: string }[]; nextCursor: string | null };
      seen.push(...body.data.map((a) => a.agentId));
      cursor = body.nextCursor;
      first ??= cursor;
    } while (cursor !== null);
    expect(seen).toEqual([pendingA.agentId, deactivatedA.agentId, exhaustedA.agentId].sort());
    const asB = await call(
      'GET',
      `/v1/owners/me/agents?limit=1&cursor=${encodeURIComponent(first as string)}`,
      B,
      { idempotencyKey: null },
    );
    expect(asB.statusCode).toBe(400);
    expect(asB.json()).toMatchObject({ code: 'INVALID_CURSOR' });
    const asDiscovery = await h.api.app.inject({
      method: 'GET',
      url: `/v1/agents?cursor=${encodeURIComponent(first as string)}`,
      remoteAddress: '198.51.100.77',
    });
    expect(asDiscovery.statusCode).toBe(400);
  });

  it('requires authentication', async () => {
    expect(
      (await h.api.app.inject({ method: 'GET', url: '/v1/owners/me/agents' })).statusCode,
    ).toBe(401);
  });
});

describe('non-owner access (US-005.5)', () => {
  const operations: {
    name: string;
    run: (id: string) => Promise<Awaited<ReturnType<OwnerCall>>>;
  }[] = [
    {
      name: 'getOwnedAgent',
      run: (id) => call('GET', `/v1/owners/me/agents/${id}`, B, { idempotencyKey: null }),
    },
    {
      name: 'changeAgentOrigin',
      run: (id) =>
        call('PATCH', `/v1/agents/${id}`, B, { payload: { origin: freshLocalOrigin() } }),
    },
    {
      name: 'changeAgentOrigin (no key)',
      run: (id) =>
        call('PATCH', `/v1/agents/${id}`, B, {
          payload: { origin: freshLocalOrigin() },
          idempotencyKey: null,
        }),
    },
    { name: 'renewChallenge', run: (id) => call('POST', `/v1/agents/${id}/challenges`, B) },
    {
      name: 'deactivateAgent',
      run: (id) => call('DELETE', `/v1/agents/${id}`, B, { idempotencyKey: null }),
    },
    {
      name: 'requestVerification',
      run: (id) =>
        call('POST', `/v1/agents/${id}/verification-attempts`, B, { idempotencyKey: null }),
    },
    {
      name: 'getVerificationAttempt',
      run: (id) =>
        call('GET', `/v1/agents/${id}/verification-attempts/${attemptOfA}`, B, {
          idempotencyKey: null,
        }),
    },
  ];

  it('gets a byte-identical 404 for unknown, owned-by-other, deactivated-by-other and rate-exhausted agents, and changes nothing', async () => {
    const before = await snapshotOfA();
    for (const op of operations) {
      const reference = fingerprint(await op.run(unknownId));
      expect(JSON.parse(reference).status, op.name).toBe(404);
      expect(JSON.parse(JSON.parse(reference).body), op.name).toEqual(NOT_FOUND_BODY);
      for (const target of [
        pendingA.agentId,
        deactivatedA.agentId,
        exhaustedA.agentId,
        'not-a-uuid',
        randomUUID(),
      ]) {
        // Repeated calls also never turn into 409/429 (no per-agent budget is consumed for non-owners).
        for (let i = 0; i < 2; i++) {
          const res = await op.run(target);
          expect(fingerprint(res), `${op.name} → ${target}`).toBe(reference);
        }
      }
    }
    expect(await snapshotOfA()).toBe(before);
    // The owner's own view is unaffected.
    expect(
      (await call('GET', `/v1/owners/me/agents/${pendingA.agentId}`, A, { idempotencyKey: null }))
        .statusCode,
    ).toBe(200);
  });

  it('the owner of a rate-exhausted agent gets 429; a non-owner never does', async () => {
    const owner = await call('PATCH', `/v1/agents/${exhaustedA.agentId}`, A, {
      payload: { origin: freshLocalOrigin() },
    });
    expect(owner.statusCode).toBe(429);
    expect(owner.headers['retry-after']).toBeDefined();
    const other = await call('PATCH', `/v1/agents/${exhaustedA.agentId}`, B, {
      payload: { origin: freshLocalOrigin() },
    });
    expect(other.statusCode).toBe(404);
  });

  it('unauthenticated requests get the same 401 for any agent, before any per-agent limit or state is exposed', async () => {
    const requests = (id: string) => [
      {
        method: 'PATCH' as const,
        url: `/v1/agents/${id}`,
        payload: { origin: 'http://localhost:49999' },
      },
      { method: 'POST' as const, url: `/v1/agents/${id}/challenges` },
      { method: 'DELETE' as const, url: `/v1/agents/${id}` },
      { method: 'POST' as const, url: `/v1/agents/${id}/verification-attempts` },
      { method: 'GET' as const, url: `/v1/owners/me/agents/${id}` },
    ];
    const before = await snapshotOfA();
    for (const [i, reference] of requests(unknownId).entries()) {
      const ref = await h.api.app.inject(reference);
      expect(ref.statusCode).toBe(401);
      for (const target of [exhaustedA.agentId, deactivatedA.agentId, pendingA.agentId]) {
        for (const headers of [{}, { authorization: 'Bearer not-a-token' }]) {
          const res = await h.api.app.inject({
            ...(requests(target)[i] as (typeof requests extends (id: string) => infer R
              ? R
              : never)[number]),
            headers,
          });
          expect(fingerprint(res), `${reference.method} ${target}`).toBe(fingerprint(ref));
        }
      }
    }
    expect(await snapshotOfA()).toBe(before);
  });

  it('the owner of a deactivated agent gets 409; a non-owner gets 404', async () => {
    expect(
      (
        await call('PATCH', `/v1/agents/${deactivatedA.agentId}`, A, {
          payload: { origin: freshLocalOrigin() },
        })
      ).json(),
    ).toMatchObject({ code: 'AGENT_DEACTIVATED' });
    expect(
      (await call('POST', `/v1/agents/${deactivatedA.agentId}/challenges`, A)).json(),
    ).toMatchObject({ code: 'AGENT_DEACTIVATED' });
    expect(
      (
        await call('PATCH', `/v1/agents/${deactivatedA.agentId}`, B, {
          payload: { origin: freshLocalOrigin() },
        })
      ).statusCode,
    ).toBe(404);
  });
});
