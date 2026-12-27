// SPDX-License-Identifier: Apache-2.0
// T083: deactivation always wins over verification (FR-015, FR-016, D-012; US-005 scenario 8).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writeLifecycleEvent } from '../../../src/observability/lifecycleEvents.js';
import { claimNextAttempt, type ClaimedAttempt } from '../../../src/worker/claim.js';
import { executeAttempt } from '../../../src/worker/executeAttempt.js';
import { reapExpiredLeases } from '../../../src/worker/leaseReaper.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../../support/agentFixtures.js';
import { ownerClient, type OwnerCall } from '../../support/ownerClient.js';
import { startPostgres, type TestDatabase } from '../../support/postgres.js';
import { createHarness, type Harness } from '../../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let call: OwnerCall;
let fixture: FixtureServer;

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  call = ownerClient(h.api);
  fixture = await startHttpFixture((req) =>
    jsonResponse(buildCard(`http://${String(req.headers.host)}`)),
  );
});

afterAll(async () => {
  await fixture?.close();
  await h?.close();
  await db?.stop();
});

async function prepare() {
  const reg = await h.register(`http://localhost:${fixture.port}`);
  h.zone.addTxt(reg.recordName, reg.recordValue);
  const attempt = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
    attemptId: string;
  };
  return { reg, attemptId: attempt.attemptId };
}

async function expectDeactivatedAndHidden(agentId: string) {
  expect(
    (await db.pool.query('SELECT status, card_snapshot FROM agent WHERE agent_id = $1', [agentId]))
      .rows[0],
  ).toEqual({ status: 'DEACTIVATED', card_snapshot: null });
  expect(
    Number(
      (await db.pool.query('SELECT count(*) AS n FROM agent_skill WHERE agent_id = $1', [agentId]))
        .rows[0]?.n,
    ),
  ).toBe(0);
  expect(
    (
      await h.api.app.inject({
        method: 'GET',
        url: `/v1/agents/${agentId}`,
        remoteAddress: '198.51.100.40',
      })
    ).statusCode,
  ).toBe(404);
  const disc = (
    await h.api.app.inject({
      method: 'GET',
      url: '/v1/agents?limit=50',
      remoteAddress: '198.51.100.41',
    })
  ).json() as { data: { agentId: string }[] };
  expect(disc.data.map((a) => a.agentId)).not.toContain(agentId);
}

describe('deactivation vs a verification attempt', () => {
  it('a QUEUED attempt ends AGENT_DEACTIVATED', async () => {
    const { reg, attemptId } = await prepare();
    await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null });
    await h.createWorker().drain();
    expect(
      (
        await db.pool.query(
          'SELECT status, result_code FROM verification_attempt WHERE attempt_id = $1',
          [attemptId],
        )
      ).rows[0],
    ).toEqual({ status: 'FAILED', result_code: 'AGENT_DEACTIVATED' });
    await expectDeactivatedAndHidden(reg.agentId);
  });

  it('a RUNNING attempt (worker paused at the pre-activation hook) ends AGENT_DEACTIVATED', async () => {
    const { reg, attemptId } = await prepare();
    let deleted = 0;
    await h
      .createWorker({
        beforeActivate: async () => {
          deleted = (
            await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null })
          ).statusCode;
        },
      })
      .drain();
    expect(deleted).toBe(200);
    expect(
      (
        await db.pool.query(
          'SELECT status, result_code, challenge_id, checked_origin, lease_expires_at FROM verification_attempt WHERE attempt_id = $1',
          [attemptId],
        )
      ).rows[0],
    ).toEqual({
      status: 'FAILED',
      result_code: 'AGENT_DEACTIVATED',
      challenge_id: null,
      checked_origin: null,
      lease_expires_at: null,
    });
    await expectDeactivatedAndHidden(reg.agentId);
  });

  it('deactivation racing the activation commit always ends DEACTIVATED and undiscoverable', async () => {
    const outcomes = new Set<string>();
    for (let i = 0; i < 6; i++) {
      const { reg, attemptId } = await prepare();
      let pending: Promise<unknown> = Promise.resolve();
      await h
        .createWorker({
          beforeActivate: async () => {
            // Start the DELETE without waiting, so it races the activation transaction.
            pending = call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, {
              idempotencyKey: null,
            });
            if (i % 2 === 0) await new Promise((r) => setImmediate(r));
          },
        })
        .drain();
      await pending;
      const attempt = (
        await db.pool.query<{ status: string; result_code: string }>(
          'SELECT status, result_code FROM verification_attempt WHERE attempt_id = $1',
          [attemptId],
        )
      ).rows[0];
      outcomes.add(`${attempt?.status}:${attempt?.result_code}`);
      expect(['SUCCEEDED:SUCCEEDED_ACTIVATED', 'FAILED:AGENT_DEACTIVATED']).toContain(
        `${attempt?.status}:${attempt?.result_code}`,
      );
      await expectDeactivatedAndHidden(reg.agentId);
      // Deactivation after a winning activation still records the transition from ACTIVE.
      const ev = (
        await db.pool.query<{ from_status: string }>(
          `SELECT from_status FROM lifecycle_event WHERE agent_id = $1 AND event_type = 'AGENT_DEACTIVATED'`,
          [reg.agentId],
        )
      ).rows;
      expect(ev).toHaveLength(1);
      expect(ev[0]?.from_status).toBe(
        attempt?.status === 'SUCCEEDED' ? 'ACTIVE' : 'PENDING_VERIFICATION',
      );
    }
    expect(outcomes.size).toBeGreaterThanOrEqual(1);
  });
});

