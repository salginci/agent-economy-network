// SPDX-License-Identifier: Apache-2.0
// T036: registerAgent responses match contracts/openapi.yaml (201, 400, 401, 409, 422, 429).
import { afterAll, beforeAll, describe, it } from 'vitest';
import { loadContractValidator } from '../support/openapiValidator.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import {
  buildRegistryTestApp,
  newIdempotencyKey,
  type RegistryTestApp,
} from '../support/registryApp.js';

let db: TestDatabase;
let t: RegistryTestApp;
const contract = loadContractValidator();

beforeAll(async () => {
  db = await startPostgres();
  t = await buildRegistryTestApp(db, {
    ratePolicies: { registration_owner: [{ limit: 3, windowSeconds: 3600 }] },
  });
});

afterAll(async () => {
  await t?.close();
  await db?.stop();
});

function check(
  status: number,
  res: { statusCode: number; json: () => unknown; headers: Record<string, unknown> },
): void {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}`);
  contract.assertResponse({
    operationId: 'registerAgent',
    status,
    body: res.json(),
    contentType: String(res.headers['content-type']),
  });
}

describe('registerAgent contract', () => {
  it('201 AgentWithChallenge', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/agents',
      headers: {
        authorization: await t.bearer('contract-201'),
        'idempotency-key': newIdempotencyKey(),
      },
      payload: { origin: 'https://contract.shop-demo.net' },
    });
    check(201, res);
  });

  it('400 UNKNOWN_FIELD and missing Idempotency-Key', async () => {
    const auth = await t.bearer('contract-400');
    check(
      400,
      await t.app.inject({
        method: 'POST',
        url: '/v1/agents',
        headers: { authorization: auth, 'idempotency-key': newIdempotencyKey() },
        payload: { origin: 'https://x.shop-demo.net', owner_id: 'x' },
      }),
    );
    check(
      400,
      await t.app.inject({
        method: 'POST',
        url: '/v1/agents',
        headers: { authorization: auth },
        payload: { origin: 'https://x.shop-demo.net' },
      }),
    );
  });

  it('401 UNAUTHENTICATED', async () => {
    check(
      401,
      await t.app.inject({
        method: 'POST',
        url: '/v1/agents',
        headers: { 'idempotency-key': newIdempotencyKey() },
        payload: { origin: 'https://x.shop-demo.net' },
      }),
    );
  });

  it('409 IDEMPOTENCY_KEY_REUSED', async () => {
    const auth = await t.bearer('contract-409');
    const key = newIdempotencyKey();
    await t.app.inject({
      method: 'POST',
      url: '/v1/agents',
      headers: { authorization: auth, 'idempotency-key': key },
      payload: { origin: 'https://first.shop-demo.net' },
    });
    check(
      409,
      await t.app.inject({
        method: 'POST',
        url: '/v1/agents',
        headers: { authorization: auth, 'idempotency-key': key },
        payload: { origin: 'https://second.shop-demo.net' },
      }),
    );
  });

  it('409 IDEMPOTENCY_REPLAY_UNAVAILABLE', async () => {
    const auth = await t.bearer('contract-409-replay');
    const key = newIdempotencyKey();
    const first = await t.app.inject({
      method: 'POST',
      url: '/v1/agents',
      headers: { authorization: auth, 'idempotency-key': key },
      payload: { origin: 'https://replay-gone.shop-demo.net' },
    });
    const agentId = (first.json() as { agent: { agentId: string } }).agent.agentId;
    await db.pool.query(`DELETE FROM idempotency_replay_secret WHERE agent_id = $1`, [agentId]);
    check(
      409,
      await t.app.inject({
        method: 'POST',
        url: '/v1/agents',
        headers: { authorization: auth, 'idempotency-key': key },
        payload: { origin: 'https://replay-gone.shop-demo.net' },
      }),
    );
  });

  it('422 ORIGIN_INVALID with a reason', async () => {
    check(
      422,
      await t.app.inject({
        method: 'POST',
        url: '/v1/agents',
        headers: {
          authorization: await t.bearer('contract-422'),
          'idempotency-key': newIdempotencyKey(),
        },
        payload: { origin: 'https://www.example.com' },
      }),
    );
  });

  it('429 RATE_LIMITED', async () => {
    const auth = await t.bearer('contract-429');
    let last;
    for (let i = 0; i < 4; i++) {
      last = await t.app.inject({
        method: 'POST',
        url: '/v1/agents',
        headers: { authorization: auth, 'idempotency-key': newIdempotencyKey() },
        payload: { origin: `https://rl-${i}.shop-demo.net` },
      });
    }
    if (!last) throw new Error('no response');
    check(429, last);
  });
});
