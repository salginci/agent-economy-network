// T090: log redaction across the full flow, generic 500s for unexpected failures, and a single 401
// body (FR-012, R-14).
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INTERNAL_ERROR_BODY, UNAUTHENTICATED_BODY } from '../../src/api/problems.js';
import { createLogger } from '../../src/observability/logger.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { createTestIssuer } from '../support/auth.js';
import { freshLocalOrigin, ownerClient, type OwnerCall } from '../support/ownerClient.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { buildRegistryTestApp, newIdempotencyKey } from '../support/registryApp.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let call: OwnerCall;
let fixture: FixtureServer;
const workerLines: string[] = [];
const workerLogger = createLogger({
  destination: new Writable({
    write(chunk: Buffer, _e, cb) {
      workerLines.push(chunk.toString());
      cb();
    },
  }),
});
const CARD_SENTINEL = 'raw-card-body-sentinel-71c3e2';

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  call = ownerClient(h.api);
  fixture = await startHttpFixture((req) =>
    jsonResponse(buildCard(`http://${String(req.headers.host)}`, { description: CARD_SENTINEL })),
  );
});

afterAll(async () => {
  await fixture?.close();
  await h?.close();
  await db?.stop();
});

describe('log redaction across the full flow', () => {
  it('logs no challenge values, authorization headers, tokens, TXT contents, raw bodies or resolved addresses', async () => {
    const subject = 'owner-redaction';
    const bearer = await h.api.bearer(subject);
    const secrets: string[] = [bearer, bearer.replace('Bearer ', '')];
    // Registration, a failed attempt (wrong TXT value), renewal-free retry, activation.
    const reg = await h.register(`http://localhost:${fixture.port}`, subject);
    secrets.push(reg.recordValue);
    h.zone.addTxt(reg.recordName, 'aen-verification=wrong-value-0000');
    await h.requestVerification(reg.agentId, subject);
    await h.createWorker({ logger: workerLogger }).drain();
    h.zone.addTxt(reg.recordName, reg.recordValue);
    await h.requestVerification(reg.agentId, subject);
    await h.createWorker({ logger: workerLogger }).drain();
    // Owner operations, discovery and public profile, plus failures (bad body, bad token).
    const moved = await call('PATCH', `/v1/agents/${reg.agentId}`, subject, {
      payload: { origin: freshLocalOrigin() },
    });
    secrets.push((moved.json() as { challenge: { recordValue: string } }).challenge.recordValue);
    await h.api.app.inject({
      method: 'POST',
      url: '/v1/agents',
      headers: {
        authorization: bearer,
        'idempotency-key': newIdempotencyKey(),
        'content-type': 'application/json',
      },
      payload: '{"origin": "https://x.example.net", "secret": "body-sentinel-9a8b"}',
    });
    await h.api.app.inject({
      method: 'GET',
      url: '/v1/owners/me/agents',
      headers: { authorization: 'Bearer forged.token.value-5d4c' },
    });
    await h.api.app.inject({
      method: 'GET',
      url: '/v1/agents?tag=groceries',
      remoteAddress: '198.51.100.99',
    });
    await call('DELETE', `/v1/agents/${reg.agentId}`, subject, { idempotencyKey: null });

    const logs = h.api.logs() + workerLines.join('');
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [
      ...secrets,
      'aen-verification=wrong-value-0000',
      'forged.token.value-5d4c',
      'body-sentinel-9a8b',
      CARD_SENTINEL,
      '127.0.0.1',
      '::1',
      '198.51.100.99',
    ]) {
      expect(logs.includes(secret), `log contains ${secret.slice(0, 16)}…`).toBe(false);
    }
    expect(logs).not.toMatch(/"authorization"\s*:\s*"Bearer/i);
  });
});

