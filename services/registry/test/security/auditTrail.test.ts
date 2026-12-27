// SPDX-License-Identifier: Apache-2.0
// T084: audit trail retention after deactivation (FR-025, C-014, D-018).
// - attempts and lifecycle events remain, with only allowlisted columns;
// - no challenge hash or value, replay material, TXT content, card body/snapshot or token remains
//   anywhere in the database for the agent;
// - the owner can still read their own attempt history; public endpoints never return audit data;
// - the application role cannot UPDATE or DELETE audit records, yet can perform the deactivation.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NOT_FOUND_BODY } from '../../src/api/problems.js';
import { deactivateAgent } from '../../src/domain/agents/deactivate.js';
import {
  buildCard,
  jsonResponse,
  startHttpFixture,
  type FixtureServer,
} from '../support/agentFixtures.js';
import { APP_ROLE, asAppRole } from '../support/fixtures.js';
import { ownerClient, type OwnerCall } from '../support/ownerClient.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';
import { createHarness, type Harness, type Registration } from '../support/verificationHarness.js';

let db: TestDatabase;
let h: Harness;
let call: OwnerCall;
let fixture: FixtureServer;
const UNIQUE_NAME = 'Audit Sentinel Card 9f2c41d7';
const UNIQUE_DESCRIPTION = 'audit-sentinel-description-5b8e0a63';

let reg: Registration;
let token: string;
const secrets: string[] = [];
const attemptIds: string[] = [];

beforeAll(async () => {
  db = await startPostgres();
  h = await createHarness(db);
  call = ownerClient(h.api);
  fixture = await startHttpFixture((req) =>
    jsonResponse(
      buildCard(`http://${String(req.headers.host)}`, {
        name: UNIQUE_NAME,
        description: UNIQUE_DESCRIPTION,
      }),
    ),
  );
  // One failed attempt (no TXT yet), then a successful one.
  reg = await h.register(`http://localhost:${fixture.port}`, 'owner-audit');
  token = (await h.api.bearer(reg.subject)).replace(/^Bearer /, '');
  attemptIds.push(
    ((await h.requestVerification(reg.agentId, reg.subject)).json() as { attemptId: string })
      .attemptId,
  );
  await h.createWorker().drain();
  h.zone.addTxt(reg.recordName, reg.recordValue);
  attemptIds.push(
    ((await h.requestVerification(reg.agentId, reg.subject)).json() as { attemptId: string })
      .attemptId,
  );
  await h.createWorker().drain();
  expect(
    (await db.pool.query('SELECT status FROM agent WHERE agent_id = $1', [reg.agentId])).rows[0],
  ).toEqual({ status: 'ACTIVE' });

  // Collect every secret-bearing value that exists before deactivation.
  secrets.push(reg.recordValue, token, UNIQUE_NAME, UNIQUE_DESCRIPTION);
  for (const r of (
    await db.pool.query<{ h: string }>(
      `SELECT encode(value_hash, 'hex') AS h FROM domain_challenge WHERE agent_id = $1`,
      [reg.agentId],
    )
  ).rows)
    secrets.push(r.h);
  for (const r of (
    await db.pool.query<{ c: string; n: string }>(
      `SELECT encode(ciphertext, 'hex') AS c, encode(nonce, 'hex') AS n FROM idempotency_replay_secret WHERE agent_id = $1`,
      [reg.agentId],
    )
  ).rows) {
    secrets.push(r.c, r.n);
  }
  for (const r of (
    await db.pool.query<{ d: string }>(`SELECT card_digest AS d FROM agent WHERE agent_id = $1`, [
      reg.agentId,
    ])
  ).rows)
    if (r.d) secrets.push(r.d);
  expect(secrets.length).toBeGreaterThanOrEqual(7);

  expect(
    (await call('DELETE', `/v1/agents/${reg.agentId}`, reg.subject, { idempotencyKey: null }))
      .statusCode,
  ).toBe(200);
});

