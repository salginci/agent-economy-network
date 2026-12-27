// SPDX-License-Identifier: Apache-2.0
// T080: origin change (FR-017, FR-020, FR-021–FR-023, C-013, US-002.4, US-005.2).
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
import { buildRegistryTestApp, newIdempotencyKey } from '../support/registryApp.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let call: OwnerCall;
let fixture: FixtureServer;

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

type ChangeBody = {
  agent: {
    agentId: string;
    origin: string;
    status: string;
    currentChallenge: { challengeId: string; state: string };
  };
  challenge: {
    challengeId: string;
    recordName: string;
    recordValue: string;
    attemptsRemaining: number;
  };
};
const count = async (sql: string, params: unknown[]) =>
  Number((await db.pool.query<{ n: string }>(sql, params)).rows[0]?.n);

describe('ACTIVE → PENDING_VERIFICATION with the same agentId', () => {
  it('keeps the ID, leaves discovery, issues a new challenge and starts no attempt', async () => {
    const reg = await activateLocalAgent(h, fixture);
    const oldChallenge = (
      await db.pool.query<{ current_challenge_id: string }>(
        'SELECT current_challenge_id FROM agent WHERE agent_id = $1',
        [reg.agentId],
      )
    ).rows[0]?.current_challenge_id;
    const attemptsBefore = await count(
      'SELECT count(*) AS n FROM verification_attempt WHERE agent_id = $1',
      [reg.agentId],
    );
    const newOrigin = freshLocalOrigin();
    const res = await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
      payload: { origin: newOrigin.toUpperCase().replace('HTTP://', 'http://') },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as ChangeBody;
    expect(body.agent).toMatchObject({
      agentId: reg.agentId,
      origin: newOrigin,
      status: 'PENDING_VERIFICATION',
    });
    expect(body.challenge.challengeId).not.toBe(oldChallenge);
    expect(body.challenge.recordValue).toMatch(/^aen-verification=/);
    expect(body.challenge.attemptsRemaining).toBe(5);
    expect(body.agent.currentChallenge).toMatchObject({
      challengeId: body.challenge.challengeId,
      state: 'OPEN',
    });
    expect(JSON.stringify(body.agent)).not.toContain(body.challenge.recordValue);
    expect(
      await count('SELECT count(*) AS n FROM verification_attempt WHERE agent_id = $1', [
        reg.agentId,
      ]),
    ).toBe(attemptsBefore);
    expect(
      await count('SELECT count(*) AS n FROM agent_skill WHERE agent_id = $1', [reg.agentId]),
    ).toBe(0);
    const row = (
      await db.pool.query(
        'SELECT card_snapshot, ownership_truth_label, agent_card_url FROM agent WHERE agent_id = $1',
        [reg.agentId],
      )
    ).rows[0];
    expect(row).toMatchObject({
      card_snapshot: null,
      ownership_truth_label: null,
      agent_card_url: `${newOrigin}/.well-known/agent-card.json`,
    });
    const old = (
      await db.pool.query(
        'SELECT state, invalidation_reason FROM domain_challenge WHERE challenge_id = $1',
        [oldChallenge],
      )
    ).rows[0];
    // The old challenge was consumed by the activation; it stays CONSUMED (not reusable either way).
    expect(['CONSUMED', 'INVALIDATED']).toContain(old?.state);
    const events = (
      await db.pool.query<{
        event_type: string;
        from_status: string | null;
        to_status: string | null;
      }>(
        `SELECT event_type, from_status, to_status FROM lifecycle_event WHERE agent_id = $1 ORDER BY occurred_at, event_id`,
        [reg.agentId],
      )
    ).rows;
    expect(events).toContainEqual({
      event_type: 'ORIGIN_CHANGED',
      from_status: 'ACTIVE',
      to_status: 'PENDING_VERIFICATION',
    });
    // Gone from public surfaces.
    expect(
      (
        await h.api.app.inject({
          method: 'GET',
          url: `/v1/agents/${reg.agentId}`,
          remoteAddress: '198.51.100.20',
        })
      ).statusCode,
    ).toBe(404);
    const disc = (
      await h.api.app.inject({
        method: 'GET',
        url: '/v1/agents?limit=50',
        remoteAddress: '198.51.100.21',
      })
    ).json() as { data: { agentId: string }[] };
    expect(disc.data.map((a) => a.agentId)).not.toContain(reg.agentId);
    // Re-verification of the new origin works end to end with the same ID.
    const moved = await startHttpFixture((req) =>
      jsonResponse(buildCard(`http://${String(req.headers.host)}`)),
    );
    try {
      const target = `http://localhost:${moved.port}`;
      const second = (
        await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
          payload: { origin: target },
        })
      ).json() as ChangeBody;
      h.zone.addTxt(second.challenge.recordName, second.challenge.recordValue);
      expect((await h.requestVerification(reg.agentId, reg.subject)).statusCode).toBe(202);
      await h.createWorker().drain();
      const view = (
        await call('GET', `/v1/owners/me/agents/${reg.agentId}`, reg.subject, {
          idempotencyKey: null,
        })
      ).json();
      expect(view).toMatchObject({ agentId: reg.agentId, origin: target, status: 'ACTIVE' });
    } finally {
      await moved.close();
    }
  });

  it('invalidates a PENDING agent’s open challenge with ORIGIN_CHANGED', async () => {
    const reg = await h.register(freshLocalOrigin());
    const before = (
      await db.pool.query<{ current_challenge_id: string }>(
        'SELECT current_challenge_id FROM agent WHERE agent_id = $1',
        [reg.agentId],
      )
    ).rows[0]?.current_challenge_id;
    expect(
      (
        await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
          payload: { origin: freshLocalOrigin() },
        })
      ).statusCode,
    ).toBe(200);
    const old = (
      await db.pool.query(
        'SELECT state, invalidation_reason FROM domain_challenge WHERE challenge_id = $1',
        [before],
      )
    ).rows[0];
    expect(old).toEqual({ state: 'INVALIDATED', invalidation_reason: 'ORIGIN_CHANGED' });
  });
});

