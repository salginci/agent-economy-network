// SPDX-License-Identifier: Apache-2.0
// T037: US-001 scenarios 1–8 and the registration rate limit (FR-001–FR-004, FR-018, FR-021–FR-023).
import { randomUUID } from 'node:crypto';
import dns from 'node:dns';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isUuidV7 } from '../../src/domain/ids.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import {
  buildRegistryTestApp,
  newIdempotencyKey,
  type RegistryTestApp,
} from '../support/registryApp.js';

let db: TestDatabase;
let prod: RegistryTestApp;
let local: RegistryTestApp;

beforeAll(async () => {
  db = await startPostgres();
  prod = await buildRegistryTestApp(db);
  local = await buildRegistryTestApp(db, {
    localDevelopmentEnabled: true,
    simulatedDnsEnabled: true,
  });
});

afterAll(async () => {
  await prod?.close();
  await local?.close();
  await db?.stop();
});

async function register(
  t: RegistryTestApp,
  origin: unknown,
  opts: { subject?: string; auth?: string | null; key?: string; extra?: object } = {},
) {
  const headers: Record<string, string> = { 'idempotency-key': opts.key ?? newIdempotencyKey() };
  // Each call uses its own owner unless one is given, so per-owner rate limits never interfere.
  if (opts.auth !== null)
    headers['authorization'] =
      opts.auth ?? (await t.bearer(opts.subject ?? `owner-${randomUUID()}`));
  return t.app.inject({
    method: 'POST',
    url: '/v1/agents',
    headers,
    payload: { origin, ...opts.extra },
  });
}

async function countRows(table: string): Promise<number> {
  const { rows } = await db.pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
  return Number(rows[0]?.n);
}

