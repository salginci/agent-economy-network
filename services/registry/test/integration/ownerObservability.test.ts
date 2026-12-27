// SPDX-License-Identifier: Apache-2.0
// T099: owner-operation observability (I1). Metrics are emitted exactly once per request and per real
// state change, never for rolled-back work, and only with bounded labels.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimNextAttempt, type ClaimedAttempt } from '../../src/worker/claim.js';
import { executeAttempt } from '../../src/worker/executeAttempt.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { freshLocalOrigin, ownerClient, type OwnerCall } from '../support/ownerClient.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { newIdempotencyKey } from '../support/registryApp.js';
import { createHarness, type Harness, type Registration } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let call: OwnerCall;
let fixture: FixtureServer;
const sensitive: string[] = [];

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

const api = () => h.api.metrics;
const op = (operation: string, outcome: string) =>
  api().value('owner_operations_total', { operation, outcome });
const terminatedMetric = () =>
  api().value('verification_attempt_results_total', { result_code: 'AGENT_DEACTIVATED' });
const deactivations = (from: string) =>
  api().value('agent_deactivations_total', { from_status: from });
const del = (r: { agentId: string; subject: string }) =>
  call('DELETE', `/v1/agents/${r.agentId}`, r.subject, { idempotencyKey: null });

async function registerTracked(origin = freshLocalOrigin()): Promise<Registration> {
  const reg = await h.register(origin);
  sensitive.push(reg.agentId, reg.subject, reg.origin, reg.recordValue);
  return reg;
}
async function queued(reg: Registration): Promise<string> {
  h.zone.addTxt(reg.recordName, reg.recordValue);
  return ((await h.requestVerification(reg.agentId, reg.subject)).json() as { attemptId: string })
    .attemptId;
}
async function claimOnly(): Promise<ClaimedAttempt> {
  const c = await claimNextAttempt(db.pool, { busyHosts: [], leaseMs: 60_000 });
  if (c === null || c.kind === 'failed') throw new Error('expected a claimed attempt');
  return c;
}

