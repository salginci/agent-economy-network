// SPDX-License-Identifier: Apache-2.0
// T031 behaviour: uniform 401, unknown-field rejection, problem mapping, generic 500, 404.
// Runs the real server bootstrap with in-memory injection (no network, no database).
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../../../src/api/server.js';
import { ProblemError } from '../../../src/api/problems.js';
import { createJwtPrincipalVerifier } from '../../../src/auth/principal.js';
import { createLogger } from '../../../src/observability/logger.js';
import { createTestIssuer, type TestIssuer } from '../../support/auth.js';
import { loadContractValidator } from '../../support/openapiValidator.js';

let app: FastifyInstance;
let issuer: TestIssuer;
const logChunks: string[] = [];

function fakeDatabaseError(): Error {
  const err = new Error(
    'duplicate key value violates unique constraint "agent_active_origin_unique"',
  ) as Error & Record<string, unknown>;
  err['code'] = '23505';
  err['constraint'] = 'agent_active_origin_unique';
  err['detail'] = 'Key (canonical_origin)=(https://secret-origin.example) already exists.';
  err['query'] = 'INSERT INTO agent (agent_id, owner_subject) VALUES ($1, $2)';
  return err;
}

beforeAll(async () => {
  issuer = await createTestIssuer();
  const logger = createLogger({
    level: 'error',
    destination: new Writable({
      write(chunk: Buffer, _e, cb) {
        logChunks.push(chunk.toString());
        cb();
      },
    }),
  });
  app = await buildServer({
    logger,
    principalVerifier: createJwtPrincipalVerifier({
      issuers: [issuer.issuer],
      audience: issuer.audience,
      keyResolver: issuer.keyResolver,
    }),
    registerRoutes(server) {
      server.post(
        '/test/owner',
        {
          config: { auth: 'owner' },
          schema: {
            body: {
              type: 'object',
              additionalProperties: false,
              required: ['origin'],
              properties: { origin: { type: 'string', maxLength: 50 } },
            },
          },
        },
        async (request) => ({ owner: request.principal }),
      );
      server.get('/test/problem', async () => {
        throw new ProblemError('RATE_LIMITED', { retryAfterSeconds: 42 });
      });
      server.get('/test/crash', async () => {
        throw new Error('boom: internal state at /srv/registry/secret.ts:12 SELECT * FROM agent');
      });
      server.get('/test/db', async () => {
        throw fakeDatabaseError();
      });
    },
  });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('authentication (G3c)', () => {
  it('passes the (iss, sub) principal to owner routes', async () => {
    const token = await issuer.sign({ subject: 'owner-7' });
    const res = await app.inject({
      method: 'POST',
      url: '/test/owner',
      headers: { authorization: `Bearer ${token}` },
      payload: { origin: 'https://a.test' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ owner: { issuer: issuer.issuer, subject: 'owner-7' } });
  });

  it('returns a byte-identical 401 for every authentication failure, before body validation', async () => {
    const headersList: (string | undefined)[] = [
      undefined,
      'Basic abc',
      'Bearer not.a.jwt',
      `Bearer ${await issuer.sign({ audience: 'other' })}`,
      `Bearer ${await issuer.sign({ issuer: 'https://other.invalid' })}`,
      `Bearer ${await issuer.sign({ expiresInSeconds: -3600 })}`,
      `Bearer ${await issuer.sign({ notBeforeInSeconds: 3600 })}`,
      `Bearer ${await issuer.sign({ kid: 'unknown' })}`,
    ];
    const bodies = new Set<string>();
    for (const authorization of headersList) {
      const res = await app.inject({
        method: 'POST',
        url: '/test/owner',
        headers: authorization === undefined ? {} : { authorization },
        payload: { unexpected: true }, // invalid body: auth must fail first
      });
      expect(res.statusCode).toBe(401);
      expect(res.headers['content-type']).toContain('application/problem+json');
      bodies.add(res.body);
    }
    expect(bodies.size).toBe(1);
    const body = JSON.parse([...bodies][0] ?? '{}') as Record<string, unknown>;
    expect(body['code']).toBe('UNAUTHENTICATED');
    expect(Object.keys(body).sort()).toEqual(['code', 'status', 'title', 'type']);
    loadContractValidator().assertResponse({
      operationId: 'registerAgent',
      status: 401,
      body,
      contentType: 'application/problem+json',
    });
  });
});

describe('request validation', () => {
  it('rejects unknown fields (including owner identifiers) with UNKNOWN_FIELD', async () => {
    const token = await issuer.sign();
    const res = await app.inject({
      method: 'POST',
      url: '/test/owner',
      headers: { authorization: `Bearer ${token}` },
      payload: { origin: 'https://a.test', owner_id: 'someone' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      code: 'UNKNOWN_FIELD',
      errors: [{ field: '/owner_id', message: 'unknown field' }],
    });
    loadContractValidator().assertResponse({
      operationId: 'registerAgent',
      status: 400,
      body: res.json(),
      contentType: 'application/problem+json',
    });
  });

  it('rejects other schema violations and malformed JSON with VALIDATION_FAILED', async () => {
    const token = await issuer.sign();
    const tooLong = await app.inject({
      method: 'POST',
      url: '/test/owner',
      headers: { authorization: `Bearer ${token}` },
      payload: { origin: 'x'.repeat(51) },
    });
    expect(tooLong.statusCode).toBe(400);
    expect(tooLong.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    const malformed = await app.inject({
      method: 'POST',
      url: '/test/owner',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: '{"origin":',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({
      type: expect.any(String),
      title: 'Request validation failed',
      status: 400,
      code: 'VALIDATION_FAILED',
    });
  });
});

describe('error mapping', () => {
  it('renders ProblemError with its contract code and Retry-After', async () => {
    const res = await app.inject({ method: 'GET', url: '/test/problem' });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('42');
    expect(res.json()).toMatchObject({ code: 'RATE_LIMITED', status: 429 });
  });

  it('returns a generic 500 INTERNAL_ERROR for unexpected and database errors, with no internal detail (G3a)', async () => {
    for (const url of ['/test/crash', '/test/db']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode).toBe(500);
      const body = res.json() as Record<string, unknown>;
      expect(body).toEqual({
        type: expect.any(String),
        title: 'Internal server error',
        status: 500,
        code: 'INTERNAL_ERROR',
      });
      for (const leak of [
        'boom',
        'SELECT',
        'INSERT',
        'secret',
        'agent_active_origin_unique',
        'stack',
        '/srv/',
        'duplicate key',
      ]) {
        expect(res.body).not.toContain(leak);
      }
      loadContractValidator().assertResponse({
        operationId: 'registerAgent',
        status: 500,
        body,
        contentType: 'application/problem+json',
      });
    }
  });

  it('records the diagnostic only in the redacted server log', () => {
    const log = logChunks.join('');
    expect(log).toContain('unhandled error');
    expect(log).toContain('boom'); // the diagnostic is kept server-side
    expect(log).not.toContain('https://secret-origin.example'); // err.detail is redacted
    expect(log).not.toContain('INSERT INTO agent'); // err.query is redacted
  });

  it('returns the NOT_FOUND problem for unknown routes', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/does-not-exist' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'NOT_FOUND', status: 404 });
    loadContractValidator().assertResponse({
      operationId: 'getPublicAgentProfile',
      status: 404,
      body: res.json(),
      contentType: 'application/problem+json',
    });
  });
});