describe('lock ordering with attempt-first writers (worker failure path, lease reaper)', () => {
  it('deactivation and a concurrent attempt failure both commit without deadlock', async () => {
    const { reg, attemptId } = await prepare();
    // Mimic failAttempt / the lease reaper: lock and update the attempt row, then write a lifecycle
    // event (whose FK check needs a KEY SHARE lock on the agent row).
    const writer = await db.pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(
        'SELECT status FROM verification_attempt WHERE attempt_id = $1 FOR UPDATE',
        [attemptId],
      );
      await writer.query(
        'UPDATE verification_attempt SET truth_label = truth_label WHERE attempt_id = $1',
        [attemptId],
      );
      // Deactivation takes the agent row lock, then waits for the attempt row.
      const deactivation = call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, {
        idempotencyKey: null,
      });
      for (let i = 0; i < 200; i++) {
        const { rows } = await db.pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'UPDATE verification_attempt%' AND pid <> pg_backend_pid()`,
        );
        if ((rows[0]?.n ?? 0) > 0) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      await writeLifecycleEvent(writer, {
        agentId: reg.agentId,
        eventType: 'VERIFICATION_FAILED',
        actorType: 'SYSTEM',
        truthLabel: 'SIMULATED',
        attemptId,
        attemptStatus: 'FAILED',
        resultCode: 'DNS_RECORD_NOT_FOUND',
      });
      await writer.query('COMMIT');
      const res = await deactivation;
      expect(res.statusCode).toBe(200);
      await expectDeactivatedAndHidden(reg.agentId);
    } finally {
      writer.release();
    }
  });
});

// D-030: deactivation terminates outstanding attempts in its own transaction.
describe('deactivation terminates outstanding attempts (D-030)', () => {
  type AttemptRow = {
    status: string;
    result_code: string | null;
    attempt_number: number | null;
    finished_at: Date | null;
    challenge_id: string | null;
    checked_origin: string | null;
    lease_expires_at: Date | null;
  };
  const attemptRow = async (attemptId: string): Promise<AttemptRow> =>
    (
      await db.pool.query<AttemptRow>(
        'SELECT status, result_code, attempt_number, finished_at, challenge_id, checked_origin, lease_expires_at FROM verification_attempt WHERE attempt_id = $1',
        [attemptId],
      )
    ).rows[0] as AttemptRow;
  const events = async (agentId: string) =>
    (
      await db.pool.query<{
        event_type: string;
        attempt_id: string | null;
        attempt_number: number | null;
        result_code: string | null;
        actor_type: string;
      }>(
        `SELECT event_type, attempt_id, attempt_number, result_code, actor_type FROM lifecycle_event WHERE agent_id = $1 ORDER BY occurred_at, event_id`,
        [agentId],
      )
    ).rows;
  const failedEventsFor = async (agentId: string, attemptId: string) =>
    (await events(agentId)).filter(
      (e) => e.event_type === 'VERIFICATION_FAILED' && e.attempt_id === attemptId,
    );
  const deactivate = (reg: { agentId: string; subject: string }) =>
    call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null });

  /** Claims the next attempt as the worker would (RUNNING with a lease), without executing it. */
  async function claimOnly(): Promise<ClaimedAttempt> {
    const claim = await claimNextAttempt(db.pool, { busyHosts: [], leaseMs: 60_000 });
    if (claim === null || claim.kind === 'failed') throw new Error('expected a claimed attempt');
    return claim;
  }

  it('1. a QUEUED attempt is FAILED/AGENT_DEACTIVATED in the deactivation itself, never counted', async () => {
    const { reg, attemptId } = await prepare();
    const started = (
      await db.pool.query<{ n: number }>(
        'SELECT c.attempts_started AS n FROM domain_challenge c JOIN agent a ON a.current_challenge_id = c.challenge_id WHERE a.agent_id = $1',
        [reg.agentId],
      )
    ).rows[0];
    expect(started).toEqual({ n: 0 });
    expect((await deactivate(reg)).statusCode).toBe(200);
    const row = await attemptRow(attemptId);
    expect(row).toMatchObject({
      status: 'FAILED',
      result_code: 'AGENT_DEACTIVATED',
      attempt_number: null,
      challenge_id: null,
      checked_origin: null,
      lease_expires_at: null,
    });
    expect(row.finished_at).not.toBeNull();
    expect(await failedEventsFor(reg.agentId, attemptId)).toEqual([
      {
        event_type: 'VERIFICATION_FAILED',
        attempt_id: attemptId,
        attempt_number: null,
        result_code: 'AGENT_DEACTIVATED',
        actor_type: 'OWNER',
      },
    ]);
    // Nothing is left for a worker to claim.
    const before = (await events(reg.agentId)).length;
    await h.createWorker().drain();
    expect(await attemptRow(attemptId)).toEqual(row);
    expect((await events(reg.agentId)).length).toBe(before);
  });

  it('2. a RUNNING attempt keeps its attempt number and is FAILED before the worker resumes', async () => {
    const { reg, attemptId } = await prepare();
    let duringHook: AttemptRow | undefined;
    await h
      .createWorker({
        beforeActivate: async () => {
          expect((await deactivate(reg)).statusCode).toBe(200);
          duringHook = await attemptRow(attemptId);
        },
      })
      .drain();
    expect(duringHook).toMatchObject({
      status: 'FAILED',
      result_code: 'AGENT_DEACTIVATED',
      attempt_number: 1,
      lease_expires_at: null,
    });
    // The worker's activation found the attempt terminal and wrote nothing.
    expect(await attemptRow(attemptId)).toEqual(duringHook);
    expect(await failedEventsFor(reg.agentId, attemptId)).toHaveLength(1);
    expect((await events(reg.agentId)).map((e) => e.event_type)).not.toContain('AGENT_ACTIVATED');
    await expectDeactivatedAndHidden(reg.agentId);
  });

  it('3. a worker that crashed right after claiming leaves no RUNNING attempt behind', async () => {
    const { reg, attemptId } = await prepare();
    const claimed = await claimOnly();
    expect(claimed.attemptId).toBe(attemptId);
    expect((await attemptRow(attemptId)).status).toBe('RUNNING');
    // The worker process dies here and never comes back.
    expect((await deactivate(reg)).statusCode).toBe(200);
    expect(await attemptRow(attemptId)).toMatchObject({
      status: 'FAILED',
      result_code: 'AGENT_DEACTIVATED',
      attempt_number: 1,
      lease_expires_at: null,
    });
    // The lease reaper has nothing to do, even long after the lease would have expired.
    expect(await reapExpiredLeases(db.pool, new Date(Date.now() + 24 * 3_600_000))).toBe(0);
    expect((await attemptRow(attemptId)).result_code).toBe('AGENT_DEACTIVATED');
    const running = (
      await db.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM verification_attempt WHERE agent_id = $1 AND status IN ('QUEUED', 'RUNNING')`,
        [reg.agentId],
      )
    ).rows[0];
    expect(running).toEqual({ n: 0 });
  });

  it('4. a worker returning from its outbound request after deactivation neither updates the attempt nor activates', async () => {
    let target: { agentId: string; subject: string } | null = null;
    let respondWith: 'valid' | 'broken' = 'valid';
    const slow = await startHttpFixture(async (req) => {
      // The owner deactivates while the worker waits for the Agent Card.
      if (target !== null) expect((await deactivate(target)).statusCode).toBe(200);
      return respondWith === 'valid'
        ? jsonResponse(buildCard(`http://${String(req.headers.host)}`))
        : { status: 500, headers: { 'content-type': 'text/plain' }, body: 'boom' };
    });
    try {
      for (const mode of ['valid', 'broken'] as const) {
        respondWith = mode;
        const reg = await h.register(`http://localhost:${slow.port}`);
        h.zone.addTxt(reg.recordName, reg.recordValue);
        const { attemptId } = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
          attemptId: string;
        };
        const claimed = await claimOnly();
        target = reg;
        const worker = h.createWorker();
        const result = await executeAttempt(
          (worker as unknown as { deps: Parameters<typeof executeAttempt>[0] }).deps,
          claimed,
        );
        target = null;
        expect(result.resultCode, mode).toBe('STALE');
        expect(await attemptRow(attemptId), mode).toMatchObject({
          status: 'FAILED',
          result_code: 'AGENT_DEACTIVATED',
          attempt_number: 1,
        });
        expect(await failedEventsFor(reg.agentId, attemptId), mode).toHaveLength(1);
        expect(
          (await events(reg.agentId)).map((e) => e.event_type),
          mode,
        ).not.toContain('AGENT_ACTIVATED');
        await expectDeactivatedAndHidden(reg.agentId);
      }
    } finally {
      await slow.close();
    }
  });

  it('5. repeated concurrent deactivation terminates each attempt once and writes one deactivation event', async () => {
    const { reg, attemptId } = await prepare();
    const results = await Promise.all(Array.from({ length: 6 }, () => deactivate(reg)));
    expect(new Set(results.map((r) => r.statusCode))).toEqual(new Set([200]));
    expect(new Set(results.map((r) => r.body)).size).toBe(1);
    const evs = await events(reg.agentId);
    expect(evs.filter((e) => e.event_type === 'AGENT_DEACTIVATED')).toHaveLength(1);
    expect(await failedEventsFor(reg.agentId, attemptId)).toHaveLength(1);
    expect((await attemptRow(attemptId)).result_code).toBe('AGENT_DEACTIVATED');
  });

  it('6. attempt counts and audit records stay consistent across earlier and outstanding attempts', async () => {
    // One finished attempt (failed DNS check), then one outstanding attempt claimed as RUNNING.
    const reg = await h.register(`http://localhost:${fixture.port}`);
    const first = (
      (await h.requestVerification(reg.agentId, reg.subject)).json() as { attemptId: string }
    ).attemptId;
    await h.createWorker().drain();
    h.zone.addTxt(reg.recordName, reg.recordValue);
    const second = (
      (await h.requestVerification(reg.agentId, reg.subject)).json() as { attemptId: string }
    ).attemptId;
    await claimOnly();
    const firstBefore = await attemptRow(first);
    expect((await deactivate(reg)).statusCode).toBe(200);
    // The finished attempt keeps its outcome; only operational columns were cleared.
    expect(await attemptRow(first)).toEqual({
      ...firstBefore,
      challenge_id: null,
      checked_origin: null,
      lease_expires_at: null,
    });
    expect(firstBefore).toMatchObject({
      status: 'FAILED',
      result_code: expect.stringMatching(/^DNS_/),
      attempt_number: 1,
    });
    expect(await attemptRow(second)).toMatchObject({
      status: 'FAILED',
      result_code: 'AGENT_DEACTIVATED',
      attempt_number: 2,
    });
    const evs = await events(reg.agentId);
    const types = evs.map((e) => e.event_type);
    // The termination is recorded before the deactivation event, which is last.
    expect(types.at(-1)).toBe('AGENT_DEACTIVATED');
    const terminated = evs.filter(
      (e) => e.event_type === 'VERIFICATION_FAILED' && e.result_code === 'AGENT_DEACTIVATED',
    );
    expect(terminated).toEqual([
      {
        event_type: 'VERIFICATION_FAILED',
        attempt_id: second,
        attempt_number: 2,
        result_code: 'AGENT_DEACTIVATED',
        actor_type: 'OWNER',
      },
    ]);
    expect(await failedEventsFor(reg.agentId, first)).toHaveLength(1); // only the original DNS failure
  });
});
