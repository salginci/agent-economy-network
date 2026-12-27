// SPDX-License-Identifier: Apache-2.0
// Builds the real Registry server against a Testcontainers PostgreSQL 18 database for tests.
import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { IdempotencyService } from '../../src/api/idempotency.js';
import { RateLimiter, type RatePolicies } from '../../src/api/rateLimit.js';
import { registerFeatureRoutes } from '../../src/api/routes/index.js';
import { buildServer } from '../../src/api/server.js';
import { createJwtPrincipalVerifier } from '../../src/auth/principal.js';
import { createReplaySecretCipher } from '../../src/crypto/replaySecret.js';
import { loadSpecialUseRegistry } from '../../src/domain/origin/specialUseRegistry.js';
import { createLogger } from '../../src/observability/logger.js';
import { Metrics } from '../../src/observability/metrics.js';
import type { TestDatabase } from './postgres.js';
import { auditResponse } from './contractAudit.js';
import { createTestIssuer, type TestIssuer } from './auth.js';

export interface RegistryTestApp {
  readonly app: FastifyInstance;
  readonly issuer: TestIssuer;
  readonly metrics: Metrics;
  readonly logs: () => string;
  /** Bearer header for a given owner subject. */
  bearer(subject?: string): Promise<string>;
  close(): Promise<void>;
}

export interface RegistryTestAppOptions {
  readonly localDevelopmentEnabled?: boolean;
  readonly simulatedDnsEnabled?: boolean;
  readonly ratePolicies?: RatePolicies;
  readonly cursorSigningKey?: Buffer;
  /** Clock for the rate limiter (tests that cross fixed windows deterministically). */
  readonly rateLimiterNow?: () => Date;
  readonly signingKeys?: 'optional' | 'required';
  readonly registryOrigin?: string;
}

export async function buildRegistryTestApp(
  db: TestDatabase,
  options: RegistryTestAppOptions = {},
): Promise<RegistryTestApp> {
  const issuer = await createTestIssuer();
  const metrics = new Metrics();
  const chunks: string[] = [];
  const logger = createLogger({
    level: 'info',
    destination: new Writable({
      write(chunk: Buffer, _e, cb) {
        chunks.push(chunk.toString());
        cb();
      },
    }),
  });
  // The API runs with only the rights the migrations grant, as it does when deployed (D-068).
  const pool = new pg.Pool({
    connectionString: db.connectionUri,
    options: '-c role=aen_registry_app',
    max: 10,
  });
  const deps = {
    pool,
    rateLimiter: new RateLimiter({
      metrics,
      ...(options.ratePolicies ? { policies: options.ratePolicies } : {}),
      ...(options.rateLimiterNow ? { now: options.rateLimiterNow } : {}),
    }),
    idempotency: new IdempotencyService({
      cipher: createReplaySecretCipher({
        activeKeyId: 'test-k1',
        keys: new Map([['test-k1', randomBytes(32)]]),
      }),
    }),
    specialUseRegistry: loadSpecialUseRegistry(),
    cursorSigningKey: options.cursorSigningKey ?? randomBytes(32),
    metrics,
    localDevelopmentEnabled: options.localDevelopmentEnabled ?? false,
    simulatedDnsEnabled: options.simulatedDnsEnabled ?? false,
    signingKeys: options.signingKeys ?? 'optional',
    registryOrigin: options.registryOrigin ?? 'https://registry.aen-demo.net',
  };
  const app = await buildServer({
    logger,
    principalVerifier: createJwtPrincipalVerifier({
      issuers: [issuer.issuer],
      audience: issuer.audience,
      keyResolver: issuer.keyResolver,
    }),
    registerRoutes: (server) => registerFeatureRoutes(server, deps),
  });
  // T096: every response served by a test app is checked against the contract.
  app.addHook('onSend', async (request, reply, payload) => {
    const type = reply.getHeader('content-type');
    auditResponse(
      request.method,
      request.url,
      reply.statusCode,
      typeof type === 'string' ? type : undefined,
      payload,
    );
    return payload;
  });
  await app.ready();
  return {
    app,
    issuer,
    metrics,
    logs: () => chunks.join(''),
    async bearer(subject = 'owner-1') {
      return `Bearer ${await issuer.sign({ subject })}`;
    },
    close: async () => {
      await app.close();
      await pool.end();
    },
  };
}

/** A fresh, valid Idempotency-Key. */
export function newIdempotencyKey(): string {
  return `idem-${randomUUID()}`;
}
