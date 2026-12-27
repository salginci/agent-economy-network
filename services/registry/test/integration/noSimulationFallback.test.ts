// SPDX-License-Identifier: Apache-2.0
// M1: a verification is never moved between real and simulated DNS. Each challenge keeps the mode it
// was issued in, and a worker that cannot serve that mode fails the attempt.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalhostFetcher } from '../../src/egress/localhostFetcher.js';
import { createProductionFetcher } from '../../src/egress/productionFetcher.js';
import { loadConfig } from '../../src/config/config.js';
import { Metrics } from '../../src/observability/metrics.js';
import { VerificationWorker } from '../../src/worker/worker.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
});

afterAll(async () => {
  await h.close();
  await db.stop();
});

describe('no silent fallback between DNS modes', () => {
  it('fails a SIMULATED challenge in a worker without Simulated DNS, asking no real resolver', async () => {
    const reg = await h.register('http://localhost:4311');
    expect((await h.requestVerification(reg.agentId, reg.subject)).statusCode).toBe(202);
    const liveLookups: string[] = [];
    const worker = new VerificationWorker({
      pool: db.pool,
      metrics: new Metrics(),
      // Would satisfy the challenge if it were ever asked.
      resolveTxtLive: (name) => {
        liveLookups.push(name);
        return Promise.resolve([[reg.recordValue]]);
      },
      productionFetcher: createProductionFetcher(),
      localhostFetcher: createLocalhostFetcher(
        loadConfig({ AEN_ENVIRONMENT_PROFILE: 'test', AEN_LOCAL_DEVELOPMENT_ENABLED: 'true' }),
      ),
    });
    await worker.drain();
    expect(liveLookups).toEqual([]);
    const row = await db.pool.query(
      'SELECT status, result_code FROM verification_attempt WHERE agent_id = $1',
      [reg.agentId],
    );
    expect(row.rows).toEqual([{ status: 'FAILED', result_code: 'DNS_LOOKUP_FAILED' }]);
  });
});
