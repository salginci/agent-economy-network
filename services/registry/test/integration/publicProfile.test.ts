// SPDX-License-Identifier: Apache-2.0
// T069: US-004 scenarios 1–3 and public-profile rate limiting (FR-007, FR-009, FR-025, R-11, D-022).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activateLocalAgent } from '../support/activeAgent.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { buildRegistryTestApp, type RegistryTestApp } from '../support/registryApp.js';
import { createHarness, type Harness, type Registration } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let fixture: FixtureServer;
let active: Registration;
let ipCounter = 0;
const nextIp = (): string => `198.51.100.${++ipCounter}`;

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  // The card carries provider/security data that must never be exposed (FR-009, D-011).
  fixture = await startHttpFixture((req) =>
    jsonResponse(
      buildCard(`http://${String(req.headers.host)}`, {
        provider: { organization: 'Commercial Corp', url: 'https://commercial.invalid' },
        documentationUrl: 'https://docs.invalid',
      }),
    ),
  );
  active = await activateLocalAgent(h, fixture);
});

afterAll(async () => {
  await fixture?.close();
  await h?.close();
  await db?.stop();
});

const get = (t: RegistryTestApp, id: string, ip = nextIp()) =>
  t.app.inject({ method: 'GET', url: `/v1/agents/${id}`, remoteAddress: ip });

describe('US-004.1 public profile of an ACTIVE agent', () => {
  it('returns the canonical ID, Agent Card fields, card URL, verification time and truth label', async () => {
    const res = await get(h.api, active.agentId);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    const body = res.json() as Record<string, unknown>;
    expect(body).toMatchObject({
      agentId: active.agentId,
      origin: active.origin,
      agentCardUrl: `${active.origin}/.well-known/agent-card.json`,
      ownershipTruthLabel: 'SIMULATED',
      a2aProtocolVersion: '1.0.1',
      card: {
        name: 'Fixture Market Agent',
        version: '1.0.0',
        supportedInterfaces: [
          { url: `${active.origin}/a2a/v1`, protocolBinding: 'JSONRPC', protocolVersion: '1.0' },
        ],
        skills: [
          {
            id: 'grocery-search',
            name: 'Grocery search',
            description: 'Find groceries',
            tags: ['Groceries', 'search'],
          },
          { id: 'price-quote', name: 'Price quote', description: '', tags: ['pricing'] },
        ],
      },
    });
    expect(Date.parse(String(body['lastVerifiedAt']))).toBeGreaterThan(Date.now() - 60_000);
  });
});

