// SPDX-License-Identifier: Apache-2.0
// T050: requestVerification and getVerificationAttempt match contracts/openapi.yaml.
import { afterAll, beforeAll, describe, it } from 'vitest';
import { loadContractValidator } from '../support/openapiValidator.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
const contract = loadContractValidator();

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
});

afterAll(async () => {
  await h?.close();
  await db?.stop();
});

function check(
  operationId: string,
  status: number,
  res: { statusCode: number; json: () => unknown; headers: Record<string, unknown> },
) {
  if (res.statusCode !== status) throw new Error(`expected ${status}, got ${res.statusCode}`);
  contract.assertResponse({
    operationId,
    status,
    body: res.json(),
    contentType: String(res.headers['content-type']),
  });
}

describe('verification contract', () => {
  it('202 new attempt, 200 existing attempt, and the attempt resource', async () => {
    const reg = await h.register('http://localhost:18001');
    const auth = await h.api.bearer(reg.subject);
    const first = await h.api.app.inject({
      method: 'POST',
      url: `/v1/agents/${reg.agentId}/verification-attempts`,
      headers: { authorization: auth },
    });
    check('requestVerification', 202, first);
    check(
      'requestVerification',
      200,
      await h.api.app.inject({
        method: 'POST',
        url: `/v1/agents/${reg.agentId}/verification-attempts`,
        headers: { authorization: auth },
      }),
    );
    const attemptId = (first.json() as { attemptId: string }).attemptId;
    check(
      'getVerificationAttempt',
      200,
      await h.api.app.inject({
        method: 'GET',
        url: `/v1/agents/${reg.agentId}/verification-attempts/${attemptId}`,
        headers: { authorization: auth },
      }),
    );
  });

  it('401, 404 and 409 problem shapes', async () => {
    const reg = await h.register('http://localhost:18002');
    check(
      'requestVerification',
      401,
      await h.api.app.inject({
        method: 'POST',
        url: `/v1/agents/${reg.agentId}/verification-attempts`,
      }),
    );
    check(
      'requestVerification',
      404,
      await h.api.app.inject({
        method: 'POST',
        url: `/v1/agents/${reg.agentId}/verification-attempts`,
        headers: { authorization: await h.api.bearer('someone-else') },
      }),
    );
    check(
      'getVerificationAttempt',
      404,
      await h.api.app.inject({
        method: 'GET',
        url: `/v1/agents/${reg.agentId}/verification-attempts/00000000-0000-7000-8000-000000000000`,
        headers: { authorization: await h.api.bearer(reg.subject) },
      }),
    );
    await db.pool.query(
      `UPDATE domain_challenge SET issued_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE agent_id = $1`,
      [reg.agentId],
    );
    check(
      'requestVerification',
      409,
      await h.api.app.inject({
        method: 'POST',
        url: `/v1/agents/${reg.agentId}/verification-attempts`,
        headers: { authorization: await h.api.bearer(reg.subject) },
      }),
    );
  });
});