describe('deactivation metrics', () => {
  it('a deactivation with a queued attempt counts once; the worker adds no second AGENT_DEACTIVATED', async () => {
    const before = {
      ok: op('deactivate', 'success'),
      term: terminatedMetric(),
      dep: deactivations('PENDING_VERIFICATION'),
    };
    const reg = await registerTracked();
    await queued(reg);
    expect((await del(reg)).statusCode).toBe(200);
    expect(op('deactivate', 'success')).toBe(before.ok + 1);
    expect(deactivations('PENDING_VERIFICATION')).toBe(before.dep + 1);
    expect(terminatedMetric()).toBe(before.term + 1);
    const workerBefore = h.metrics.value('verification_attempt_results_total', {
      result_code: 'AGENT_DEACTIVATED',
    });
    await h.createWorker().drain();
    expect(
      h.metrics.value('verification_attempt_results_total', { result_code: 'AGENT_DEACTIVATED' }),
    ).toBe(workerBefore);
    expect(terminatedMetric()).toBe(before.term + 1);
  });

  it('6 concurrent DELETEs with a RUNNING attempt: one success, five already_deactivated, one termination; the returning worker records nothing', async () => {
    const reg = await registerTracked(`http://localhost:${fixture.port}`);
    await queued(reg);
    const claimed = await claimOnly();
    const before = {
      ok: op('deactivate', 'success'),
      again: op('deactivate', 'already_deactivated'),
      term: terminatedMetric(),
      dep: deactivations('PENDING_VERIFICATION'),
    };
    const results = await Promise.all(Array.from({ length: 6 }, () => del(reg)));
    expect(new Set(results.map((r) => r.statusCode))).toEqual(new Set([200]));
    expect(op('deactivate', 'success')).toBe(before.ok + 1);
    expect(op('deactivate', 'already_deactivated')).toBe(before.again + 5);
    expect(deactivations('PENDING_VERIFICATION')).toBe(before.dep + 1);
    expect(terminatedMetric()).toBe(before.term + 1);
    // The worker comes back from its outbound request: stale, no metric anywhere.
    const worker = h.createWorker();
    const workerSnapshot = JSON.stringify(h.metrics.snapshot());
    const result = await executeAttempt(
      (worker as unknown as { deps: Parameters<typeof executeAttempt>[0] }).deps,
      claimed,
    );
    expect(result.resultCode).toBe('STALE');
    expect(JSON.stringify(h.metrics.snapshot())).toBe(workerSnapshot);
    expect(terminatedMetric()).toBe(before.term + 1);
  });

  it('an ACTIVE agent counts under from_status ACTIVE', async () => {
    const reg = await registerTracked(`http://localhost:${fixture.port}`);
    await queued(reg);
    await h.createWorker().drain();
    const before = deactivations('ACTIVE');
    expect((await del(reg)).statusCode).toBe(200);
    expect(deactivations('ACTIVE')).toBe(before + 1);
  });

  it('a rolled-back deactivation records only its error outcome', async () => {
    const reg = await registerTracked();
    const attemptId = await queued(reg);
    await db.pool
      .query(`CREATE FUNCTION test_fail_deactivation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.event_type = 'AGENT_DEACTIVATED' THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN NEW; END $$`);
    await db.pool.query(
      `CREATE TRIGGER test_fail_deactivation BEFORE INSERT ON lifecycle_event FOR EACH ROW EXECUTE FUNCTION test_fail_deactivation()`,
    );
    const before = {
      err: op('deactivate', 'INTERNAL_ERROR'),
      ok: op('deactivate', 'success'),
      term: terminatedMetric(),
      dep: deactivations('PENDING_VERIFICATION'),
    };
    try {
      expect((await del(reg)).statusCode).toBe(500);
    } finally {
      await db.pool.query('DROP TRIGGER test_fail_deactivation ON lifecycle_event');
      await db.pool.query('DROP FUNCTION test_fail_deactivation()');
    }
    expect(op('deactivate', 'INTERNAL_ERROR')).toBe(before.err + 1);
    expect(op('deactivate', 'success')).toBe(before.ok);
    expect(terminatedMetric()).toBe(before.term);
    expect(deactivations('PENDING_VERIFICATION')).toBe(before.dep);
    // Nothing was committed: the agent and its attempt are untouched.
    expect(
      (await db.pool.query('SELECT status FROM agent WHERE agent_id = $1', [reg.agentId])).rows[0],
    ).toEqual({ status: 'PENDING_VERIFICATION' });
    expect(
      (
        await db.pool.query('SELECT status FROM verification_attempt WHERE attempt_id = $1', [
          attemptId,
        ])
      ).rows[0],
    ).toEqual({ status: 'QUEUED' });
  });
});

