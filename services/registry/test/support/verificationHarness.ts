// SPDX-License-Identifier: Apache-2.0
// Wires the Registry API, a verification worker and local fixtures for US2 tests.
// Local-mode agents (http://localhost:<port>) use the Simulated DNS zone and the real loopback-only
// fetcher. Production-mode agents use a scripted resolver, a local TLS fixture and the test-only
// policy/port/CA seams of the production fetcher. No real DNS or external HTTP is used.
import type { Logger } from 'pino';
import { loadConfig } from '../../src/config/config.js';
import { SimulatedDnsZone, createSimulatedTxtResolve } from '../../src/dns/simulatedDns.js';
import { createLoopbackOnlyPolicy } from '../../src/egress/addressPolicy.js';
import { createLocalhostFetcher } from '../../src/egress/localhostFetcher.js';
import { createTestHttpsFetcher } from './testFetchers.js';
import { Metrics } from '../../src/observability/metrics.js';
import type { ClaimedAttempt } from '../../src/worker/claim.js';
import { VerificationWorker, type WorkerOptions } from '../../src/worker/worker.js';
import type { TestDatabase } from './postgres.js';
import {
  buildRegistryTestApp,
  newIdempotencyKey,
  type RegistryTestApp,
  type RegistryTestAppOptions,
} from './registryApp.js';
import { TestResolver } from './testResolver.js';

export interface Registration {
  readonly agentId: string;
  readonly origin: string;
  readonly recordName: string;
  readonly recordValue: string;
  readonly subject: string;
}

export interface Harness {
  readonly api: RegistryTestApp;
  readonly zone: SimulatedDnsZone;
  readonly resolver: TestResolver;
  readonly metrics: Metrics;
  createWorker(
    options?: WorkerOptions & {
      beforeActivate?: (c: ClaimedAttempt) => Promise<void>;
      httpsPort?: number;
      ca?: string;
      logger?: Logger;
    },
  ): VerificationWorker;
  register(origin: string, subject?: string): Promise<Registration>;
  requestVerification(
    agentId: string,
    subject: string,
  ): Promise<{ statusCode: number; json: () => unknown; headers: Record<string, unknown> }>;
  close(): Promise<void>;
}

let subjectCounter = 0;

export async function createHarness(
  db: TestDatabase,
  options: {
    simulatedDns?: boolean;
    /** Feature 002 (additive): rate-limit policy and clock seams passed to the test app (D-041). */
    appOptions?: Pick<
      RegistryTestAppOptions,
      'ratePolicies' | 'rateLimiterNow' | 'signingKeys' | 'registryOrigin'
    >;
  } = {},
): Promise<Harness> {
  const simulated = options.simulatedDns ?? true;
  const api = await buildRegistryTestApp(db, {
    ...options.appOptions,
    localDevelopmentEnabled: true,
    simulatedDnsEnabled: simulated,
  });
  const zone = new SimulatedDnsZone();
  const resolver = new TestResolver().setAddresses('localhost', [
    { address: '127.0.0.1', family: 4 },
  ]);
  const metrics = new Metrics();
  const config = loadConfig({
    AEN_ENVIRONMENT_PROFILE: 'test',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_DNS_SIMULATED_ENABLED: 'true',
  });
  return {
    api,
    zone,
    resolver,
    metrics,
    createWorker(o = {}) {
      return new VerificationWorker(
        {
          pool: db.pool,
          metrics,
          resolveTxtLive: (name) => resolver.resolveTxt(name),
          resolveTxtSimulated: createSimulatedTxtResolve(config, zone),
          productionFetcher: createTestHttpsFetcher({
            resolve: (h) => resolver.lookupAll(h),
            addressPolicy: createLoopbackOnlyPolicy(),
            ...(o.ca !== undefined ? { ca: o.ca } : {}),
            ...(o.httpsPort !== undefined ? { connectPortOverride: o.httpsPort } : {}),
          }),
          localhostFetcher: createLocalhostFetcher(config, {
            resolve: (h) => resolver.lookupAll(h),
          }),
          ...(o.beforeActivate ? { beforeActivate: o.beforeActivate } : {}),
          ...(o.logger ? { logger: o.logger } : {}),
        },
        o,
      );
    },
    async register(origin, subject = `owner-v-${++subjectCounter}`) {
      const res = await api.app.inject({
        method: 'POST',
        url: '/v1/agents',
        headers: {
          authorization: await api.bearer(subject),
          'idempotency-key': newIdempotencyKey(),
        },
        payload: { origin },
      });
      if (res.statusCode !== 201)
        throw new Error(`registration failed: ${res.statusCode} ${res.body}`);
      const body = res.json() as {
        agent: { agentId: string; origin: string };
        challenge: { recordName: string; recordValue: string };
      };
      return {
        agentId: body.agent.agentId,
        origin: body.agent.origin,
        recordName: body.challenge.recordName,
        recordValue: body.challenge.recordValue,
        subject,
      };
    },
    async requestVerification(agentId, subject) {
      return api.app.inject({
        method: 'POST',
        url: `/v1/agents/${agentId}/verification-attempts`,
        headers: { authorization: await api.bearer(subject) },
      });
    },
    close: () => api.close(),
  };
}