describe('US-004.2 uniform 404', () => {
  it('returns byte-identical 404 bodies for unknown, malformed, PENDING and DEACTIVATED agents', async () => {
    const pending = await h.register('http://localhost:18888');
    const deactivated = await activateLocalAgent(h, fixture);
    await db.pool.query(
      `UPDATE agent SET status = 'DEACTIVATED', deactivated_at = now(), current_challenge_id = NULL, origin_kind = NULL,
         agent_card_url = NULL, card_snapshot = NULL, card_digest = NULL, a2a_protocol_version = NULL,
         ownership_truth_label = NULL, updated_at = NULL, activated_at = NULL, last_verified_at = NULL WHERE agent_id = $1`,
      [deactivated.agentId],
    );
    const ids = [
      '00000000-0000-7000-8000-000000000000',
      'not-a-uuid',
      pending.agentId,
      deactivated.agentId,
      active.agentId.toUpperCase(),
    ];
    const responses = await Promise.all(ids.map((id) => get(h.api, id)));
    for (const r of responses) {
      expect(r.statusCode).toBe(404);
      expect(r.headers['content-type']).toContain('application/problem+json');
    }
    expect(new Set(responses.map((r) => r.body)).size).toBe(1);
    expect(responses[0]?.json()).toEqual({
      type: expect.any(String),
      title: 'Not found',
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('US-004.3 no private, owner, challenge, audit or commercial data', () => {
  it('exposes only the allowlisted fields', async () => {
    const res = await get(h.api, active.agentId);
    const body = res.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'a2aProtocolVersion',
      'agentCardUrl',
      'agentId',
      'card',
      'lastVerifiedAt',
      'origin',
      'ownershipTruthLabel',
    ]);
    expect(Object.keys(body['card'] as object).sort()).toEqual([
      'capabilities',
      'defaultInputModes',
      'defaultOutputModes',
      'description',
      'name',
      'skills',
      'supportedInterfaces',
      'version',
    ]);
    const { rows } = await db.pool.query(
      `SELECT a.owner_issuer, a.owner_subject, a.card_digest, a.current_challenge_id, c.dns_record_name,
              (SELECT string_agg(attempt_id::text, ',') FROM verification_attempt WHERE agent_id = a.agent_id) AS attempts,
              (SELECT string_agg(event_id::text, ',') FROM lifecycle_event WHERE agent_id = a.agent_id) AS events
         FROM agent a LEFT JOIN domain_challenge c ON c.agent_id = a.agent_id WHERE a.agent_id = $1`,
      [active.agentId],
    );
    const secrets = rows[0] as Record<string, string>;
    for (const forbidden of [
      secrets['owner_issuer'],
      secrets['owner_subject'],
      secrets['card_digest'],
      secrets['dns_record_name'],
      ...String(secrets['attempts']).split(','),
      ...String(secrets['events']).split(','),
      active.recordValue,
      'Commercial Corp',
      'docs.invalid',
      'activatedAt',
      'createdAt',
      'status',
      'challenge',
      'attempt',
    ]) {
      expect(res.body, String(forbidden)).not.toContain(forbidden);
    }
  });

  it('needs no authentication and ignores any bearer token', async () => {
    const anonymous = await get(h.api, active.agentId);
    const withToken = await h.api.app.inject({
      method: 'GET',
      url: `/v1/agents/${active.agentId}`,
      remoteAddress: nextIp(),
      headers: { authorization: 'Bearer garbage' },
    });
    expect(anonymous.statusCode).toBe(200);
    expect(withToken.statusCode).toBe(200);
    expect(withToken.body).toBe(anonymous.body);
  });
});

describe('public-profile rate limiting (R-11, D-022)', () => {
  let limited: RegistryTestApp;
  let now = Date.UTC(2026, 11, 10, 12, 0, 0); // aligned to 10-second and 60-second windows

  beforeAll(async () => {
    limited = await buildRegistryTestApp(db, { rateLimiterNow: () => new Date(now) });
  });

  afterAll(async () => {
    await limited?.close();
  });

  it('serves a burst of 20 per 10 s window, then 429 with Retry-After until the window resets', async () => {
    const ip = '203.0.113.50';
    for (let i = 0; i < 20; i++)
      expect((await get(limited, active.agentId, ip)).statusCode, `request ${i + 1}`).toBe(200);
    now += 4_000;
    const blocked = await get(limited, active.agentId, ip);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(blocked.headers['retry-after']).toBe('6');
    now += 6_000; // next 10-second window
    expect((await get(limited, active.agentId, ip)).statusCode).toBe(200);
  });

  it('allows at most 60 per 60 s window even when each 10 s burst stays under 20', async () => {
    now = Date.UTC(2026, 11, 10, 12, 5, 0);
    const ip = '203.0.113.51';
    for (let window = 0; window < 3; window++) {
      for (let i = 0; i < 20; i++)
        expect((await get(limited, active.agentId, ip)).statusCode).toBe(200);
      now += 10_000;
    }
    const blocked = await get(limited, active.agentId, ip); // 61st in the minute, fresh 10 s window
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBe('30');
  });

  it('keeps other IPs unaffected and counts 404 lookups too', async () => {
    now = Date.UTC(2026, 11, 10, 12, 10, 0);
    for (let i = 0; i < 20; i++) await get(limited, 'not-a-uuid', '203.0.113.52');
    expect((await get(limited, active.agentId, '203.0.113.52')).statusCode).toBe(429);
    expect((await get(limited, active.agentId, '203.0.113.53')).statusCode).toBe(200);
  });

  it('does not trust X-Forwarded-For for the client IP', async () => {
    now = Date.UTC(2026, 11, 10, 12, 15, 0);
    for (let i = 0; i < 20; i++) {
      await limited.app.inject({
        method: 'GET',
        url: `/v1/agents/${active.agentId}`,
        remoteAddress: '203.0.113.54',
        headers: { 'x-forwarded-for': `192.0.2.${i}` },
      });
    }
    const res = await limited.app.inject({
      method: 'GET',
      url: `/v1/agents/${active.agentId}`,
      remoteAddress: '203.0.113.54',
      headers: { 'x-forwarded-for': '192.0.2.200' },
    });
    expect(res.statusCode).toBe(429);
  });
});