describe('US-001.1 successful registration', () => {
  it('creates a PENDING_VERIFICATION agent with a new UUIDv7 and an OPEN challenge, and no attempt', async () => {
    const attemptsBefore = await countRows('verification_attempt');
    const res = await register(prod, 'https://us001-1.shop-demo.net', { subject: 'owner-a' });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      agent: Record<string, unknown>;
      challenge: Record<string, unknown>;
    };
    expect(isUuidV7(body.agent['agentId'])).toBe(true);
    expect(body.agent).toMatchObject({
      origin: 'https://us001-1.shop-demo.net',
      originKind: 'PRODUCTION',
      agentCardUrl: 'https://us001-1.shop-demo.net/.well-known/agent-card.json',
      status: 'PENDING_VERIFICATION',
      lastAttempt: null,
      ownershipTruthLabel: null,
    });
    expect(body.challenge).toMatchObject({
      recordName: '_aen-verification.us001-1.shop-demo.net',
      recordType: 'TXT',
      attemptsRemaining: 5,
      truthLabel: 'LIVE',
    });
    expect(String(body.challenge['recordValue'])).toMatch(/^aen-verification=[A-Za-z0-9_-]{43}$/);
    const expiresIn = Date.parse(String(body.challenge['expiresAt'])) - Date.now();
    expect(expiresIn).toBeGreaterThan(59 * 60 * 1000);
    expect(expiresIn).toBeLessThanOrEqual(60 * 60 * 1000);

    // Registration starts no verification (FR-018).
    expect(await countRows('verification_attempt')).toBe(attemptsBefore);
    const agentId = body.agent['agentId'];
    const { rows } = await db.pool.query(
      `SELECT a.status, a.owner_issuer, a.owner_subject, a.current_challenge_id = c.challenge_id AS linked,
              c.state, c.attempts_started, c.truth_label
         FROM agent a JOIN domain_challenge c ON c.agent_id = a.agent_id WHERE a.agent_id = $1`,
      [agentId],
    );
    expect(rows).toEqual([
      {
        status: 'PENDING_VERIFICATION',
        owner_issuer: prod.issuer.issuer,
        owner_subject: 'owner-a',
        linked: true,
        state: 'OPEN',
        attempts_started: 0,
        truth_label: 'LIVE',
      },
    ]);
    const events = await db.pool.query(
      `SELECT event_type, actor_type, to_status FROM lifecycle_event WHERE agent_id = $1 ORDER BY event_id`,
      [agentId],
    );
    expect(events.rows).toEqual([
      { event_type: 'AGENT_REGISTERED', actor_type: 'OWNER', to_status: 'PENDING_VERIFICATION' },
      { event_type: 'CHALLENGE_ISSUED', actor_type: 'OWNER', to_status: null },
    ]);
  });

  it('makes no DNS lookup or DNS query while registering (no outbound I/O)', async () => {
    const spies = [
      vi.spyOn(dns, 'lookup'),
      vi.spyOn(dns.promises, 'lookup'),
      vi.spyOn(dns.promises, 'resolveTxt'),
      vi.spyOn(dns.promises.Resolver.prototype, 'resolveTxt'),
      vi.spyOn(dns.Resolver.prototype, 'resolveTxt'),
    ];
    try {
      const res = await register(prod, 'https://no-outbound.shop-demo.net');
      expect(res.statusCode).toBe(201);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('stores only the SHA-256 of the challenge value and never logs it', async () => {
    const res = await register(prod, 'https://us001-hash.shop-demo.net');
    const value = String(
      (res.json() as { challenge: { recordValue: string } }).challenge.recordValue,
    );
    const dump = await db.pool.query(`SELECT row_to_json(c)::text AS r FROM domain_challenge c`);
    expect(JSON.stringify(dump.rows)).not.toContain(value.slice('aen-verification='.length));
    expect(prod.logs()).not.toContain(value);
  });

  it('allows several pending registrations of the same origin, from the same or different owners', async () => {
    const a = await register(prod, 'https://shared.shop-demo.net', { subject: 'owner-x' });
    const b = await register(prod, 'https://shared.shop-demo.net', { subject: 'owner-y' });
    const c = await register(prod, 'https://shared.shop-demo.net', { subject: 'owner-x' });
    expect([a.statusCode, b.statusCode, c.statusCode]).toEqual([201, 201, 201]);
  });
});

describe('US-001.2 and US-001.5 origin validation', () => {
  it('normalizes to the canonical origin', async () => {
    const res = await register(prod, 'https://MARKET.shop-demo.net:443/');
    expect(res.statusCode).toBe(201);
    expect((res.json() as { agent: { origin: string } }).agent.origin).toBe(
      'https://market.shop-demo.net',
    );
  });

  it.each([
    ['http://market.shop-demo.net', 'SCHEME_NOT_ALLOWED'],
    ['https://market.shop-demo.net:8443', 'PORT_NOT_ALLOWED'],
    ['https://market.shop-demo.net/path', 'PATH_NOT_ALLOWED'],
    ['https://198.51.100.7', 'IP_LITERAL'],
    ['https://market.shop-demo.net?q=1', 'QUERY_OR_FRAGMENT'],
    ['https://market.shop-demo.net#f', 'QUERY_OR_FRAGMENT'],
    ['https://user@market.shop-demo.net', 'USERINFO'],
    ['not a url', 'MALFORMED'],
  ])('%s → 422 %s and no agent', async (origin, expectedReason) => {
    const before = await countRows('agent');
    const res = await register(prod, origin);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'ORIGIN_INVALID', reason: expectedReason });
    expect(await countRows('agent')).toBe(before);
  });

  it('rejects a missing or non-string origin with VALIDATION_FAILED', async () => {
    const auth = await prod.bearer();
    const missing = await prod.app.inject({
      method: 'POST',
      url: '/v1/agents',
      headers: { authorization: auth, 'idempotency-key': newIdempotencyKey() },
      payload: {},
    });
    const wrongType = await register(prod, 123);
    expect(missing.statusCode).toBe(400);
    expect(wrongType.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('US-001.3 and US-001.4 ownership and authentication', () => {
  it('rejects a caller-supplied owner_id with UNKNOWN_FIELD and creates nothing', async () => {
    const before = await countRows('agent');
    const res = await register(prod, 'https://owner-spoof.shop-demo.net', {
      extra: { owner_id: 'victim' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'UNKNOWN_FIELD' });
    expect(await countRows('agent')).toBe(before);
  });

  it('rejects unauthenticated requests with 401 and creates nothing', async () => {
    const before = await countRows('agent');
    const res = await register(prod, 'https://unauth.shop-demo.net', { auth: null });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(await countRows('agent')).toBe(before);
  });

  it('requires a valid Idempotency-Key', async () => {
    const before = await countRows('agent');
    const res = await prod.app.inject({
      method: 'POST',
      url: '/v1/agents',
      headers: { authorization: await prod.bearer(), 'idempotency-key': 'short' },
      payload: { origin: 'https://idem.shop-demo.net' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await countRows('agent')).toBe(before);
  });
});

describe('US-001.6 and US-001.7 local development', () => {
  it('accepts http://localhost:8080 only when local development is enabled, labelled SIMULATED', async () => {
    const res = await register(local, 'http://localhost:8080');
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      agent: Record<string, unknown>;
      challenge: Record<string, unknown>;
    };
    expect(body.agent).toMatchObject({
      origin: 'http://localhost:8080',
      originKind: 'LOCAL_DEV',
      agentCardUrl: 'http://localhost:8080/.well-known/agent-card.json',
    });
    expect(body.challenge).toMatchObject({
      recordName: '_aen-verification.localhost',
      truthLabel: 'SIMULATED',
    });
  });

  it.each([
    ['http://127.0.0.1:8080', 'IP_LITERAL'],
    ['http://[::1]:8080', 'IP_LITERAL'],
    ['http://192.168.1.10:8080', 'IP_LITERAL'],
    ['http://dev.example.test:8080', 'SCHEME_NOT_ALLOWED'],
  ])('local mode still rejects %s (%s)', async (origin, expectedReason) => {
    const res = await register(local, origin);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ reason: expectedReason });
  });

  it('rejects every http://localhost origin when local development is disabled', async () => {
    for (const origin of ['http://localhost:8080', 'http://localhost']) {
      const res = await register(prod, origin);
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({ reason: 'LOCALHOST_NOT_ENABLED' });
    }
  });
});

describe('US-001.8 reserved and non-public hostnames', () => {
  it.each([
    'https://intranet',
    'https://localhost',
    'https://app.localhost',
    'https://shop.local',
    'https://a.test',
    'https://x.invalid',
    'https://market.example',
    'https://www.example.com',
    'https://svc.internal',
    'https://router.home.arpa',
  ])('%s → 422 HOSTNAME_RESERVED, no agent and no challenge', async (origin) => {
    const agents = await countRows('agent');
    const challenges = await countRows('domain_challenge');
    const res = await register(prod, origin);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: 'ORIGIN_INVALID', reason: 'HOSTNAME_RESERVED' });
    expect(await countRows('agent')).toBe(agents);
    expect(await countRows('domain_challenge')).toBe(challenges);
  });

  it('rejects http://app.localhost:8080 even in local mode', async () => {
    const res = await register(local, 'http://app.localhost:8080');
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ reason: 'HOSTNAME_RESERVED' });
  });
});

describe('registration rate limit (R-11)', () => {
  it('rejects the 21st registration by one owner within an hour with 429 and Retry-After, creating no agent', async () => {
    const subject = 'rate-limited-owner';
    for (let i = 0; i < 20; i++) {
      const res = await register(prod, `https://rl-${i}.shop-demo.net`, { subject });
      expect(res.statusCode, `registration ${i + 1}`).toBe(201);
    }
    const before = await countRows('agent');
    const res = await register(prod, 'https://rl-21.shop-demo.net', { subject });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(await countRows('agent')).toBe(before);
    // Another owner is unaffected.
    expect(
      (await register(prod, 'https://other-owner.shop-demo.net', { subject: 'unrelated-owner' }))
        .statusCode,
    ).toBe(201);
  });
});
