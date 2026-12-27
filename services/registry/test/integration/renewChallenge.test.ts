// SPDX-License-Identifier: Apache-2.0
// T081: challenge renewal (FR-020, C-013, US-005.7).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activateLocalAgent } from '../support/activeAgent.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { freshLocalOrigin, ownerClient, type OwnerCall } from '../support/ownerClient.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { newIdempotencyKey } from '../support/registryApp.js';
import { createHarness, type Harness } from '../support/verificationHarness.js';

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

type RenewBody = {
  agent: {
    agentId: string;
    status: string;
    currentChallenge: { challengeId: string; state: string; attemptsRemaining: number };
  };
  challenge: {
    challengeId: string;
    recordName: string;
    recordValue: string;
    attemptsRemaining: number;
    expiresAt: string;
  };
};
const currentChallenge = async (agentId: string): Promise<string> =>
  (
    await db.pool.query<{ current_challenge_id: string }>(
      'SELECT current_challenge_id FROM agent WHERE agent_id = $1',
      [agentId],
    )
  ).rows[0]?.current_challenge_id as string;
const challengeRow = async (id: string) =>
  (
    await db.pool.query(
      'SELECT state, invalidation_reason FROM domain_challenge WHERE challenge_id = $1',
      [id],
    )
  ).rows[0];
const expire = (id: string) =>
  db.pool.query(
    `UPDATE domain_challenge SET issued_at = now() - interval '61 minutes', expires_at = now() - interval '1 second' WHERE challenge_id = $1`,
    [id],
  );

describe('when renewal is allowed', () => {
  it('early renewal → 409 CHALLENGE_STILL_VALID with no change', async () => {
    const reg = await h.register(freshLocalOrigin());
    const before = await currentChallenge(reg.agentId);
    const res = await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'CHALLENGE_STILL_VALID' });
    expect(await currentChallenge(reg.agentId)).toBe(before);
    expect(await challengeRow(before)).toEqual({ state: 'OPEN', invalidation_reason: null });
  });

  it('after expiry: a new challenge for the same agentId; the old one is SUPERSEDED', async () => {
    const reg = await h.register(freshLocalOrigin());
    const old = await currentChallenge(reg.agentId);
    await expire(old);
    const res = await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject);
    expect(res.statusCode).toBe(201);
    const body = res.json() as RenewBody;
    expect(body.agent).toMatchObject({ agentId: reg.agentId, status: 'PENDING_VERIFICATION' });
    expect(body.challenge.challengeId).not.toBe(old);
    expect(body.challenge.recordValue).not.toBe(reg.recordValue);
    expect(body.challenge.attemptsRemaining).toBe(5);
    expect(new Date(body.challenge.expiresAt).getTime() - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(body.agent.currentChallenge).toMatchObject({
      challengeId: body.challenge.challengeId,
      state: 'OPEN',
      attemptsRemaining: 5,
    });
    expect(await challengeRow(old)).toEqual({
      state: 'INVALIDATED',
      invalidation_reason: 'SUPERSEDED',
    });
    // The old value no longer verifies; the new one does.
    h.zone.addTxt(reg.recordName, reg.recordValue);
    expect((await h.requestVerification(reg.agentId, reg.subject)).statusCode).toBe(202);
  });

  it('after a sweep marked the challenge EXPIRED, renewal is allowed', async () => {
    const reg = await h.register(freshLocalOrigin());
    const old = await currentChallenge(reg.agentId);
    await db.pool.query(
      `UPDATE domain_challenge SET state = 'INVALIDATED', invalidation_reason = 'EXPIRED', invalidated_at = now(), issued_at = now() - interval '61 minutes', expires_at = now() - interval '1 second' WHERE challenge_id = $1`,
      [old],
    );
    expect(
      (await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject)).statusCode,
    ).toBe(201);
  });

  it('after 5 started attempts, renewal is allowed with a fresh budget', async () => {
    const reg = await h.register(freshLocalOrigin());
    const old = await currentChallenge(reg.agentId);
    await db.pool.query(
      'UPDATE domain_challenge SET attempts_started = 5 WHERE challenge_id = $1',
      [old],
    );
    const res = await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject);
    expect(res.statusCode).toBe(201);
    expect((res.json() as RenewBody).challenge.attemptsRemaining).toBe(5);
    expect(await challengeRow(old)).toEqual({
      state: 'INVALIDATED',
      invalidation_reason: 'SUPERSEDED',
    });
  });

  it('4 started attempts is still valid → 409', async () => {
    const reg = await h.register(freshLocalOrigin());
    await db.pool.query(
      'UPDATE domain_challenge SET attempts_started = 4 WHERE challenge_id = $1',
      [await currentChallenge(reg.agentId)],
    );
    expect(
      (await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject)).json(),
    ).toMatchObject({ code: 'CHALLENGE_STILL_VALID' });
  });

  it('ACTIVE → 409 AGENT_NOT_PENDING; DEACTIVATED → 409 AGENT_DEACTIVATED', async () => {
    const active = await activateLocalAgent(h, fixture);
    expect(
      (await call('POST', `/v1/agents/${active.agentId}/challenges`, active.subject)).json(),
    ).toMatchObject({ code: 'AGENT_NOT_PENDING' });
    const gone = await h.register(freshLocalOrigin());
    await call('DELETE', `/v1/agents/${gone.agentId}`, gone.subject, { idempotencyKey: null });
    expect(
      (await call('POST', `/v1/agents/${gone.agentId}/challenges`, gone.subject)).json(),
    ).toMatchObject({ code: 'AGENT_DEACTIVATED' });
  });
});

