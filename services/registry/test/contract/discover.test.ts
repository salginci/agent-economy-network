// SPDX-License-Identifier: Apache-2.0
// T072: discoverAgents matches contracts/openapi.yaml (200 page, empty page, 400 INVALID_CURSOR, 429).
import { afterAll, beforeAll, describe, it } from 'vitest';
import { insertActiveAgent } from '../support/fixtures.js';
import { loadContractValidator } from '../support/openapiValidator.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { buildRegistryTestApp, type RegistryTestApp } from '../support/registryApp.js';

let db: TestDatabase;
let t: RegistryTestApp;
const contract = loadContractValidator();

beforeAll(async () => {
  db = await startPostgres();
  t = await buildRegistryTestApp(db);
  for (let i = 0; i < 3; i++)
    await insertActiveAgent(db.pool, { skills: [{ id: 'contract-skill', tags: ['contract'] }] });
});

afterAll(async () => {
  await t?.close();
  await db?.stop();
});

function check(
  status: number,
  res: { statusCode: number; json: () => unknown; headers: Record<string, unknown> },
) {
  if (res.statusCode !== status)
    throw new Error(`expected ${status}, got ${res.statusCode}: ${res.json() as string}`);
  contract.assertResponse({
    operationId: 'discoverAgents',
    status,
    body: res.json(),
    contentType: String(res.headers['content-type']),
  });
}

describe('discoverAgents contract', () => {
  it('200 page with nextCursor, then the final page', async () => {
    const first = await t.app.inject({
      method: 'GET',
      url: '/v1/agents?skillId=contract-skill&limit=2',
      remoteAddress: '198.51.100.31',
    });
    check(200, first);
    const cursor = (first.json() as { nextCursor: string }).nextCursor;
    check(
      200,
      await t.app.inject({
        method: 'GET',
        url: `/v1/agents?skillId=contract-skill&limit=2&cursor=${encodeURIComponent(cursor)}`,
        remoteAddress: '198.51.100.31',
      }),
    );
  });

  it('200 empty page', async () => {
    check(
      200,
      await t.app.inject({
        method: 'GET',
        url: '/v1/agents?skillId=no-such-skill',
        remoteAddress: '198.51.100.32',
      }),
    );
  });

  it('400 INVALID_CURSOR', async () => {
    check(
      400,
      await t.app.inject({
        method: 'GET',
        url: '/v1/agents?cursor=forged.cursor',
        remoteAddress: '198.51.100.33',
      }),
    );
  });

  it('429 RATE_LIMITED', async () => {
    let last;
    for (let i = 0; i < 21; i++)
      last = await t.app.inject({
        method: 'GET',
        url: '/v1/agents',
        remoteAddress: '198.51.100.34',
      });
    if (!last) throw new Error('no response');
    check(429, last);
  });
});
