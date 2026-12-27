// SPDX-License-Identifier: Apache-2.0
// T052: the verification worker (FR-016, FR-018, FR-020, C-009, R-11).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { reapExpiredLeases } from '../../src/worker/leaseReaper.js';
import { sweepExpiredChallenges } from '../../src/worker/expirySweeper.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  startHttpsFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { generateCertificate } from '../support/tls.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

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

async function attempt(attemptId: string) {
  const { rows } = await db.pool.query(
    `SELECT status, result_code, attempt_number, lease_expires_at FROM verification_attempt WHERE attempt_id = $1`,
    [attemptId],
  );
  return rows[0];
}

async function counter(agentId: string, challengeOnly = false) {
  const { rows } = await db.pool.query(
    `SELECT c.attempts_started, c.state FROM domain_challenge c JOIN agent a ON a.current_challenge_id = c.challenge_id WHERE a.agent_id = $1`,
    [agentId],
  );
  return challengeOnly ? rows[0]?.state : rows[0]?.attempts_started;
}

describe('verification worker', () => {
  it('activates a local agent: DNS proof, card fetch, validation, consumed challenge, skills, events', async () => {
    const reg = await h.register(`http://localhost:${agent.port}`);
    h.zone.addTxt(reg.recordName, reg.recordValue);
    const queued = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
      attemptId: string;
    };
    await h.createWorker().drain();
    expect(await attempt(queued.attemptId)).toMatchObject({
      status: 'SUCCEEDED',
      result_code: 'SUCCEEDED_ACTIVATED',
      attempt_number: 1,
      lease_expires_at: null,
    });
    const { rows } = await db.pool.query(
      `SELECT status, ownership_truth_label, a2a_protocol_version, card_snapshot->>'name' AS name FROM agent WHERE agent_id = $1`,
      [reg.agentId],
    );
    expect(rows[0]).toEqual({
      status: 'ACTIVE',
      ownership_truth_label: 'SIMULATED',
      a2a_protocol_version: '1.0.1',
      name: 'Fixture Market Agent',
    });
    expect(await counter(reg.agentId, true)).toBe('CONSUMED');
    const skills = await db.pool.query(
      `SELECT skill_id, tags FROM agent_skill WHERE agent_id = $1 ORDER BY skill_id`,
      [reg.agentId],
    );
    expect(skills.rows).toEqual([
      { skill_id: 'grocery-search', tags: ['groceries', 'search'] },
      { skill_id: 'price-quote', tags: ['pricing'] },
    ]);
    const events = await db.pool.query(
      `SELECT event_type, attempt_status, from_status, to_status FROM lifecycle_event WHERE agent_id = $1 ORDER BY event_id`,
      [reg.agentId],
    );
    expect(
      events.rows.map(
        (e: { event_type: string; attempt_status: string | null }) =>
          `${e.event_type}:${e.attempt_status ?? '-'}`,
      ),
    ).toEqual([
      'AGENT_REGISTERED:-',
      'CHALLENGE_ISSUED:-',
      'VERIFICATION_REQUESTED:QUEUED',
      'VERIFICATION_STARTED:RUNNING',
      'AGENT_ACTIVATED:SUCCEEDED',
    ]);
    expect(events.rows.at(-1)).toMatchObject({
      from_status: 'PENDING_VERIFICATION',
      to_status: 'ACTIVE',
    });
  });

  it('counts an attempt on claim; DNS success with a card failure keeps the challenge OPEN and re-checks DNS next time', async () => {
    const bad = await startHttpFixture(() => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"name":',
    }));
    try {
      const reg = await h.register(`http://localhost:${bad.port}`);
      h.zone.addTxt(reg.recordName, reg.recordValue);
      const resolveSpy = vi.spyOn(h.zone, 'resolve');
      const a1 = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
        attemptId: string;
      };
      expect(await counter(reg.agentId)).toBe(0);
      await h.createWorker().drain();
      expect(await attempt(a1.attemptId)).toMatchObject({
        status: 'FAILED',
        result_code: 'CARD_INVALID_JSON',
        attempt_number: 1,
      });
      expect(await counter(reg.agentId)).toBe(1);
      expect(await counter(reg.agentId, true)).toBe('OPEN');
      const a2 = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
        attemptId: string;
      };
      await h.createWorker().drain();
      expect(await attempt(a2.attemptId)).toMatchObject({
        status: 'FAILED',
        result_code: 'CARD_INVALID_JSON',
        attempt_number: 2,
      });
      expect(await counter(reg.agentId)).toBe(2);
      expect(resolveSpy).toHaveBeenCalledTimes(2); // DNS re-checked on every attempt
      resolveSpy.mockRestore();
    } finally {
      await bad.close();
    }
  });

  it('records bounded codes for DNS and interface-policy failures', async () => {
    h.zone.clear();
    const missing = await h.register(`http://localhost:${agent.port}`);
    const a = (await h.requestVerification(missing.agentId, missing.subject)).json() as {
      attemptId: string;
    };
    await h.createWorker().drain();
    expect(await attempt(a.attemptId)).toMatchObject({
      status: 'FAILED',
      result_code: 'DNS_RECORD_NOT_FOUND',
    });

    const wrong = await h.register(`http://localhost:${agent.port}`);
    h.zone.clear(wrong.recordName);
    h.zone.addTxt(wrong.recordName, 'aen-verification=not-the-value');
    const b = (await h.requestVerification(wrong.agentId, wrong.subject)).json() as {
      attemptId: string;
    };
    await h.createWorker().drain();
    expect(await attempt(b.attemptId)).toMatchObject({ result_code: 'DNS_VALUE_MISMATCH' });

    const foreign = await startHttpFixture(() =>
      jsonResponse(buildCard('http://localhost', {}, [{ url: 'http://localhost:1/a2a' }])),
    );
    try {
      const reg = await h.register(`http://localhost:${foreign.port}`);
      h.zone.addTxt(reg.recordName, reg.recordValue);
      const c = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
        attemptId: string;
      };
      await h.createWorker().drain();
      expect(await attempt(c.attemptId)).toMatchObject({
        result_code: 'CARD_INTERFACE_NOT_ALLOWED',
      });
      expect(foreign.hits.map((x) => x.path)).toEqual(['/.well-known/agent-card.json']); // interface URLs never fetched
    } finally {
      await foreign.close();
    }
  });

  it('fails a queued attempt at claim without counting or fetching when the challenge has expired', async () => {
    const reg = await h.register(`http://localhost:${agent.port}`);
    h.zone.addTxt(reg.recordName, reg.recordValue);
    const a = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
      attemptId: string;
    };
    await db.pool.query(
      `UPDATE domain_challenge SET issued_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE agent_id = $1`,
      [reg.agentId],
    );
    const hits = agent.hits.length;
    await h.createWorker().drain();
    expect(await attempt(a.attemptId)).toMatchObject({
      status: 'FAILED',
      result_code: 'CHALLENGE_EXPIRED',
      attempt_number: null,
    });
    expect(await counter(reg.agentId)).toBe(0);
    expect(agent.hits.length).toBe(hits);
  });

  it('abandons a claimed attempt whose lease expired; it counts and is never re-run', async () => {
    const reg = await h.register(`http://localhost:${agent.port}`);
    h.zone.addTxt(reg.recordName, reg.recordValue);
    const a = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
      attemptId: string;
    };
    // Simulate a worker that claimed the attempt and crashed.
    await db.pool.query(
      `UPDATE verification_attempt SET status = 'RUNNING', attempt_number = 1, started_at = now() - interval '5 minutes',
         lease_expires_at = now() - interval '1 minute' WHERE attempt_id = $1`,
      [a.attemptId],
    );
    await db.pool.query(`UPDATE domain_challenge SET attempts_started = 1 WHERE agent_id = $1`, [
      reg.agentId,
    ]);
    expect(await reapExpiredLeases(db.pool)).toBe(1);
    expect(await attempt(a.attemptId)).toMatchObject({
      status: 'ATTEMPT_ABANDONED',
      result_code: 'ATTEMPT_ABANDONED',
      lease_expires_at: null,
    });
    const hits = agent.hits.length;
    await h.createWorker().drain();
    expect(await attempt(a.attemptId)).toMatchObject({ status: 'ATTEMPT_ABANDONED' });
    expect(agent.hits.length).toBe(hits);
    expect(await counter(reg.agentId)).toBe(1);
    const ev = await db.pool.query(
      `SELECT attempt_status, result_code FROM lifecycle_event WHERE attempt_id = $1 AND event_type = 'VERIFICATION_FAILED'`,
      [a.attemptId],
    );
    expect(ev.rows).toEqual([
      { attempt_status: 'ATTEMPT_ABANDONED', result_code: 'ATTEMPT_ABANDONED' },
    ]);
  });

  it('sweeps expired OPEN challenges to INVALIDATED/EXPIRED', async () => {
    const reg = await h.register(`http://localhost:${agent.port}`);
    await db.pool.query(
      `UPDATE domain_challenge SET issued_at = now() - interval '2 hours', expires_at = now() - interval '1 hour' WHERE agent_id = $1`,
      [reg.agentId],
    );
    expect(await sweepExpiredChallenges(db.pool)).toBeGreaterThanOrEqual(1);
    const { rows } = await db.pool.query(
      `SELECT state, invalidation_reason FROM domain_challenge WHERE agent_id = $1`,
      [reg.agentId],
    );
    expect(rows[0]).toEqual({ state: 'INVALIDATED', invalidation_reason: 'EXPIRED' });
  });

  it('never runs more than 4 attempts at once, nor more than 1 per hostname', async () => {
    const hosts = Array.from({ length: 6 }, (_, i) => `conc-${i}.shop-demo.net`);
    const cert = generateCertificate(hosts);
    const slow = await startHttpsFixture(cert, (req) => ({
      ...jsonResponse(buildCard(`https://${String(req.headers.host)}`)),
      delayMs: 300,
    }));
    try {
      const regs = [];
      for (const host of [...hosts, hosts[0] as string, hosts[1] as string]) {
        h.resolver.setAddresses(host, [{ address: '127.0.0.1', family: 4 }]);
        const reg = await h.register(`https://${host}`);
        h.zone.addTxt(reg.recordName, reg.recordValue);
        regs.push(reg);
      }
      for (const reg of regs)
        expect((await h.requestVerification(reg.agentId, reg.subject)).statusCode).toBe(202);
      await h.createWorker({ httpsPort: slow.port, ca: cert.cert }).drain();
      expect(slow.peakConcurrency).toBe(4);
      const perHost = new Map<string, number>();
      for (const hit of slow.hits) perHost.set(hit.host, (perHost.get(hit.host) ?? 0) + 1);
      expect(slow.hits).toHaveLength(8);
      // Same-host attempts never overlapped: each pair of same-host agents ran one after the other
      // (one activated, the other then lost the origin with ORIGIN_CONFLICT).
      const conflicts = await db.pool.query(
        `SELECT count(*)::int AS n FROM verification_attempt WHERE result_code = 'ORIGIN_CONFLICT'`,
      );
      expect(conflicts.rows[0]).toEqual({ n: 2 });
    } finally {
      await slow.close();
    }
  });
});
