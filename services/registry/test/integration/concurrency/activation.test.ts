// SPDX-License-Identifier: Apache-2.0
// T053: activation concurrency (FR-019, FR-020, C-008) and deactivation precedence (FR-015).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../../support/agentFixtures.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';
import { createHarness, type Harness } from '../../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let agent: FixtureServer;

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  agent = await startHttpFixture((req) =>
    jsonResponse(buildCard(`http://${String(req.headers.host)}`)),
  );
});

afterAll(async () => {
  await agent?.close();
  await h?.close();
  await db?.stop();
});

async function prepare(origin: string) {
  const reg = await h.register(origin);
  h.zone.addTxt(reg.recordName, reg.recordValue);
  const attempt = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
    attemptId: string;
  };
  return { ...reg, attemptId: attempt.attemptId };
}

async function statusOf(table: 'agent' | 'verification_attempt', idColumn: string, id: string) {
  const { rows } = await db.pool.query(`SELECT * FROM ${table} WHERE ${idColumn} = $1`, [id]);
  return rows[0] as Record<string, unknown>;
}

describe('activation concurrency', () => {
  it('two agents racing for one origin: exactly one ACTIVE, the other ORIGIN_CONFLICT with its challenge OPEN (repeated)', async () => {
    for (let round = 0; round < 5; round++) {
      // Each round gets its own origin port so rounds are independent.
      const fixture = await startHttpFixture((req) =>
        jsonResponse(buildCard(`http://${String(req.headers.host)}`)),
      );
      try {
        const origin = `http://localhost:${fixture.port}`;
        const a = await prepare(origin);
        const b = await prepare(origin);
        // Two independent workers (as separate processes would be) claim one attempt each and are
        // released together right before the activation transaction.
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        let waiting = 0;
        const barrier = async () => {
          waiting++;
          if (waiting === 2) release();
          await gate;
        };
        const w1 = h.createWorker({ concurrency: 1, beforeActivate: barrier });
        const w2 = h.createWorker({ concurrency: 1, beforeActivate: barrier });
        await w1.runOnce();
        await w2.runOnce();
        await Promise.all([w1.drain(), w2.drain()]);
        const results = [
          await statusOf('verification_attempt', 'attempt_id', a.attemptId),
          await statusOf('verification_attempt', 'attempt_id', b.attemptId),
        ];
        expect(results.map((r) => r['result_code']).sort(), `round ${round}`).toEqual([
          'ORIGIN_CONFLICT',
          'SUCCEEDED_ACTIVATED',
        ]);
        const active = await db.pool.query(
          `SELECT count(*)::int AS n FROM agent WHERE canonical_origin = $1 AND status = 'ACTIVE'`,
          [origin],
        );
        expect(active.rows[0]).toEqual({ n: 1 });
        const loser = results.find((r) => r['result_code'] === 'ORIGIN_CONFLICT');
        const challenge = await db.pool.query(
          `SELECT state FROM domain_challenge c JOIN agent a ON a.current_challenge_id = c.challenge_id WHERE a.agent_id = $1`,
          [loser?.['agent_id']],
        );
        expect(challenge.rows[0]).toEqual({ state: 'OPEN' }); // FR-020: a conflict leaves the challenge usable
      } finally {
        await fixture.close();
      }
    }
  });

  it('an agent verifying an origin that is already ACTIVE ends with ORIGIN_CONFLICT', async () => {
    const origin = `http://localhost:${agent.port}`;
    const first = await prepare(origin);
    await h.createWorker().drain();
    expect((await statusOf('agent', 'agent_id', first.agentId))['status']).toBe('ACTIVE');
    const second = await prepare(origin);
    await h.createWorker().drain();
    expect(await statusOf('verification_attempt', 'attempt_id', second.attemptId)).toMatchObject({
      status: 'FAILED',
      result_code: 'ORIGIN_CONFLICT',
    });
    expect((await statusOf('agent', 'agent_id', second.agentId))['status']).toBe(
      'PENDING_VERIFICATION',
    );
  });

  it('concurrent duplicate verification requests create exactly one attempt', async () => {
    const reg = await h.register(`http://localhost:${agent.port + 1}`);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => h.requestVerification(reg.agentId, reg.subject)),
    );
    expect(results.filter((r) => r.statusCode === 202)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(7);
    const { rows } = await db.pool.query(
      `SELECT count(*)::int AS n FROM verification_attempt WHERE agent_id = $1`,
      [reg.agentId],
    );
    expect(rows[0]).toEqual({ n: 1 });
  });

  it('deactivation wins over a late activation: the attempt ends AGENT_DEACTIVATED and the agent stays DEACTIVATED', async () => {
    const fixture = await startHttpFixture((req) =>
      jsonResponse(buildCard(`http://${String(req.headers.host)}`)),
    );
    try {
      const reg = await prepare(`http://localhost:${fixture.port}`);
      const worker = h.createWorker({
        beforeActivate: async () => {
          // Deactivate exactly as US5 will: tombstone fields, challenge rows and replay secrets deleted.
          const client = await db.pool.connect();
          try {
            await client.query('BEGIN');
            await client.query(`SELECT 1 FROM agent WHERE agent_id = $1 FOR UPDATE`, [reg.agentId]);
            await client.query(
              `UPDATE agent SET status = 'DEACTIVATED', deactivated_at = now(), current_challenge_id = NULL, origin_kind = NULL,
               agent_card_url = NULL, card_snapshot = NULL, card_digest = NULL, a2a_protocol_version = NULL,
               ownership_truth_label = NULL, updated_at = NULL, activated_at = NULL, last_verified_at = NULL WHERE agent_id = $1`,
              [reg.agentId],
            );
            await client.query(`DELETE FROM idempotency_replay_secret WHERE agent_id = $1`, [
              reg.agentId,
            ]);
            await client.query(`DELETE FROM domain_challenge WHERE agent_id = $1`, [reg.agentId]);
            await client.query('COMMIT');
          } finally {
            client.release();
          }
        },
      });
      await worker.drain();
      expect(await statusOf('verification_attempt', 'attempt_id', reg.attemptId)).toMatchObject({
        status: 'FAILED',
        result_code: 'AGENT_DEACTIVATED',
      });
      expect((await statusOf('agent', 'agent_id', reg.agentId))['status']).toBe('DEACTIVATED');
      const skills = await db.pool.query(`SELECT 1 FROM agent_skill WHERE agent_id = $1`, [
        reg.agentId,
      ]);
      expect(skills.rowCount).toBe(0);
    } finally {
      await fixture.close();
    }
  });
});