describe('new origin goes through FR-021–FR-023', () => {
  // Every request counts against the issuance limits (also rejected and replayed ones, like
  // registration), so these tests use an app with relaxed issuance limits.
  let relaxed: Awaited<ReturnType<typeof buildRegistryTestApp>>;
  let rc: OwnerCall;
  beforeAll(async () => {
    relaxed = await buildRegistryTestApp(db, {
      localDevelopmentEnabled: true,
      simulatedDnsEnabled: true,
      ratePolicies: {
        challenge_issuance_agent: [{ limit: 1000, windowSeconds: 3600 }],
        challenge_issuance_owner: [{ limit: 1000, windowSeconds: 3600 }],
      },
    });
    rc = ownerClient(relaxed);
  });
  afterAll(async () => {
    await relaxed?.close();
  });
  const register = async (subject: string) => {
    const origin = freshLocalOrigin();
    const body = (await rc('POST', '/v1/agents', subject, { payload: { origin } })).json() as {
      agent: { agentId: string };
    };
    return { agentId: body.agent.agentId, origin, subject };
  };
  it('rejects invalid, reserved and unchanged origins without changing the agent', async () => {
    const reg = await register(`owner-val-${Math.random()}`);
    const before = JSON.stringify(
      (await db.pool.query('SELECT * FROM agent WHERE agent_id = $1', [reg.agentId])).rows,
    );
    for (const [origin, status] of [
      ['ftp://shop.example.net', 422],
      ['https://user:pw@shop.example.net', 422],
      ['https://shop.example.net/path', 422],
      ['https://agent.invalid', 422],
      ['https://10.0.0.1', 422],
      [reg.origin, 400],
    ] as const) {
      const res = await rc('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
        payload: { origin },
      });
      expect(res.statusCode, origin).toBe(status);
    }
    for (const payload of [{}, { origin: '' }, { origin: 'https://a.example.net', extra: 1 }]) {
      expect(
        (await rc('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, { payload })).statusCode,
      ).toBe(400);
    }
    expect(
      JSON.stringify(
        (await db.pool.query('SELECT * FROM agent WHERE agent_id = $1', [reg.agentId])).rows,
      ),
    ).toBe(before);
  });

  it('requires an Idempotency-Key and replays an exact repeat', async () => {
    const reg = await register(`owner-val-${Math.random()}`);
    expect(
      (
        await rc('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
          payload: { origin: freshLocalOrigin() },
          idempotencyKey: null,
        })
      ).statusCode,
    ).toBe(400);
    const key = newIdempotencyKey();
    const origin = freshLocalOrigin();
    const first = await rc('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
      payload: { origin },
      idempotencyKey: key,
    });
    const replay = await rc('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
      payload: { origin },
      idempotencyKey: key,
    });
    expect(first.statusCode).toBe(200);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(first.json());
    const conflict = await rc('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
      payload: { origin: freshLocalOrigin() },
      idempotencyKey: key,
    });
    expect(conflict.statusCode).toBe(409);
    expect(
      await count(
        `SELECT count(*) AS n FROM lifecycle_event WHERE agent_id = $1 AND event_type = 'ORIGIN_CHANGED'`,
        [reg.agentId],
      ),
    ).toBe(1);
  });
});

