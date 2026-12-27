// SPDX-License-Identifier: Apache-2.0
// T078: owner operations match contracts/openapi.yaml (listOwnedAgents, getOwnedAgent,
// changeAgentOrigin, renewChallenge, deactivateAgent, including the tombstone AgentOwnerView).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activateLocalAgent } from '../support/activeAgent.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { loadContractValidator } from '../support/openapiValidator.js';
import {
  freshLocalOrigin,
  ownerClient,
  type OwnerCall,
  type OwnerResponse,
} from '../support/ownerClient.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let call: OwnerCall;
let fixture: FixtureServer;
const contract = loadContractValidator();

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

function check(operationId: string, status: number, res: OwnerResponse): void {
  expect(res.statusCode, res.body).toBe(status);
  contract.assertResponse({
    operationId,
    status,
    body: res.json(),
    contentType: String(res.headers['content-type']),
  });
}
const unknown = '01900000-0000-7000-8000-0000000000ff';

describe('listOwnedAgents', () => {
  it('200 pages (pending, active and tombstone views), 400 bad cursor, 401', async () => {
    const subject = 'owner-contract-list';
    await h.register(freshLocalOrigin(), subject);
    const gone = await h.register(freshLocalOrigin(), subject);
    await call('DELETE', `/v1/agents/${gone.agentId}`, subject, { idempotencyKey: null });
    const first = await call('GET', '/v1/owners/me/agents?limit=1', subject, {
      idempotencyKey: null,
    });
    check('listOwnedAgents', 200, first);
    const cursor = (first.json() as { nextCursor: string }).nextCursor;
    check(
      'listOwnedAgents',
      200,
      await call(
        'GET',
        `/v1/owners/me/agents?limit=1&cursor=${encodeURIComponent(cursor)}`,
        subject,
        { idempotencyKey: null },
      ),
    );
    check(
      'listOwnedAgents',
      400,
      await call('GET', '/v1/owners/me/agents?cursor=bogus', subject, { idempotencyKey: null }),
    );
    check(
      'listOwnedAgents',
      400,
      await call('GET', '/v1/owners/me/agents?limit=99', subject, { idempotencyKey: null }),
    );
    check(
      'listOwnedAgents',
      401,
      await h.api.app.inject({ method: 'GET', url: '/v1/owners/me/agents' }),
    );
  });
});

describe('getOwnedAgent', () => {
  it('200 for pending, active and tombstone views; 404; 401', async () => {
    const pending = await h.register(freshLocalOrigin());
    check(
      'getOwnedAgent',
      200,
      await call('GET', `/v1/owners/me/agents/${pending.agentId}`, pending.subject, {
        idempotencyKey: null,
      }),
    );
    const active = await activateLocalAgent(h, fixture);
    const activeView = await call('GET', `/v1/owners/me/agents/${active.agentId}`, active.subject, {
      idempotencyKey: null,
    });
    check('getOwnedAgent', 200, activeView);
    expect(activeView.json()).toMatchObject({
      status: 'ACTIVE',
      lastAttempt: { resultCode: 'SUCCEEDED_ACTIVATED' },
    });
    expect(activeView.body).not.toContain(active.recordValue);
    await call('DELETE', `/v1/agents/${pending.agentId}`, pending.subject, {
      idempotencyKey: null,
    });
    check(
      'getOwnedAgent',
      200,
      await call('GET', `/v1/owners/me/agents/${pending.agentId}`, pending.subject, {
        idempotencyKey: null,
      }),
    );
    check(
      'getOwnedAgent',
      404,
      await call('GET', `/v1/owners/me/agents/${unknown}`, pending.subject, {
        idempotencyKey: null,
      }),
    );
    check(
      'getOwnedAgent',
      401,
      await h.api.app.inject({ method: 'GET', url: `/v1/owners/me/agents/${unknown}` }),
    );
  });
});

describe('changeAgentOrigin', () => {
  it('200, 400, 401, 404, 409, 422, 429', async () => {
    const reg = await h.register(freshLocalOrigin());
    check(
      'changeAgentOrigin',
      200,
      await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
        payload: { origin: freshLocalOrigin() },
      }),
    );
    check(
      'changeAgentOrigin',
      400,
      await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, { payload: {} }),
    );
    check(
      'changeAgentOrigin',
      422,
      await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
        payload: { origin: 'ftp://x.example.net' },
      }),
    );
    check(
      'changeAgentOrigin',
      429,
      await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
        payload: { origin: freshLocalOrigin() },
      }),
    );
    check(
      'changeAgentOrigin',
      404,
      await call('PATCH', `/v1/agents/${unknown}`, reg.subject, {
        payload: { origin: freshLocalOrigin() },
      }),
    );
    check(
      'changeAgentOrigin',
      401,
      await h.api.app.inject({
        method: 'PATCH',
        url: `/v1/agents/${unknown}`,
        payload: { origin: 'https://a.example.net' },
      }),
    );
    const gone = await h.register(freshLocalOrigin());
    await call('DELETE', `/v1/agents/${gone.agentId}`, gone.subject, { idempotencyKey: null });
    check(
      'changeAgentOrigin',
      409,
      await call('PATCH', `/v1/agents/${gone.agentId}`, gone.subject, {
        payload: { origin: freshLocalOrigin() },
      }),
    );
  });
});

describe('renewChallenge', () => {
  it('201, 401, 404, 409, 429', async () => {
    const reg = await h.register(freshLocalOrigin());
    check(
      'renewChallenge',
      409,
      await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject),
    );
    const expire = async () =>
      db.pool.query(
        `UPDATE domain_challenge SET issued_at = now() - interval '61 minutes', expires_at = now() - interval '1 second' WHERE challenge_id = (SELECT current_challenge_id FROM agent WHERE agent_id = $1)`,
        [reg.agentId],
      );
    await expire();
    check(
      'renewChallenge',
      201,
      await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject),
    );
    await expire();
    check(
      'renewChallenge',
      429,
      await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject),
    );
    check(
      'renewChallenge',
      404,
      await call('POST', `/v1/agents/${unknown}/challenges`, reg.subject),
    );
    check(
      'renewChallenge',
      401,
      await h.api.app.inject({ method: 'POST', url: `/v1/agents/${unknown}/challenges` }),
    );
  });
});

describe('deactivateAgent', () => {
  it('200 tombstone (also on repeat), 401, 404', async () => {
    const active = await activateLocalAgent(h, fixture);
    const first = await call('DELETE', `/v1/agents/${active.agentId}`, active.subject, {
      idempotencyKey: null,
    });
    check('deactivateAgent', 200, first);
    expect(Object.keys(first.json() as object).sort()).toEqual([
      'agentId',
      'createdAt',
      'deactivatedAt',
      'origin',
      'status',
    ]);
    check(
      'deactivateAgent',
      200,
      await call('DELETE', `/v1/agents/${active.agentId}`, active.subject, {
        idempotencyKey: null,
      }),
    );
    check(
      'deactivateAgent',
      404,
      await call('DELETE', `/v1/agents/${unknown}`, active.subject, { idempotencyKey: null }),
    );
    check(
      'deactivateAgent',
      401,
      await h.api.app.inject({ method: 'DELETE', url: `/v1/agents/${unknown}` }),
    );
  });
});
