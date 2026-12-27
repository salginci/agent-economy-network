// SPDX-License-Identifier: Apache-2.0
// T082: permanent deactivation and the five-field tombstone (FR-011, FR-015, C-012, US-005.4,
// US-005.6; data-model.md Agent tombstone).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activateLocalAgent } from '../support/activeAgent.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { freshLocalOrigin, ownerClient, type OwnerCall } from '../support/ownerClient.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { newIdempotencyKey } from '../support/registryApp.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let call: OwnerCall;
let fixture: FixtureServer;
const TOMBSTONE_COLUMNS = [
  'agent_id',
  'owner_issuer',
  'owner_subject',
  'canonical_origin',
  'created_at',
  'status',
  'deactivated_at',
];

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  call = ownerClient(h.api);
  fixture = await startHttpFixture((req) =>
    jsonResponse(buildCard(`http://${String(req.headers.host)}`)),
  );
});

afterAll(async () => {
  await fixture?.close();
  await h?.close();
  await db?.stop();
});

const count = async (table: string, agentId: string) =>
  Number(
    (
      await db.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE agent_id = $1`, [
        agentId,
      ])
    ).rows[0]?.n,
  );

describe('deactivating an ACTIVE agent', () => {
  it('leaves only the tombstone fields and deletes working data', async () => {
    const reg = await activateLocalAgent(h, fixture);
    expect(await count('agent_skill', reg.agentId)).toBeGreaterThan(0);
    expect(await count('domain_challenge', reg.agentId)).toBeGreaterThan(0);
    expect(await count('idempotency_replay_secret', reg.agentId)).toBeGreaterThan(0);
    const attempts = await count('verification_attempt', reg.agentId);

    const res = await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, {
      idempotencyKey: null,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'agentId',
      'createdAt',
      'deactivatedAt',
      'origin',
      'status',
    ]);
    expect(body).toMatchObject({ agentId: reg.agentId, origin: reg.origin, status: 'DEACTIVATED' });

    // Every agent column outside the tombstone is null.
    const row = (
      await db.pool.query<Record<string, unknown>>('SELECT * FROM agent WHERE agent_id = $1', [
        reg.agentId,
      ])
    ).rows[0] as Record<string, unknown>;
    for (const [column, value] of Object.entries(row)) {
      if (TOMBSTONE_COLUMNS.includes(column)) expect(value, column).not.toBeNull();
      else expect(value, column).toBeNull();
    }
    expect(row['status']).toBe('DEACTIVATED');
    expect(await count('agent_skill', reg.agentId)).toBe(0);
    expect(await count('domain_challenge', reg.agentId)).toBe(0);
    expect(await count('idempotency_replay_secret', reg.agentId)).toBe(0);
    // Attempts stay, with operational columns scrubbed.
    expect(await count('verification_attempt', reg.agentId)).toBe(attempts);
    const scrubbed = (
      await db.pool.query(
        `SELECT count(*)::int AS n FROM verification_attempt WHERE agent_id = $1 AND (challenge_id IS NOT NULL OR checked_origin IS NOT NULL OR lease_expires_at IS NOT NULL)`,
        [reg.agentId],
      )
    ).rows[0];
    expect(scrubbed).toEqual({ n: 0 });
    const events = (
      await db.pool.query(
        `SELECT event_type, from_status, to_status, actor_type FROM lifecycle_event WHERE agent_id = $1 AND event_type = 'AGENT_DEACTIVATED'`,
        [reg.agentId],
      )
    ).rows;
    expect(events).toEqual([
      {
        event_type: 'AGENT_DEACTIVATED',
        from_status: 'ACTIVE',
        to_status: 'DEACTIVATED',
        actor_type: 'OWNER',
      },
    ]);

    // Undiscoverable and no public profile.
    expect(
      (
        await h.api.app.inject({
          method: 'GET',
          url: `/v1/agents/${reg.agentId}`,
          remoteAddress: '198.51.100.30',
        })
      ).statusCode,
    ).toBe(404);
    const disc = (
      await h.api.app.inject({
        method: 'GET',
        url: '/v1/agents?limit=50',
        remoteAddress: '198.51.100.31',
      })
    ).json() as { data: { agentId: string }[] };
    expect(disc.data.map((a) => a.agentId)).not.toContain(reg.agentId);
    // The owner still sees the tombstone.
    expect(
      (
        await call('GET', `/v1/owners/me/agents/${reg.agentId}`, reg.subject, {
          idempotencyKey: null,
        })
      ).json(),
    ).toEqual(body);
  });
});

describe('idempotence and permanence', () => {
  it('a repeat DELETE returns the same tombstone and writes nothing', async () => {
    const reg = await h.register(freshLocalOrigin());
    const first = await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, {
      idempotencyKey: null,
    });
    const events = await count('lifecycle_event', reg.agentId);
    const row = JSON.stringify(
      (await db.pool.query('SELECT * FROM agent WHERE agent_id = $1', [reg.agentId])).rows,
    );
    const second = await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, {
      idempotencyKey: null,
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());
    expect((first.json() as { status: string }).status).toBe('DEACTIVATED');
    expect(await count('lifecycle_event', reg.agentId)).toBe(events);
    expect(
      JSON.stringify(
        (await db.pool.query('SELECT * FROM agent WHERE agent_id = $1', [reg.agentId])).rows,
      ),
    ).toBe(row);
  });

  it('concurrent DELETEs produce one deactivation event and identical responses', async () => {
    const reg = await h.register(freshLocalOrigin());
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null }),
      ),
    );
    expect(new Set(results.map((r) => r.statusCode))).toEqual(new Set([200]));
    expect(new Set(results.map((r) => r.body)).size).toBe(1);
    const n = (
      await db.pool.query(
        `SELECT count(*)::int AS n FROM lifecycle_event WHERE agent_id = $1 AND event_type = 'AGENT_DEACTIVATED'`,
        [reg.agentId],
      )
    ).rows[0];
    expect(n).toEqual({ n: 1 });
  });

  it('there is no way back: verification and renewal are refused, and the ID is never reused', async () => {
    const reg = await h.register(freshLocalOrigin());
    await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null });
    expect((await h.requestVerification(reg.agentId, reg.subject)).json()).toMatchObject({
      code: 'AGENT_DEACTIVATED',
    });
    expect(
      (await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject)).json(),
    ).toMatchObject({ code: 'AGENT_DEACTIVATED' });
    // Re-registering the same origin (same owner, then another owner) creates new IDs.
    const again = await h.register(reg.origin, reg.subject);
    const other = await h.register(reg.origin);
    expect(new Set([reg.agentId, again.agentId, other.agentId]).size).toBe(3);
    expect(
      (await db.pool.query('SELECT status FROM agent WHERE agent_id = $1', [reg.agentId])).rows[0],
    ).toEqual({ status: 'DEACTIVATED' });
  });

  it('an ACTIVE agent’s origin can be re-registered and re-activated under a new ID after deactivation', async () => {
    const reg = await activateLocalAgent(h, fixture);
    await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null });
    const fresh = await activateLocalAgent(h, fixture);
    expect(fresh.origin).toBe(reg.origin);
    expect(fresh.agentId).not.toBe(reg.agentId);
    expect(
      (
        await h.api.app.inject({
          method: 'GET',
          url: `/v1/agents/${fresh.agentId}`,
          remoteAddress: '198.51.100.32',
        })
      ).statusCode,
    ).toBe(200);
  });

  it('the original registration can no longer be replayed (its replay secret is gone)', async () => {
    const key = newIdempotencyKey();
    const origin = freshLocalOrigin();
    const subject = 'owner-replay-after-delete';
    const first = await call('POST', '/v1/agents', subject, {
      payload: { origin },
      idempotencyKey: key,
    });
    expect(first.statusCode).toBe(201);
    const id = (first.json() as { agent: { agentId: string } }).agent.agentId;
    await call('DELETE', `/v1/agents/${id}`, subject, { idempotencyKey: null });
    const replay = await call('POST', '/v1/agents', subject, {
      payload: { origin },
      idempotencyKey: key,
    });
    expect(replay.statusCode).toBe(409);
    expect(replay.json()).toMatchObject({ code: 'IDEMPOTENCY_REPLAY_UNAVAILABLE' });
    expect(replay.body).not.toContain('aen-verification=');
  });

  it('a PENDING agent deactivates with from_status PENDING_VERIFICATION', async () => {
    const reg = await h.register(freshLocalOrigin());
    await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null });
    const ev = (
      await db.pool.query(
        `SELECT from_status FROM lifecycle_event WHERE agent_id = $1 AND event_type = 'AGENT_DEACTIVATED'`,
        [reg.agentId],
      )
    ).rows[0];
    expect(ev).toEqual({ from_status: 'PENDING_VERIFICATION' });
  });
});