describe('in-flight attempts for the old origin', () => {
  it('a QUEUED attempt ends CHALLENGE_INVALIDATED', async () => {
    const reg = await h.register(freshLocalOrigin());
    h.zone.addTxt(reg.recordName, reg.recordValue);
    const attempt = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
      attemptId: string;
    };
    expect(
      (
        await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
          payload: { origin: freshLocalOrigin() },
        })
      ).statusCode,
    ).toBe(200);
    await h.createWorker().drain();
    const row = (
      await db.pool.query(
        'SELECT status, result_code FROM verification_attempt WHERE attempt_id = $1',
        [attempt.attemptId],
      )
    ).rows[0];
    expect(row).toEqual({ status: 'FAILED', result_code: 'CHALLENGE_INVALIDATED' });
  });

  it('a RUNNING attempt ends CHALLENGE_INVALIDATED and the agent stays PENDING', async () => {
    const reg = await h.register(`http://localhost:${fixture.port}`);
    h.zone.addTxt(reg.recordName, reg.recordValue);
    const attempt = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
      attemptId: string;
    };
    let patched = 0;
    await h
      .createWorker({
        beforeActivate: async () => {
          patched = (
            await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
              payload: { origin: freshLocalOrigin() },
            })
          ).statusCode;
        },
      })
      .drain();
    expect(patched).toBe(200);
    expect(
      (
        await db.pool.query(
          'SELECT status, result_code FROM verification_attempt WHERE attempt_id = $1',
          [attempt.attemptId],
        )
      ).rows[0],
    ).toEqual({ status: 'FAILED', result_code: 'CHALLENGE_INVALIDATED' });
    expect(
      (await db.pool.query('SELECT status FROM agent WHERE agent_id = $1', [reg.agentId])).rows[0],
    ).toEqual({ status: 'PENDING_VERIFICATION' });
  });
});

