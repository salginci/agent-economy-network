// SPDX-License-Identifier: Apache-2.0
// T073: US-003 scenarios 1–4 and the per-IP discovery limit (FR-007, FR-008, C-004, R-11, D-022).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activateLocalAgent } from '../support/activeAgent.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { insertActiveAgent, insertPendingAgent, tombstone } from '../support/fixtures.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { buildRegistryTestApp, type RegistryTestApp } from '../support/registryApp.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let fixture: FixtureServer;
let ip = 0;
const nextIp = (): string => `198.51.100.${++ip}`;
const ids: Record<string, string> = {};

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  ids['grocer'] = (
    await insertActiveAgent(db.pool, {
      skills: [{ id: 'grocery-search', tags: ['Groceries', 'Search'] }],
    })
  ).agentId;
  ids['pricer'] = (
    await insertActiveAgent(db.pool, {
      skills: [{ id: 'price-quote', tags: ['pricing', 'groceries'] }],
    })
  ).agentId;
  ids['both'] = (
    await insertActiveAgent(db.pool, {
      skills: [
        { id: 'grocery-search', tags: ['delivery'] },
        { id: 'price-quote', tags: ['pricing'] },
      ],
    })
  ).agentId;
  ids['caseSkill'] = (
    await insertActiveAgent(db.pool, { skills: [{ id: 'Grocery-Search', tags: ['other'] }] })
  ).agentId;
  // A pending agent and a deactivated agent that would otherwise match.
  ids['pending'] = (await insertPendingAgent(db.pool)).agentId;
  await db.pool.query(
    `INSERT INTO agent_skill (agent_id, skill_id, tags) VALUES ($1, 'grocery-search', '{groceries}')`,
    [ids['pending']],
  );
  const gone = await insertActiveAgent(db.pool, {
    skills: [{ id: 'grocery-search', tags: ['groceries'] }],
  });
  await tombstone(db.pool, gone.agentId);
  ids['gone'] = gone.agentId;
  // One agent activated through the real path (registration → DNS proof → worker → activation).
  fixture = await startHttpFixture((req) =>
    jsonResponse(buildCard(`http://${String(req.headers.host)}`)),
  );
  ids['real'] = (await activateLocalAgent(h, fixture)).agentId;
});

afterAll(async () => {
  await fixture?.close();
  await h?.close();
  await db?.stop();
});

async function search(query: string, t: RegistryTestApp = h.api, address = nextIp()) {
  const res = await t.app.inject({
    method: 'GET',
    url: `/v1/agents${query}`,
    remoteAddress: address,
  });
  return { res, body: res.json() as { data: { agentId: string }[]; nextCursor: string | null } };
}
const agentIds = (body: { data: { agentId: string }[] }) => body.data.map((a) => a.agentId).sort();

describe('US-003.1 exact skillId', () => {
  it('returns only agents with exactly that skill id (case-sensitive)', async () => {
    const { res, body } = await search('?skillId=grocery-search');
    expect(res.statusCode).toBe(200);
    expect(agentIds(body)).toEqual([ids['grocer'], ids['both'], ids['real']].sort());
    expect(agentIds((await search('?skillId=Grocery-Search')).body)).toEqual([ids['caseSkill']]);
    expect(agentIds((await search('?skillId=grocery')).body)).toEqual([]); // no prefix matching
  });
});

describe('US-003.2 exact normalized tag', () => {
  it('matches lowercased tags, lowercasing the query', async () => {
    expect(agentIds((await search('?tag=groceries')).body)).toEqual(
      [ids['grocer'], ids['pricer'], ids['real']].sort(),
    );
    expect(agentIds((await search('?tag=GROCERIES')).body)).toEqual(
      [ids['grocer'], ids['pricer'], ids['real']].sort(),
    );
    expect(agentIds((await search('?tag=grocer')).body)).toEqual([]); // no partial matching
  });

  it('combines skillId and tag (the agent has the skill and carries the tag)', async () => {
    expect(agentIds((await search('?skillId=price-quote&tag=pricing')).body)).toEqual(
      [ids['pricer'], ids['both'], ids['real']].sort(),
    );
    expect(agentIds((await search('?skillId=grocery-search&tag=delivery')).body)).toEqual([
      ids['both'],
    ]);
  });
});