afterAll(async () => {
  await fixture?.close();
  await h?.close();
  await db?.stop();
});

async function dumpDatabase(): Promise<string> {
  const { rows: tables } = await db.pool.query<{ t: string }>(
    `SELECT quote_ident(table_name) AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
  );
  const parts: string[] = [];
  for (const { t } of tables) {
    const { rows } = await db.pool.query<{ j: string }>(
      `SELECT row_to_json(x)::text AS j FROM ${t} x`,
    );
    parts.push(...rows.map((r) => r.j));
  }
  return parts.join('\n');
}

describe('retained audit records', () => {
  it('keeps every attempt with only allowlisted columns populated', async () => {
    const { rows } = await db.pool.query<Record<string, unknown>>(
      'SELECT * FROM verification_attempt WHERE agent_id = $1 ORDER BY queued_at',
      [reg.agentId],
    );
    expect(rows.map((r) => r['attempt_id'])).toEqual(attemptIds);
    const allowed = [
      'attempt_id',
      'agent_id',
      'attempt_number',
      'status',
      'result_code',
      'truth_label',
      'queued_at',
      'started_at',
      'finished_at',
    ];
    for (const row of rows) {
      for (const [column, value] of Object.entries(row)) {
        if (!allowed.includes(column)) expect(value, column).toBeNull();
      }
    }
    expect(rows.map((r) => `${String(r['status'])}:${String(r['result_code'])}`)).toEqual([
      'FAILED:DNS_RECORD_NOT_FOUND',
      'SUCCEEDED:SUCCEEDED_ACTIVATED',
    ]);
  });

  it('keeps the lifecycle history; the event schema holds only allowlisted, non-secret columns', async () => {
    const columns = (
      await db.pool.query<{ c: string }>(
        `SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'lifecycle_event' ORDER BY column_name`,
      )
    ).rows.map((r) => r.c);
    expect(columns).toEqual(
      [
        'actor_type',
        'agent_id',
        'attempt_id',
        'attempt_number',
        'attempt_status',
        'event_id',
        'event_type',
        'from_status',
        'occurred_at',
        'result_code',
        'to_status',
        'truth_label',
      ].sort(),
    );
    const types = (
      await db.pool.query<{ event_type: string }>(
        'SELECT event_type FROM lifecycle_event WHERE agent_id = $1 ORDER BY occurred_at, event_id',
        [reg.agentId],
      )
    ).rows.map((r) => r.event_type);
    for (const t of [
      'AGENT_REGISTERED',
      'CHALLENGE_ISSUED',
      'VERIFICATION_REQUESTED',
      'VERIFICATION_FAILED',
      'AGENT_ACTIVATED',
      'AGENT_DEACTIVATED',
    ])
      expect(types).toContain(t);
    expect(types.at(-1)).toBe('AGENT_DEACTIVATED');
  });

  it('leaves no challenge hash or value, replay material, TXT content, card body, digest or token anywhere', async () => {
    const dump = await dumpDatabase();
    for (const secret of secrets)
      expect(dump.includes(secret), `found ${secret.slice(0, 12)}…`).toBe(false);
    expect(
      Number(
        (
          await db.pool.query<{ n: string }>(
            'SELECT count(*) AS n FROM domain_challenge WHERE agent_id = $1',
            [reg.agentId],
          )
        ).rows[0]?.n,
      ),
    ).toBe(0);
    expect(h.api.logs()).not.toContain(reg.recordValue);
  });
});

describe('owner access after permanent deactivation', () => {
  it('the owner can still read each of their attempts', async () => {
    for (const attemptId of attemptIds) {
      const res = await call(
        'GET',
        `/v1/agents/${reg.agentId}/verification-attempts/${attemptId}`,
        reg.subject,
        { idempotencyKey: null },
      );
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ attemptId, agentId: reg.agentId });
      expect(res.body).not.toContain(reg.recordValue);
    }
  });

  it('other owners cannot read them (404)', async () => {
    const res = await call(
      'GET',
      `/v1/agents/${reg.agentId}/verification-attempts/${attemptIds[0] as string}`,
      'owner-audit-intruder',
      { idempotencyKey: null },
    );
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual(NOT_FOUND_BODY);
  });
});

describe('public endpoints never return audit data', () => {
  const auditMarkers = [
    'attemptId',
    'resultCode',
    'attempt_id',
    'event_type',
    'eventType',
    'VERIFICATION_',
    'AGENT_REGISTERED',
    'AGENT_DEACTIVATED',
    'actor',
    'lastAttempt',
  ];

  it('for a deactivated agent: public profile is the standard 404; discovery omits it', async () => {
    const profile = await h.api.app.inject({
      method: 'GET',
      url: `/v1/agents/${reg.agentId}`,
      remoteAddress: '198.51.100.50',
    });
    expect(profile.statusCode).toBe(404);
    expect(profile.json()).toEqual(NOT_FOUND_BODY);
    const disc = await h.api.app.inject({
      method: 'GET',
      url: '/v1/agents?limit=50',
      remoteAddress: '198.51.100.51',
    });
    expect(disc.body).not.toContain(reg.agentId);
  });

  it('for an active agent with attempt history: no audit fields in profile or discovery', async () => {
    const live = await h.register(`http://localhost:${fixture.port}`, 'owner-audit-live');
    await h.requestVerification(live.agentId, live.subject);
    await h.createWorker().drain(); // fails: no TXT yet
    h.zone.addTxt(live.recordName, live.recordValue);
    await h.requestVerification(live.agentId, live.subject);
    await h.createWorker().drain();
    const profile = await h.api.app.inject({
      method: 'GET',
      url: `/v1/agents/${live.agentId}`,
      remoteAddress: '198.51.100.52',
    });
    const disc = await h.api.app.inject({
      method: 'GET',
      url: '/v1/agents?limit=50',
      remoteAddress: '198.51.100.53',
    });
    expect(profile.statusCode).toBe(200);
    expect(disc.body).toContain(live.agentId);
    const ids = (
      await db.pool.query<{ attempt_id: string }>(
        'SELECT attempt_id FROM verification_attempt WHERE agent_id = $1',
        [live.agentId],
      )
    ).rows.map((r) => r.attempt_id);
    const events = (
      await db.pool.query<{ event_id: string }>(
        'SELECT event_id FROM lifecycle_event WHERE agent_id = $1',
        [live.agentId],
      )
    ).rows.map((r) => r.event_id);
    for (const body of [profile.body, disc.body]) {
      for (const marker of [...auditMarkers, ...ids, ...events])
        expect(body, marker).not.toContain(marker);
    }
  });
});