describe('limits and idempotency', () => {
  it('renewal counts against the per-agent issuance limit (429 RATE_LIMITED)', async () => {
    const reg = await h.register(freshLocalOrigin()); // issuance 1
    for (let i = 0; i < 2; i++) {
      await expire(await currentChallenge(reg.agentId));
      expect(
        (await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject)).statusCode,
      ).toBe(201);
    }
    const before = await currentChallenge(reg.agentId);
    await expire(before);
    const blocked = await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(await currentChallenge(reg.agentId)).toBe(before);
  });

  it('requires an Idempotency-Key; an exact repeat replays the challenge while it is open', async () => {
    const reg = await h.register(freshLocalOrigin());
    await expire(await currentChallenge(reg.agentId));
    expect(
      (
        await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject, {
          idempotencyKey: null,
        })
      ).statusCode,
    ).toBe(400);
    const key = newIdempotencyKey();
    const first = await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject, {
      idempotencyKey: key,
    });
    const replay = await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject, {
      idempotencyKey: key,
    });
    expect(first.statusCode).toBe(201);
    expect(replay.statusCode).toBe(201);
    expect(replay.json()).toEqual(first.json());
    // Once that challenge is superseded, the original response cannot be reproduced.
    await expire(await currentChallenge(reg.agentId));
    await db.pool.query(`DELETE FROM rate_limit_bucket`); // keep the limit out of the way for this check
    expect(
      (await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject)).statusCode,
    ).toBe(201);
    const stale = await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject, {
      idempotencyKey: key,
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'IDEMPOTENCY_REPLAY_UNAVAILABLE' });
  });
});

describe('renewal during a running fifth attempt', () => {
  it('the running attempt ends CHALLENGE_INVALIDATED and cannot activate', async () => {
    const reg = await h.register(`http://localhost:${fixture.port}`);
    const old = await currentChallenge(reg.agentId);
    await db.pool.query(
      'UPDATE domain_challenge SET attempts_started = 4 WHERE challenge_id = $1',
      [old],
    );
    h.zone.addTxt(reg.recordName, reg.recordValue);
    const attempt = (await h.requestVerification(reg.agentId, reg.subject)).json() as {
      attemptId: string;
    };
    let renewStatus = 0;
    await h
      .createWorker({
        beforeActivate: async () => {
          // The claim made this the fifth started attempt, so renewal is now allowed.
          renewStatus = (await call('POST', `/v1/agents/${reg.agentId}/challenges`, reg.subject))
            .statusCode;
        },
      })
      .drain();
    expect(renewStatus).toBe(201);
    expect(
      (
        await db.pool.query(
          'SELECT status, result_code, attempt_number FROM verification_attempt WHERE attempt_id = $1',
          [attempt.attemptId],
        )
      ).rows[0],
    ).toEqual({
      status: 'FAILED',
      result_code: 'CHALLENGE_INVALIDATED',
      attempt_number: 5,
    });
    expect(
      (await db.pool.query('SELECT status FROM agent WHERE agent_id = $1', [reg.agentId])).rows[0],
    ).toEqual({ status: 'PENDING_VERIFICATION' });
    expect(await challengeRow(old)).toEqual({
      state: 'INVALIDATED',
      invalidation_reason: 'SUPERSEDED',
    });
  });
});
