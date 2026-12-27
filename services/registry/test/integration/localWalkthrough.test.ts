// SPDX-License-Identifier: Apache-2.0
// T092: end-to-end local walkthrough mirroring quickstart §3 (FR-022, Constitution IX).
// Real entry-point wiring in the `local` profile (local development, mock principal and Simulated DNS
// explicitly enabled), the local A2A fixture agent (tools/fixtureAgent.ts) on http://localhost:<port>,
// and the seeding CLI client (tools/seedSimulatedDns.ts) over the worker's Unix socket. Every proof is
// labelled SIMULATED.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeMockToken } from '../../src/auth/mockPrincipal.js';
import { createApiServer } from '../../src/main.js';
import { createLogger } from '../../src/observability/logger.js';
import { startWorkerRuntime, type WorkerRuntime } from '../../src/worker/main.js';
import { startFixtureAgent, type FixtureAgent } from '../../tools/fixtureAgent.js';
import { seedSimulatedDns } from '../../tools/seedSimulatedDns.js';
import { auditResponse } from '../support/contractAudit.js';
import { startPostgres, type TestDatabase } from '../support/postgres.js';

let db: TestDatabase;
let api: FastifyInstance;
let runtime: WorkerRuntime;
let agent: FixtureAgent;
let socketBase: string;
const logLines: string[] = [];
const logger = createLogger({
  destination: new Writable({
    write(chunk: Buffer, _e, cb) {
      logLines.push(chunk.toString());
      cb();
    },
  }),
});
const owner = `Bearer ${encodeMockToken({ issuer: 'https://mock-issuer.local', subject: 'walkthrough-owner' })}`;

beforeAll(async () => {
  db = await startPostgres();
  socketBase = mkdtempSync(path.join(os.tmpdir(), 'aen-walk-'));
  // quickstart §3 step 1: the `local` profile with each local-only switch explicitly enabled.
  const env = {
    AEN_ENVIRONMENT_PROFILE: 'local',
    AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
    AEN_AUTH_MOCK_PRINCIPAL_ENABLED: 'true',
    AEN_DNS_SIMULATED_ENABLED: 'true',
    // This walkthrough registers without a key (Feature 001); signing keys have their own tests.
    AEN_AGENT_SIGNING_KEYS: 'optional',
    DATABASE_URL: db.connectionUri,
    AEN_REPLAY_SECRET_KEYS: `local1:${randomBytes(32).toString('base64')}`,
    AEN_REPLAY_SECRET_ACTIVE_KEY_ID: 'local1',
    AEN_CURSOR_SIGNING_KEY: randomBytes(32).toString('base64'),
    AEN_DNS_SIMULATED_SOCKET_DIR: path.join(socketBase, 'sock'),
  };
  api = (await createApiServer(env, { logger })).server;
  api.addHook('onSend', async (request, reply, payload) => {
    const type = reply.getHeader('content-type');
    auditResponse(
      request.method,
      request.url,
      reply.statusCode,
      typeof type === 'string' ? type : undefined,
      payload,
    );
    return payload;
  });
  await api.ready();
  runtime = await startWorkerRuntime(env, undefined, { logger });
  // Step 2: a local A2A test agent serving a valid v1.0.1 card.
  agent = await startFixtureAgent();
});

afterAll(async () => {
  await agent?.close();
  await runtime?.close();
  await api?.close();
  await db?.stop();
  if (socketBase) rmSync(socketBase, { recursive: true, force: true });
});

type Json = Record<string, unknown>;
const send = (
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  extra: { payload?: Json; auth?: boolean; key?: boolean } = {},
) =>
  api.inject({
    method,
    url,
    headers: {
      ...(extra.auth === false ? {} : { authorization: owner }),
      ...(extra.key ? { 'idempotency-key': randomUUID() } : {}),
    },
    ...(extra.payload ? { payload: extra.payload } : {}),
  });

