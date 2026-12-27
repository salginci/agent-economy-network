// SPDX-License-Identifier: Apache-2.0
// T047 (US3): seller-side negotiation (FR-017–FR-019, FR-022, D-034; data-model.md §4). Each case
// asserts both layers: the A2A task state and the negotiation outcome.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buyerCaller,
  payloads,
  putProduct,
  removeProduct,
  rpc,
  sendMessage,
  taskOf,
  type TaskView,
  type Caller,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
let token: Caller;
const QTY = 2;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  await putProduct(h, 'test-neg', { listPriceCents: 1000, floorPriceCents: 800 });
});
afterAll(async () => h?.close());

interface Flow {
  nid: string;
  task: TaskView;
}

async function quote(productId = 'test-neg'): Promise<Flow> {
  const nid = randomUUIDv7();
  const r = await rpc(h, token, sendMessage(payloads.quote(nid, productId, QTY)));
  return { nid, task: taskOf(r) };
}

const offerId = (t: TaskView) => t.payload['offerId'] as string;

async function counter(f: Flow, round: number, unitCents: number, inResponseTo = offerId(f.task)) {
  return rpc(
    h,
    token,
    sendMessage(payloads.counter(f.nid, inResponseTo, round, unitCents, QTY), {
      taskId: f.task.id,
      contextId: f.task.contextId,
    }),
  );
}

async function step(f: Flow, round: number, unitCents: number): Promise<TaskView> {
  const r = await counter(f, round, unitCents);
  f.task = taskOf(r);
  return f.task;
}

const errorReason = (r: Awaited<ReturnType<typeof rpc>>) =>
  (r.json['error'] as { code: number; data?: { reason: string }[] } | undefined) ?? { code: 0 };

async function getTask(f: Flow): Promise<TaskView> {
  return taskOf(
    await rpc(h, token, { jsonrpc: '2.0', id: 'g', method: 'GetTask', params: { id: f.task.id } }),
  );
}

describe('US-3.1: counter at or above the floor', () => {
  it('agrees at the counter price; task COMPLETED', async () => {
    const f = await quote();
    const t = await step(f, 1, 850);
    expect(t.state).toBe('TASK_STATE_COMPLETED');
    expect(t.payload).toMatchObject({
      type: 'OUTCOME',
      outcome: 'AGREED',
      agreedTerms: {
        unitPrice: { amountCents: 850 },
        totalPrice: { amountCents: 1700 },
        quantity: QTY,
        productId: 'test-neg',
      },
    });
    expect(t.payload).not.toHaveProperty('reason');
  });
});