describe('origin change and renewal metrics', () => {
  it('counts each origin-change outcome once', async () => {
    const reg = await registerTracked();
    const snapshot = () => ({
      ok: op('change_origin', 'success'),
      replay: op('change_origin', 'replayed'),
      invalid: op('change_origin', 'ORIGIN_INVALID'),
      limited: op('change_origin', 'RATE_LIMITED'),
      notFound: op('change_origin', 'NOT_FOUND'),
      gone: op('change_origin', 'AGENT_DEACTIVATED'),
    });
    const b = snapshot();
    const key = newIdempotencyKey();
    const origin = freshLocalOrigin();
    expect(
      (
        await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
          payload: { origin },
          idempotencyKey: key,
        })
      ).statusCode,
    ).toBe(200); // issuance 2
    expect(
      (
        await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
          payload: { origin },
          idempotencyKey: key,
        })
      ).statusCode,
    ).toBe(200); // 3 (replay)
    expect(
      (
        await call('PATCH', `/v1/agents/${reg.agentId}`, reg.subject, {
          payload: { origin: 'ftp://x.example.net' },
        })
      ).statusCode,
    ).toBe(429); // 4 → limited
    expect(
      (
        await call('PATCH', `/v1/agents/${reg.agentId}`, 'someone-else', {
          payload: { origin: freshLocalOrigin() },
        })
      ).statusCode,
    ).toBe(404);
    const other = await registerTracked();
    expect(
      (
        await call('PATCH', `/v1/agents/${other.agentId}`, other.subject, {
          payload: { origin: 'ftp://x.example.net' },
        })
      ).statusCode,
    ).toBe(422);
    await del(other);
    expect(
      (
        await call('PATCH', `/v1/agents/${other.agentId}`, other.subject, {
          payload: { origin: freshLocalOrigin() },
        })
      ).statusCode,
    ).toBe(409);
    const a = snapshot();
    expect({
      ok: a.ok - b.ok,
      replay: a.replay - b.replay,
      invalid: a.invalid - b.invalid,
      limited: a.limited - b.limited,
      notFound: a.notFound - b.notFound,
      gone: a.gone - b.gone,
    }).toEqual({
      ok: 1,
      replay: 1,
      invalid: 1,
      limited: 1,
      notFound: 1,
      gone: 1,
    });
  });

  it('counts each renewal outcome once', async () => {
    const reg = await registerTracked();
    const expire = () =>
      db.pool.query(
        `UPDATE domain_challenge SET issued_at = now() - interval '61 minutes', expires_at = now() - interval '1 second' WHERE challenge_id = (SELECT current_challenge_id FROM agent WHERE agent_id = $1)`,
        [reg.agentId],
      );
    const snapshot = () => ({
      ok: op('renew_challenge', 'success'),
      replay: op('renew_challenge', 'replayed'),
      valid: op('renew_challenge', 'CHALLENGE_STILL_VALID'),
      limited: op('renew_challenge', 'RATE_LIMITED'),
    });
    const b = snapshot();
    expect(
      (await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject)).statusCode,
    ).toBe(409); // issuance 2
    await expire();
    const key = newIdempotencyKey();
    expect(
      (
        await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject, {
          idempotencyKey: key,
        })
      ).statusCode,
    ).toBe(201); // 3
    expect(
      (
        await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject, {
          idempotencyKey: key,
        })
      ).statusCode,
    ).toBe(429); // 4: replays count too
    const a = snapshot();
    expect({
      ok: a.ok - b.ok,
      replay: a.replay - b.replay,
      valid: a.valid - b.valid,
      limited: a.limited - b.limited,
    }).toEqual({ ok: 1, replay: 0, valid: 1, limited: 1 });
    // A replay within budget is counted as `replayed`.
    const fresh = await registerTracked();
    await db.pool.query(
      `UPDATE domain_challenge SET issued_at = now() - interval '61 minutes', expires_at = now() - interval '1 second' WHERE challenge_id = (SELECT current_challenge_id FROM agent WHERE agent_id = $1)`,
      [fresh.agentId],
    );
    const k2 = newIdempotencyKey();
    await call('POST', `/v1/agents/${fresh.agentId}/challenges`, fresh.subject, {
      idempotencyKey: k2,
    });
    const r0 = op('renew_challenge', 'replayed');
    expect(
      (
        await call('POST', `/v1/agents/${fresh.agentId}/challenges`, fresh.subject, {
          idempotencyKey: k2,
        })
      ).statusCode,
    ).toBe(201);
    expect(op('renew_challenge', 'replayed')).toBe(r0 + 1);
  });
});

describe('labels and logs', () => {
  it('uses only bounded labels and never sensitive values', () => {
    const allowedKeys = new Set(['operation', 'outcome', 'result_code', 'from_status', 'policy']);
    const samples = api().snapshot();
    expect(samples.some((s) => s.name === 'owner_operations_total')).toBe(true);
    for (const s of samples) {
      for (const [k, v] of Object.entries(s.labels)) {
        expect(allowedKeys.has(k), k).toBe(true);
        expect(v, `${k}=${v}`).toMatch(/^([A-Z][A-Z0-9_]*|[a-z][a-z_]*)$/);
      }
    }
    const serialized = JSON.stringify(samples);
    for (const value of sensitive) expect(serialized).not.toContain(value);
  });

  it('writes one structured log line per owner operation without secrets or principals', () => {
    const lines = h.api
      .logs()
      .split('\n')
      .filter((l) => l.includes('"owner operation'));
    expect(lines.length).toBeGreaterThan(10);
    for (const line of lines) {
      const entry = JSON.parse(line) as Record<string, unknown>;
      expect(['change_origin', 'renew_challenge', 'deactivate']).toContain(entry['operation']);
      expect(typeof entry['outcome']).toBe('string');
    }
    const joined = lines.join('\n');
    for (const value of sensitive) {
      if (value.startsWith('aen-verification=') || value.startsWith('owner-'))
        expect(joined).not.toContain(value);
    }
    expect(joined).not.toMatch(/Bearer |eyJ/);
  });
});