async function poll<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out; last value ${JSON.stringify(value)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('quickstart §3: local end-to-end walkthrough (Simulated ownership proof)', () => {
  it('registers, proves ownership with Simulated DNS, activates, is discoverable, and deactivates', async () => {
    expect(runtime.seedSocketPath).toBeDefined();

    // Step 3: register the local origin.
    const reg = await send('POST', '/v1/agents', { payload: { origin: agent.origin }, key: true });
    expect(reg.statusCode).toBe(201);
    const registered = reg.json() as {
      agent: Json & { agentId: string };
      challenge: Json & { recordName: string; recordValue: string };
    };
    expect(registered.agent).toMatchObject({
      status: 'PENDING_VERIFICATION',
      origin: agent.origin,
    });
    expect(registered.challenge).toMatchObject({
      truthLabel: 'SIMULATED',
      attemptsRemaining: 5,
      recordType: 'TXT',
    });
    const id = registered.agent.agentId;
    expect(
      Number(
        (
          await db.pool.query<{ n: string }>(
            'SELECT count(*) AS n FROM verification_attempt WHERE agent_id = $1',
            [id],
          )
        ).rows[0]?.n,
      ),
    ).toBe(0);

    // Step 4: seed the Simulated DNS zone through the local tooling.
    const seeded = await seedSimulatedDns(runtime.seedSocketPath as string, {
      op: 'add',
      name: registered.challenge.recordName,
      value: registered.challenge.recordValue,
    });
    expect(seeded).toEqual({ ok: true });

    // Step 5: request verification; the running worker claims and completes it.
    const requested = await send('POST', `/v1/agents/${id}/verification-attempts`);
    expect(requested.statusCode).toBe(202);
    const attempt = requested.json() as Json & { attemptId: string };
    expect(attempt).toMatchObject({ status: 'QUEUED', truthLabel: 'SIMULATED' });
    const finished = await poll(
      async () =>
        (
          await send('GET', `/v1/agents/${id}/verification-attempts/${attempt.attemptId}`)
        ).json() as Json,
      (a) => a['status'] !== 'QUEUED' && a['status'] !== 'RUNNING',
    );
    expect(finished).toMatchObject({
      status: 'SUCCEEDED',
      resultCode: 'SUCCEEDED_ACTIVATED',
      truthLabel: 'SIMULATED',
    });
    const ownerView = (await send('GET', `/v1/owners/me/agents/${id}`)).json() as Json & {
      currentChallenge?: Json | null;
    };
    expect(ownerView).toMatchObject({ status: 'ACTIVE', ownershipTruthLabel: 'SIMULATED' });
    if (ownerView.currentChallenge)
      expect(ownerView.currentChallenge).toMatchObject({
        attemptsRemaining: 4,
        truthLabel: 'SIMULATED',
      });

    // Step 6: discoverable by a skill on the card, labelled SIMULATED.
    const found = (
      await send('GET', '/v1/agents?skillId=grocery-search', { auth: false })
    ).json() as { data: (Json & { agentId: string })[] };
    expect(found.data.find((a) => a.agentId === id)).toMatchObject({
      ownershipTruthLabel: 'SIMULATED',
      origin: agent.origin,
    });
    const profile = await send('GET', `/v1/agents/${id}`, { auth: false });
    expect(profile.json()).toMatchObject({ agentId: id, ownershipTruthLabel: 'SIMULATED' });

    // Step 7: deactivate; tombstone only; gone from discovery; re-registration gets a new ID.
    const deleted = await send('DELETE', `/v1/agents/${id}`);
    expect(deleted.statusCode).toBe(200);
    expect(Object.keys(deleted.json() as Json).sort()).toEqual([
      'agentId',
      'createdAt',
      'deactivatedAt',
      'origin',
      'status',
    ]);
    expect(deleted.json()).toMatchObject({ status: 'DEACTIVATED', origin: agent.origin });
    const after = (
      await send('GET', '/v1/agents?skillId=grocery-search', { auth: false })
    ).json() as { data: { agentId: string }[] };
    expect(after.data.map((a) => a.agentId)).not.toContain(id);
    const again = await send('POST', '/v1/agents', {
      payload: { origin: agent.origin },
      key: true,
    });
    expect(again.statusCode).toBe(201);
    expect((again.json() as { agent: { agentId: string } }).agent.agentId).not.toBe(id);

    // The challenge value never reached any log.
    expect(logLines.join('')).not.toContain(registered.challenge.recordValue);
  });
});