describe('US-3.2: counter below the floor', () => {
  it('answers halfway (rounded up), never below the floor; task INPUT_REQUIRED', async () => {
    const f = await quote();
    const t = await step(f, 1, 700); // ceil((1000 + 700) / 2) = 850
    expect(t.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(t.payload).toMatchObject({
      type: 'OFFER',
      round: 1,
      isFinal: false,
      unitPrice: { amountCents: 850 },
    });
    const g = await quote();
    expect(await step(g, 1, 500)).toMatchObject({ payload: { unitPrice: { amountCents: 800 } } }); // raised to the floor
  });
});

describe('US-3.4 / I-1: the final response', () => {
  it('makes one final offer after round 3; DECLINE / ROUNDS_EXHAUSTED → NO_AGREEMENT, task COMPLETED', async () => {
    const f = await quote();
    await step(f, 1, 500);
    await step(f, 2, 600);
    const final = await step(f, 3, 650);
    expect(final).toMatchObject({
      state: 'TASK_STATE_INPUT_REQUIRED',
      payload: { round: 3, isFinal: true },
    });
    const r = await rpc(
      h,
      token,
      sendMessage(payloads.decline(f.nid, offerId(final), 'ROUNDS_EXHAUSTED'), {
        taskId: f.task.id,
        contextId: f.task.contextId,
      }),
    );
    expect(taskOf(r)).toMatchObject({
      state: 'TASK_STATE_COMPLETED',
      payload: { outcome: 'NO_AGREEMENT', reason: 'ROUNDS_EXHAUSTED' },
    });
  });
});

describe('US-3.10: round limit', () => {
  it('refuses a counteroffer after the final offer with ROUND_LIMIT_EXCEEDED and no state change', async () => {
    const f = await quote();
    await step(f, 1, 500);
    await step(f, 2, 600);
    const final = await step(f, 3, 650);
    const r = await counter(f, 3, 700, offerId(final));
    expect(errorReason(r)).toMatchObject({
      code: -32602,
      data: [{ reason: 'ROUND_LIMIT_EXCEEDED' }],
    });
    expect(await getTask(f)).toMatchObject({
      state: 'TASK_STATE_INPUT_REQUIRED',
      payload: { offerId: offerId(final), isFinal: true },
    });
  });

  it('cannot even express a round-4 counteroffer under the strict v1 schema', async () => {
    const f = await quote();
    const body = sendMessage(
      { ...payloads.counter(f.nid, offerId(f.task), 1, 700, QTY), round: 4 },
      { taskId: f.task.id },
    );
    expect(errorReason(await rpc(h, token, body))).toMatchObject({
      code: -32602,
      data: [{ reason: 'NEGOTIATION_CONTRACT_INVALID' }],
    });
  });
});

describe('FR-022: non-current offers', () => {
  it('refuses OFFER_SUPERSEDED with no state change', async () => {
    const f = await quote();
    const first = offerId(f.task);
    const t = await step(f, 1, 700);
    const accept = await rpc(
      h,
      token,
      sendMessage(payloads.accept(f.nid, first), { taskId: f.task.id }),
    );
    expect(errorReason(accept)).toMatchObject({
      code: -32602,
      data: [{ reason: 'OFFER_SUPERSEDED' }],
    });
    const stale = await counter(f, 2, 750, first);
    expect(errorReason(stale)).toMatchObject({
      code: -32602,
      data: [{ reason: 'OFFER_SUPERSEDED' }],
    });
    expect(await getTask(f)).toMatchObject({
      state: 'TASK_STATE_INPUT_REQUIRED',
      payload: { offerId: offerId(t) },
    });
  });
});

describe('US-3.5: expired offer', () => {
  it('turns an acceptance after expiry into EXPIRED; task COMPLETED', async () => {
    const f = await quote();
    h.marketClock.advance(5 * 60 * 1000); // exactly at expiresAt: no longer valid
    try {
      const r = await rpc(
        h,
        token,
        sendMessage(payloads.accept(f.nid, offerId(f.task)), { taskId: f.task.id }),
      );
      expect(taskOf(r)).toMatchObject({
        state: 'TASK_STATE_COMPLETED',
        payload: { outcome: 'EXPIRED', reason: 'OFFER_EXPIRED' },
      });
    } finally {
      h.marketClock.advance(-5 * 60 * 1000);
    }
  });
});

describe('commercial rejection versus refusing the task (D-034)', () => {
  it('buyer DECLINE / BUYER_DECLINED → REJECTED with task COMPLETED', async () => {
    const f = await quote();
    const r = await rpc(
      h,
      token,
      sendMessage(payloads.decline(f.nid, offerId(f.task), 'BUYER_DECLINED'), {
        taskId: f.task.id,
      }),
    );
    expect(taskOf(r)).toMatchObject({
      state: 'TASK_STATE_COMPLETED',
      payload: { outcome: 'REJECTED', reason: 'BUYER_DECLINED' },
    });
  });

  it('a product removed before a new seller response → REJECTED with task REJECTED', async () => {
    await putProduct(h, 'test-neg-removed', { listPriceCents: 1000, floorPriceCents: 800 });
    const f = await quote('test-neg-removed');
    await removeProduct(h, 'test-neg-removed');
    const t = await step(f, 1, 500);
    expect(t).toMatchObject({
      state: 'TASK_STATE_REJECTED',
      payload: { outcome: 'REJECTED', reason: 'PRODUCT_REMOVED' },
    });
  });

  it('ROUNDS_EXHAUSTED before the final offer is not a valid decline', async () => {
    const f = await quote();
    const r = await rpc(
      h,
      token,
      sendMessage(payloads.decline(f.nid, offerId(f.task), 'ROUNDS_EXHAUSTED'), {
        taskId: f.task.id,
      }),
    );
    expect(errorReason(r)).toMatchObject({
      code: -32602,
      data: [{ reason: 'NEGOTIATION_CONTRACT_INVALID' }],
    });
  });
});