describe('US-003.3 ACTIVE only', () => {
  it('never returns PENDING_VERIFICATION or DEACTIVATED agents', async () => {
    const all = agentIds((await search('?limit=50')).body);
    expect(all).not.toContain(ids['pending']);
    expect(all).not.toContain(ids['gone']);
    expect(all).toEqual(
      expect.arrayContaining([
        ids['grocer'],
        ids['pricer'],
        ids['both'],
        ids['caseSkill'],
        ids['real'],
      ]),
    );
  });
});

describe('US-003.4 empty result', () => {
  it('returns an empty page with a valid shape', async () => {
    const { res, body } = await search('?skillId=does-not-exist');
    expect(res.statusCode).toBe(200);
    expect(body).toEqual({ data: [], nextCursor: null });
  });
});

describe('request validation and sanitized output', () => {
  it('rejects bad limits, empty filters and unknown parameters', async () => {
    for (const q of ['?limit=0', '?limit=51', '?limit=abc', '?skillId=', '?tag=', '?owner=x']) {
      const { res } = await search(q);
      expect(res.statusCode, q).toBe(400);
    }
  });

  it('returns only public-profile fields for every result', async () => {
    const { res, body } = await search('?skillId=grocery-search');
    for (const a of body.data) {
      expect(Object.keys(a).sort()).toEqual([
        'a2aProtocolVersion',
        'agentCardUrl',
        'agentId',
        'card',
        'lastVerifiedAt',
        'origin',
        'ownershipTruthLabel',
      ]);
    }
    for (const forbidden of [
      'owner_subject',
      'owner-1',
      'issuer.aen-test.invalid',
      '_aen-verification',
      'fixture-digest',
      'challenge',
      'attempt',
    ]) {
      expect(res.body, forbidden).not.toContain(forbidden);
    }
  });
});

describe('discovery rate limiting (R-11, D-022)', () => {
  let limited: RegistryTestApp;
  let now = Date.UTC(2026, 11, 10, 13, 0, 0);

  beforeAll(async () => {
    limited = await buildRegistryTestApp(db, { rateLimiterNow: () => new Date(now) });
  });

  afterAll(async () => {
    await limited?.close();
  });

  it('serves a burst of 20 per 10 s, then 429 with Retry-After, and recovers in the next window', async () => {
    for (let i = 0; i < 20; i++)
      expect((await search('', limited, '203.0.113.60')).res.statusCode).toBe(200);
    now += 3_000;
    const blocked = (await search('', limited, '203.0.113.60')).res;
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(blocked.headers['retry-after']).toBe('7');
    now += 7_000;
    expect((await search('', limited, '203.0.113.60')).res.statusCode).toBe(200);
  });

  it('caps a client at 60 per 60 s across 10 s windows', async () => {
    now = Date.UTC(2026, 11, 10, 13, 5, 0);
    for (let w = 0; w < 3; w++) {
      for (let i = 0; i < 20; i++)
        expect((await search('', limited, '203.0.113.61')).res.statusCode).toBe(200);
      now += 10_000;
    }
    const blocked = (await search('', limited, '203.0.113.61')).res;
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBe('30');
  });

  it('gives each client IP an independent limit and ignores X-Forwarded-For', async () => {
    now = Date.UTC(2026, 11, 10, 13, 10, 0);
    for (let i = 0; i < 20; i++) {
      await limited.app.inject({
        method: 'GET',
        url: '/v1/agents',
        remoteAddress: '203.0.113.62',
        headers: { 'x-forwarded-for': `192.0.2.${i}` },
      });
    }
    const spoofed = await limited.app.inject({
      method: 'GET',
      url: '/v1/agents',
      remoteAddress: '203.0.113.62',
      headers: { 'x-forwarded-for': '192.0.2.250' },
    });
    expect(spoofed.statusCode).toBe(429);
    expect((await search('', limited, '203.0.113.63')).res.statusCode).toBe(200);
  });

  it('shares the public-read budget with profile reads (one per-IP limit for public endpoints)', async () => {
    now = Date.UTC(2026, 11, 10, 13, 15, 0);
    for (let i = 0; i < 20; i++)
      await limited.app.inject({
        method: 'GET',
        url: `/v1/agents/${ids['grocer'] as string}`,
        remoteAddress: '203.0.113.64',
      });
    expect((await search('', limited, '203.0.113.64')).res.statusCode).toBe(429);
  });
});
