// SPDX-License-Identifier: Apache-2.0
// T068: getPublicAgentProfile matches contracts/openapi.yaml (200 AgentPublicProfile, 404, 429).
import { afterAll, beforeAll, describe, it } from 'vitest';
import { activateLocalAgent } from '../support/activeAgent.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { loadContractValidator } from '../support/openapiValidator.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let fixture: FixtureServer;
const contract = loadContractValidator();

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  fixture = await startHttpFixture((req) =>
    jsonResponse(buildCard(`http://${String(req.headers.host)}`)),
  );
});

afterAll(async () => {
  await fixture?.close();
  await h?.close();
  await db?.stop();
});

function check(
  status: number,
  res: { statusCode: number; json: () => unknown; headers: Record<string, unknown> },
) {
  if (res.statusCode !== status)
    throw new Error(`expected ${status}, got ${res.statusCode}: ${JSON.stringify(res.json())}`);
  contract.assertResponse({
    operationId: 'getPublicAgentProfile',
    status,
    body: res.json(),
    contentType: String(res.headers['content-type']),
  });
}

describe('getPublicAgentProfile contract', () => {
  it('200 AgentPublicProfile for an ACTIVE agent', async () => {
    const reg = await activateLocalAgent(h, fixture);
    check(
      200,
      await h.api.app.inject({
        method: 'GET',
        url: `/v1/agents/${reg.agentId}`,
        remoteAddress: '198.51.100.1',
      }),
    );
  });

  it('404 problem for unknown and non-ACTIVE agents', async () => {
    check(
      404,
      await h.api.app.inject({
        method: 'GET',
        url: '/v1/agents/00000000-0000-7000-8000-000000000000',
        remoteAddress: '198.51.100.2',
      }),
    );
    const pending = await h.register('http://localhost:18999');
    check(
      404,
      await h.api.app.inject({
        method: 'GET',
        url: `/v1/agents/${pending.agentId}`,
        remoteAddress: '198.51.100.2',
      }),
    );
  });

  it('429 problem with Retry-After', async () => {
    let last;
    for (let i = 0; i < 21; i++)
      last = await h.api.app.inject({
        method: 'GET',
        url: '/v1/agents/not-a-uuid',
        remoteAddress: '198.51.100.3',
      });
    if (!last) throw new Error('no response');
    check(429, last);
    if (!last.headers['retry-after']) throw new Error('missing Retry-After');
  });
});
