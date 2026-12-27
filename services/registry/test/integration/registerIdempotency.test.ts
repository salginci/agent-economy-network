// SPDX-License-Identifier: Apache-2.0
// T038: idempotent registration (FR-014, D-017).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import {
  buildRegistryTestApp,
  newIdempotencyKey,
  type RegistryTestApp,
} from '../support/registryApp.js';

let db: TestDatabase;
let t: RegistryTestApp;

beforeAll(async () => {
  db = await startPostgres();
  t = await buildRegistryTestApp(db);
});

afterAll(async () => {
  await t?.close();
  await db?.stop();
});

async function post(origin: string, key: string, subject = 'owner-idem') {
  return t.app.inject({
    method: 'POST',
    url: '/v1/agents',
    headers: { authorization: await t.bearer(subject), 'idempotency-key': key },
    payload: { origin },
  });
}

describe('idempotent registration', () => {
  it('replays an exact repeat with the same agent and the same challenge value, creating nothing new', async () => {
    const key = newIdempotencyKey();
    const first = await post('https://idem-1.shop-demo.net', key);
    expect(first.statusCode).toBe(201);
    const agents = await db.pool.query(`SELECT count(*)::int AS n FROM agent`);
    const second = await post('https://idem-1.shop-demo.net', key);
    expect(second.statusCode).toBe(201);
    expect(second.json()).toEqual(first.json());
    const after = await db.pool.query(`SELECT count(*)::int AS n FROM agent`);
    expect(after.rows[0]).toEqual(agents.rows[0]);
    const challenges = await db.pool.query(
      `SELECT count(*)::int AS n FROM domain_challenge WHERE agent_id = $1`,
      [(first.json() as { agent: { agentId: string } }).agent.agentId],
    );
    expect(challenges.rows[0]).toEqual({ n: 1 });
  });

  it('rejects the same key with a different body as 409 IDEMPOTENCY_KEY_REUSED', async () => {
    const key = newIdempotencyKey();
    expect((await post('https://idem-2a.shop-demo.net', key)).statusCode).toBe(201);
    const reused = await post('https://idem-2b.shop-demo.net', key);
    expect(reused.statusCode).toBe(409);
    expect(reused.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
  });

  it('scopes keys per owner: the same key from another owner creates a separate agent', async () => {
    const key = newIdempotencyKey();
    const a = await post('https://idem-3.shop-demo.net', key, 'owner-p');
    const b = await post('https://idem-3.shop-demo.net', key, 'owner-q');
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect((a.json() as { agent: { agentId: string } }).agent.agentId).not.toBe(
      (b.json() as { agent: { agentId: string } }).agent.agentId,
    );
  });

  it('does not store a failed (422) registration as an idempotent result', async () => {
    const key = newIdempotencyKey();
    expect((await post('https://www.example.com', key)).statusCode).toBe(422);
    expect((await post('https://idem-4.shop-demo.net', key)).statusCode).toBe(201);
  });

  async function counts(): Promise<{ agents: number; challenges: number; attempts: number }> {
    const { rows } = await db.pool.query<{ agents: number; challenges: number; attempts: number }>(
      `SELECT (SELECT count(*)::int FROM agent) AS agents, (SELECT count(*)::int FROM domain_challenge) AS challenges,
              (SELECT count(*)::int FROM verification_attempt) AS attempts`,
    );
    return rows[0] ?? { agents: -1, challenges: -1, attempts: -1 };
  }

  it.each([
    [
      'renewal (challenge superseded and replay secret deleted)',
      `UPDATE domain_challenge SET state = 'INVALIDATED', invalidation_reason = 'SUPERSEDED', invalidated_at = now() WHERE agent_id = $1; DELETE FROM idempotency_replay_secret WHERE agent_id = $1`,
    ],
    [
      'origin change (challenge invalidated, secret still present)',
      `UPDATE domain_challenge SET state = 'INVALIDATED', invalidation_reason = 'ORIGIN_CHANGED', invalidated_at = now() WHERE agent_id = $1`,
    ],
    [
      'deactivation (challenge rows and replay secret deleted)',
      `UPDATE agent SET current_challenge_id = NULL WHERE agent_id = $1; DELETE FROM idempotency_replay_secret WHERE agent_id = $1; DELETE FROM domain_challenge WHERE agent_id = $1`,
    ],
  ])(
    'returns 409 IDEMPOTENCY_REPLAY_UNAVAILABLE after %s, creating nothing',
    async (_label, sql) => {
      const key = newIdempotencyKey();
      const first = await post('https://replay-unavailable.shop-demo.net', key, 'owner-replay');
      const agentId = (first.json() as { agent: { agentId: string } }).agent.agentId;
      const value = (first.json() as { challenge: { recordValue: string } }).challenge.recordValue;
      for (const statement of sql.split(';')) await db.pool.query(statement, [agentId]);
      const before = await counts();
      const replay = await post('https://replay-unavailable.shop-demo.net', key, 'owner-replay');
      expect(replay.statusCode).toBe(409);
      expect(replay.json()).toMatchObject({ code: 'IDEMPOTENCY_REPLAY_UNAVAILABLE' });
      expect(replay.body).not.toContain(value);
      expect(await counts()).toEqual(before);
      // A different request with the same key is still KEY_REUSED; a new key registers normally.
      const different = await post('https://replay-other.shop-demo.net', key, 'owner-replay');
      expect(different.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
      expect(
        (
          await post(
            'https://replay-unavailable.shop-demo.net',
            newIdempotencyKey(),
            'owner-replay',
          )
        ).statusCode,
      ).toBe(201);
    },
  );

  it('never stores the plaintext challenge value in any table', async () => {
    const res = await post('https://idem-5.shop-demo.net', newIdempotencyKey());
    const value = (res.json() as { challenge: { recordValue: string } }).challenge.recordValue;
    const token = value.slice('aen-verification='.length);
    const tables = [
      'agent',
      'agent_skill',
      'domain_challenge',
      'verification_attempt',
      'lifecycle_event',
      'idempotency_record',
      'idempotency_replay_secret',
      'rate_limit_bucket',
    ];
    for (const table of tables) {
      const { rows } = await db.pool.query(`SELECT row_to_json(x)::text AS r FROM ${table} x`);
      const text = rows.map((r: { r: string }) => r.r).join('\n');
      expect(text, table).not.toContain(token);
    }
  });
});