describe('DEACTIVATED and rate limits', () => {
  it('DEACTIVATED → 409 AGENT_DEACTIVATED', async () => {
    const reg = await h.register(freshLocalOrigin());
    await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null });
    const res = await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
      payload: { origin: freshLocalOrigin() },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'AGENT_DEACTIVATED' });
  });

  it('per-agent limit: 3 issuances per hour (registration counts), then 429 with no change', async () => {
    const reg = await h.register(freshLocalOrigin());
    for (let i = 0; i < 2; i++)
      expect(
        (
          await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
            payload: { origin: freshLocalOrigin() },
          })
        ).statusCode,
      ).toBe(200);
    const before = JSON.stringify(
      (await db.pool.query('SELECT * FROM agent WHERE agent_id = $1', [reg.agentId])).rows,
    );
    const blocked = await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
      payload: { origin: freshLocalOrigin() },
    });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(
      JSON.stringify(
        (await db.pool.query('SELECT * FROM agent WHERE agent_id = $1', [reg.agentId])).rows,
      ),
    ).toBe(before);
  });

  it('per-agent limit: 10 issuances per 24 h across hourly windows', async () => {
    let now = Date.UTC(2026, 11, 10, 0, 0, 0);
    const t = await buildRegistryTestApp(db, {
      localDevelopmentEnabled: true,
      simulatedDnsEnabled: true,
      rateLimiterNow: () => new Date(now),
    });
    const c = ownerClient(t);
    try {
      const subject = 'owner-24h';
      const reg = (
        await c('POST', '/v1/agents', subject, { payload: { origin: freshLocalOrigin() } })
      ).json() as { agent: { agentId: string } };
      const id = reg.agent.agentId;
      // Exactly 3 per hour for 3 hours (9, registration included), then 1 more: 10 in 24 h.
      for (const perHour of [2, 3, 3, 1]) {
        for (let i = 0; i < perHour; i++) {
          expect(
            (
              await c('PATCH', `/v1/agents/${id}`, subject, {
                payload: { origin: freshLocalOrigin() },
              })
            ).statusCode,
          ).toBe(200);
        }
        if (perHour !== 1) now += 3_600_000;
      }
      // Only 1 issuance in this hourly window: the 24 h window is what blocks now.
      const blocked = await c('PATCH', `/v1/agents/${id}`, subject, {
        payload: { origin: freshLocalOrigin() },
      });
      expect(blocked.statusCode).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(3600);
    } finally {
      await t.close();
    }
  });

  it('per-owner limit: 30 issuances per hour (per-agent limit relaxed to isolate it), then 429 with no change', async () => {
    const t = await buildRegistryTestApp(db, {
      localDevelopmentEnabled: true,
      simulatedDnsEnabled: true,
      ratePolicies: { challenge_issuance_agent: [{ limit: 1000, windowSeconds: 3600 }] },
    });
    const c = ownerClient(t);
    try {
      const subject = 'owner-30';
      const id = (
        (
          await c('POST', '/v1/agents', subject, { payload: { origin: freshLocalOrigin() } })
        ).json() as { agent: { agentId: string } }
      ).agent.agentId;
      // Registration (1) + 29 origin changes = 30 issuances this hour.
      for (let i = 0; i < 29; i++)
        expect(
          (
            await c('PATCH', `/v1/agents/${id}`, subject, {
              payload: { origin: freshLocalOrigin() },
            })
          ).statusCode,
        ).toBe(200);
      const before = JSON.stringify(
        (await db.pool.query('SELECT * FROM agent WHERE agent_id = $1', [id])).rows,
      );
      const blocked = await c('PATCH', `/v1/agents/${id}`, subject, {
        payload: { origin: freshLocalOrigin() },
      });
      expect(blocked.statusCode).toBe(429);
      expect(blocked.json()).toMatchObject({ code: 'RATE_LIMITED' });
      expect(
        JSON.stringify((await db.pool.query('SELECT * FROM agent WHERE agent_id = $1', [id])).rows),
      ).toBe(before);
      // Another owner is unaffected.
      expect(
        (
          await c('POST', '/v1/agents', 'owner-30-other', {
            payload: { origin: freshLocalOrigin() },
          })
        ).statusCode,
      ).toBe(201);
    } finally {
      await t.close();
    }
  });
});
