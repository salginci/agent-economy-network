// SPDX-License-Identifier: Apache-2.0
// T050 (US3): cancellation and task access (FR-018, FR-022, D-034; contracts/a2a-mapping.md §5).
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buyerCaller,
  callerFor,
  payloads,
  putProduct,
  rpc,
  sendMessage,
  taskOf,
  type TaskView,
  type Caller,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { buildCard } from '@aen/registry/test-support/agentFixtures';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

let fixture: http.Server | undefined;

/** Serves a client-only card for a second buyer on loopback and activates it through the Registry. */
async function activateSecondBuyer(): Promise<string> {
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  fixture = server;
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  const body = JSON.stringify(
    buildCard(origin, { skills: [] }, [{ url: `${origin}/a2a/jsonrpc` }]),
  );
  server.on('request', (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
  return h.activate(origin, 'other-buyer-owner');
}

let h: Harness;
let token: Caller;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  await putProduct(h, 'p-task', { listPriceCents: 1000, floorPriceCents: 800 });
});
afterAll(async () => {
  fixture?.closeAllConnections();
  await new Promise<void>((r) => (fixture ? fixture.close(() => r()) : r()));
  await h?.close();
});

async function quote(): Promise<{ nid: string; task: TaskView }> {
  const nid = randomUUIDv7();
  return { nid, task: taskOf(await rpc(h, token, sendMessage(payloads.quote(nid, 'p-task', 1)))) };
}
const call = (method: string, id: string, t = token) =>
  rpc(h, t, { jsonrpc: '2.0', id: 'x', method, params: { id } });
const codeOf = (r: Awaited<ReturnType<typeof rpc>>) => (r.json['error'] as { code: number }).code;

describe('CancelTask', () => {
  it('cancels a non-final task with OUTCOME BUYER_CANCELED; a repeat is idempotent', async () => {
    const f = await quote();
    const first = taskOf(await call('CancelTask', f.task.id));
    expect(first).toMatchObject({
      state: 'TASK_STATE_CANCELED',
      payload: { outcome: 'CANCELED', reason: 'BUYER_CANCELED' },
    });
    const again = taskOf(await call('CancelTask', f.task.id));
    expect(again).toMatchObject({
      state: 'TASK_STATE_CANCELED',
      payload: { outcome: 'CANCELED', decidedAt: first.payload['decidedAt'] },
    });
  });

  it('refuses to cancel a terminal task with -32002', async () => {
    const f = await quote();
    await rpc(
      h,
      token,
      sendMessage(payloads.accept(f.nid, f.task.payload['offerId'] as string), {
        taskId: f.task.id,
      }),
    );
    expect(codeOf(await call('CancelTask', f.task.id))).toBe(-32002);
  });
});

describe('messages and reads', () => {
  it('refuses SendMessage to a terminal task with -32004', async () => {
    const f = await quote();
    await call('CancelTask', f.task.id);
    const r = await rpc(
      h,
      token,
      sendMessage(payloads.accept(f.nid, f.task.payload['offerId'] as string), {
        taskId: f.task.id,
      }),
    );
    expect(codeOf(r)).toBe(-32004);
  });

  it('answers -32001 to another caller, without revealing existence', async () => {
    const f = await quote();
    // A second genuinely ACTIVE buyer agent, registered through the real Feature 001 path.
    const otherBuyer = await activateSecondBuyer();
    const otherToken = await callerFor(h, otherBuyer, h.market.agentId);
    const unknown = await call('GetTask', randomUUIDv7(), otherToken);
    const foreign = await call('GetTask', f.task.id, otherToken);
    expect(codeOf(foreign)).toBe(-32001);
    expect(foreign.json['error']).toEqual(unknown.json['error']);
    expect(codeOf(await call('CancelTask', f.task.id, otherToken))).toBe(-32001);
    const send = await rpc(
      h,
      otherToken,
      sendMessage(payloads.accept(f.nid, f.task.payload['offerId'] as string), {
        taskId: f.task.id,
      }),
    );
    expect(codeOf(send)).toBe(-32001);
    expect(taskOf(await call('GetTask', f.task.id))).toMatchObject({
      state: 'TASK_STATE_INPUT_REQUIRED',
    }); // untouched
  });

  it('refuses a contextId that does not match the task with -32602', async () => {
    const f = await quote();
    const r = await rpc(
      h,
      token,
      sendMessage(payloads.accept(f.nid, f.task.payload['offerId'] as string), {
        taskId: f.task.id,
        contextId: randomUUIDv7(),
      }),
    );
    expect(codeOf(r)).toBe(-32602);
  });

  it('returns the current task with GetTask', async () => {
    const f = await quote();
    expect(taskOf(await call('GetTask', f.task.id))).toMatchObject({
      id: f.task.id,
      state: 'TASK_STATE_INPUT_REQUIRED',
      payload: { type: 'OFFER' },
    });
  });
});