describe('database privileges', () => {
  it('the application role cannot UPDATE or DELETE lifecycle events, nor DELETE attempts or agents', async () => {
    for (const sql of [
      `UPDATE lifecycle_event SET result_code = 'TAMPERED' WHERE agent_id = $1`,
      `DELETE FROM lifecycle_event WHERE agent_id = $1`,
      `DELETE FROM verification_attempt WHERE agent_id = $1`,
      `DELETE FROM agent WHERE agent_id = $1`,
    ]) {
      await expect(
        asAppRole(db.pool, (c) => c.query(sql, [reg.agentId])),
        sql,
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('the application role has every privilege the deactivation needs', async () => {
    const live = await h.register(`http://localhost:${fixture.port}`, 'owner-audit-role');
    const appPool = new pg.Pool({
      connectionString: db.connectionUri,
      options: `-c role=${APP_ROLE}`,
      max: 2,
    });
    try {
      expect((await appPool.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r).toBe(
        APP_ROLE,
      );
      const view = await deactivateAgent(
        { pool: appPool },
        { issuer: h.api.issuer.issuer, subject: live.subject },
        live.agentId,
      );
      expect(view).toMatchObject({ agentId: live.agentId, status: 'DEACTIVATED' });
    } finally {
      await appPool.end();
    }
  });
});