describe('generic 500 for unexpected failures', () => {
  const leaks = [
    'stack',
    'SELECT',
    'INSERT',
    'internal-detail-sentinel',
    'secret_constraint_sentinel',
    'ECONNREFUSED',
    'at ',
    'pg-protocol',
    'lifecycle_event',
  ];

  async function withTrigger(sql: string, run: () => Promise<void>): Promise<void> {
    await db.pool.query(
      `CREATE FUNCTION test_t090_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${sql}; RETURN NEW; END $$`,
    );
    await db.pool.query(
      'CREATE TRIGGER test_t090_fail BEFORE INSERT ON lifecycle_event FOR EACH ROW EXECUTE FUNCTION test_t090_fail()',
    );
    try {
      await run();
    } finally {
      await db.pool.query('DROP TRIGGER test_t090_fail ON lifecycle_event');
      await db.pool.query('DROP FUNCTION test_t090_fail()');
    }
  }

  async function expectGeneric500(res: {
    statusCode: number;
    body: string;
    json: () => unknown;
  }): Promise<void> {
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual(INTERNAL_ERROR_BODY);
    for (const leak of leaks) expect(res.body, leak).not.toContain(leak);
  }

  it('a thrown database error (unexpected exception) → generic 500; the redacted log keeps the diagnostic', async () => {
    const before = h.api.logs().length;
    await withTrigger(
      `RAISE EXCEPTION 'internal-detail-sentinel' USING DETAIL = 'secret-detail-sentinel', ERRCODE = 'P0001'`,
      async () => {
        await expectGeneric500(
          await call('POST', '/v1/agents', 'owner-500-a', {
            payload: { origin: freshLocalOrigin() },
          }),
        );
      },
    );
    const log = h.api.logs().slice(before);
    expect(log).toContain('unhandled error');
    expect(log).toContain('internal-detail-sentinel'); // diagnostic kept server-side
    expect(log).not.toContain('secret-detail-sentinel'); // err.detail redacted
  });

  it('a constraint violation not mapped to a contract code → generic 500', async () => {
    await withTrigger(
      `RAISE EXCEPTION 'check failed' USING ERRCODE = 'check_violation', CONSTRAINT = 'secret_constraint_sentinel'`,
      async () => {
        await expectGeneric500(
          await call('POST', '/v1/agents', 'owner-500-b', {
            payload: { origin: freshLocalOrigin() },
          }),
        );
      },
    );
  });

  it('a database outage (server unreachable) → generic 500', async () => {
    // A pool whose server refuses connections, as during an outage. Local loopback only, no container.
    const unreachable = new pg.Pool({
      connectionString: 'postgresql://aen:unused@127.0.0.1:1/aen',
      connectionTimeoutMillis: 2_000,
    });
    const t = await buildRegistryTestApp(
      { ...db, pool: unreachable },
      { localDevelopmentEnabled: true, simulatedDnsEnabled: true },
    );
    try {
      const res = await ownerClient(t)('POST', '/v1/agents', 'owner-500-c', {
        payload: { origin: freshLocalOrigin() },
      });
      await expectGeneric500(res);
      expect(t.logs()).toContain('unhandled error');
      expect(t.logs()).not.toContain('unused@'); // no connection string in the log
    } finally {
      await t.close();
      await unreachable.end();
    }
  });
});

describe('a single 401 body', () => {
  it('every authentication failure on every owner route returns the identical UNAUTHENTICATED response', async () => {
    const other = await createTestIssuer({ issuer: 'https://other-issuer.invalid' });
    const tokens: (string | undefined)[] = [
      undefined,
      '',
      'Bearer',
      'Bearer ',
      'Basic dXNlcjpwYXNz',
      'Bearer not.a.jwt',
      `Bearer ${await h.api.issuer.sign({ expiresInSeconds: -60 })}`,
      `Bearer ${await h.api.issuer.sign({ notBeforeInSeconds: 600 })}`,
      `Bearer ${await h.api.issuer.sign({ audience: 'someone-else' })}`,
      `Bearer ${await h.api.issuer.sign({ subject: undefined })}`,
      `Bearer ${await h.api.issuer.sign({ issuer: undefined })}`,
      `Bearer ${await other.sign()}`,
      `Bearer ${await h.api.issuer.sign({ kid: 'unknown-kid' })}`,
      `Bearer ${(await h.api.issuer.sign()).slice(0, -4)}AAAA`,
      `Bearer ${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"sub":"x"}').toString('base64url')}.`,
    ];
    const id = '01900000-0000-7000-8000-000000000123';
    const routes = [
      { method: 'POST' as const, url: '/v1/agents', payload: { origin: 'https://a.example.net' } },
      { method: 'GET' as const, url: '/v1/owners/me/agents' },
      { method: 'GET' as const, url: `/v1/owners/me/agents/${id}` },
      {
        method: 'PATCH' as const,
        url: `/v1/agents/${id}`,
        payload: { origin: 'https://a.example.net' },
      },
      { method: 'POST' as const, url: `/v1/agents/${id}/challenges` },
      { method: 'DELETE' as const, url: `/v1/agents/${id}` },
      { method: 'POST' as const, url: `/v1/agents/${id}/verification-attempts` },
      { method: 'GET' as const, url: `/v1/agents/${id}/verification-attempts/${id}` },
    ];
    const seen = new Set<string>();
    for (const route of routes) {
      for (const token of tokens) {
        const res = await h.api.app.inject({
          ...route,
          headers: token === undefined ? {} : { authorization: token },
        });
        expect(res.statusCode, `${route.method} ${route.url}`).toBe(401);
        const headers = Object.fromEntries(
          Object.entries(res.headers).filter(([k]) => k !== 'x-request-id' && k !== 'date'),
        );
        seen.add(JSON.stringify({ body: res.body, headers }));
      }
    }
    expect(seen.size).toBe(1);
    expect(JSON.parse(JSON.parse([...seen][0] as string).body)).toEqual(UNAUTHENTICATED_BODY);
  });
});
