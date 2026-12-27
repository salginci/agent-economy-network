// SPDX-License-Identifier: Apache-2.0
// R1 (T100): the API and worker pools register exactly one idle-client error listener that logs only
// allowlisted fields and never throws.
import { Writable } from 'node:stream';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiPool } from '../../../src/main.js';
import { createLogger } from '../../../src/observability/logger.js';
import { attachPoolErrorLogger, safePoolErrorCode } from '../../../src/persistence/db.js';
import { createWorkerPool } from '../../../src/worker/main.js';

// Never connected: pg.Pool connects lazily, and nothing here runs a query.
const SECRET_URL = 'postgresql://svc_user:s3cr3t-pw@db.internal.example:5432/aen_prod';
const pools: pg.Pool[] = [];

afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.end()));
});

function capture() {
  const lines: string[] = [];
  const logger = createLogger({
    destination: new Writable({
      write(chunk: Buffer, _e, cb) {
        lines.push(chunk.toString());
        cb();
      },
    }),
  });
  return {
    logger,
    entries: () =>
      lines
        .join('')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
    raw: () => lines.join(''),
  };
}

function hostileError(code: unknown): Error {
  return Object.assign(
    new Error(
      `connection to ${SECRET_URL} failed for SELECT * FROM agent WHERE owner_subject = 'alice'`,
    ),
    {
      code,
      host: 'db.internal.example',
      password: 's3cr3t-pw',
      query: 'SELECT secret FROM vault',
      client: { connectionString: SECRET_URL, user: 'svc_user' },
      detail: 'Key (owner_subject)=(alice) already exists',
      token: 'eyJhbGciOiJFUzI1NiJ9.payload.sig',
    },
  );
}

describe.each([
  ['api', createApiPool],
  ['worker', createWorkerPool],
] as const)('%s pool', (role, factory) => {
  it('registers exactly one error listener, also when attached again', () => {
    const { logger } = capture();
    const pool = factory(SECRET_URL, logger);
    pools.push(pool);
    expect(pool.listenerCount('error')).toBe(1);
    attachPoolErrorLogger(pool, logger, role);
    attachPoolErrorLogger(pool, logger, role);
    expect(pool.listenerCount('error')).toBe(1);
  });

  it('logs an idle-client error with allowlisted fields only', () => {
    const { logger, entries, raw } = capture();
    const pool = factory(SECRET_URL, logger);
    pools.push(pool);
    expect(() =>
      pool.emit('error', hostileError('57P01'), new pg.Client({ connectionString: SECRET_URL })),
    ).not.toThrow();
    const logged = entries();
    expect(logged).toHaveLength(1);
    const entry = { ...(logged[0] as Record<string, unknown>) };
    delete entry['time'];
    expect(entry).toEqual({
      level: 50,
      service: 'aen-registry',
      serviceRole: role,
      component: 'postgres_pool',
      event: 'idle_client_error',
      errorCode: '57P01',
      msg: 'idle database client error',
    });
    for (const forbidden of [
      's3cr3t',
      'svc_user',
      'db.internal',
      'aen_prod',
      'SELECT',
      'alice',
      'eyJ',
      'stack',
      'connection to',
    ]) {
      expect(raw(), forbidden).not.toContain(forbidden);
    }
  });
});

describe('safe error codes and listener robustness', () => {
  it('passes SQLSTATEs and Node system codes through; anything else is UNKNOWN', () => {
    expect(safePoolErrorCode({ code: '57P01' })).toBe('57P01');
    expect(safePoolErrorCode({ code: 'ECONNRESET' })).toBe('ECONNRESET');
    expect(safePoolErrorCode({ code: 'ETIMEDOUT' })).toBe('ETIMEDOUT');
    for (const bad of [
      undefined,
      null,
      'x',
      {},
      { code: 42 },
      { code: "57P01'; DROP" },
      { code: SECRET_URL },
      { code: 'e1' },
    ]) {
      expect(safePoolErrorCode(bad)).toBe('UNKNOWN');
    }
  });

  it('never throws from the listener, even if the logger fails', () => {
    const pool = new pg.Pool({ connectionString: SECRET_URL });
    pools.push(pool);
    attachPoolErrorLogger(
      pool,
      {
        error: () => {
          throw new Error('logger down');
        },
      },
      'api',
    );
    expect(() => pool.emit('error', hostileError('57P01'))).not.toThrow();
  });
});
