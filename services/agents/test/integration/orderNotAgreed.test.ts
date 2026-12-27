// SPDX-License-Identifier: Apache-2.0
// T036 (Feature 003, US2): only AGREED negotiations can become orders (Q4, US2-AC1; FR-005).
// OFFERED, REJECTED (buyer declined, and product not available), CANCELED and EXPIRED negotiations
// come from the real Feature 002 flow. NO_AGREEMENT and FAILED need many rounds or a seller fault to
// reach, so they are inserted as test-data rows owned by the caller. Each order request is
// TASK_STATE_REJECTED with REFUSED / NEGOTIATION_NOT_AGREED, with no order and no stock change.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buyerCaller,
  payloads,
  putProduct,
  rpc,
  sendMessage,
  taskOf,
  type TaskView,
  type Caller,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { orderMessage, sendOrder, stockOf } from '../support/order.js';

let h: Harness;
let token: Caller;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  await putProduct(h, 'na-item', { listPriceCents: 600, floorPriceCents: 500, stockQuantity: 10 });
});
afterAll(async () => {
  await h?.close();
});

interface Ids {
  negotiationId: string;
  taskId: string;
  contextId: string;
}

async function quote(productId = 'na-item'): Promise<{ ids: Ids; task: TaskView }> {
  const negotiationId = randomUUIDv7();
  const task = taskOf(
    await rpc(h, token, sendMessage(payloads.quote(negotiationId, productId, 1))),
  );
  return { ids: { negotiationId, taskId: task.id, contextId: task.contextId }, task };
}

const state = (nid: string) =>
  (
    h.market.runtime.store.db
      .prepare('SELECT state FROM negotiation WHERE negotiation_id = ?')
      .get(nid) as { state: string }
  ).state;

/** A final negotiation row owned by the harness buyer (test data for hard-to-reach outcomes). */
function finalRow(outcome: 'NO_AGREEMENT' | 'FAILED'): Ids {
  const ids = { negotiationId: randomUUIDv7(), taskId: randomUUIDv7(), contextId: randomUUIDv7() };
  const now = h.market.runtime.store.nowIso();
  h.market.runtime.store.db
    .prepare(
      `INSERT INTO negotiation (negotiation_id, task_id, context_id, buyer_agent_id, product_id, quantity, state,
         task_state, outcome, outcome_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'na-item', 1, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ids.negotiationId,
      ids.taskId,
      ids.contextId,
      h.personal.agentId,
      outcome,
      outcome === 'FAILED' ? 'TASK_STATE_FAILED' : 'TASK_STATE_COMPLETED',
      outcome,
      outcome === 'FAILED' ? 'SELLER_ERROR' : 'ROUNDS_EXHAUSTED',
      now,
      now,
    );
  return ids;
}

async function expectNotAgreed(ids: Ids) {
  const stock = await stockOf(h, 'na-item');
  const r = await sendOrder(h, token, orderMessage('PLACE_ORDER', ids));
  const task = (
    r.json['result'] as {
      task: { status: { state: string; message: { parts: { data: Record<string, unknown> }[] } } };
    }
  ).task;
  expect(task.status.state).toBe('TASK_STATE_REJECTED');
  expect(task.status.message.parts[0]?.data).toMatchObject({
    result: 'REFUSED',
    reason: 'NEGOTIATION_NOT_AGREED',
  });
  expect(task.status.message.parts[0]?.data).not.toHaveProperty('order');
  expect(task.status.message.parts[0]?.data).not.toHaveProperty('orderWindowEndsAt');
  const orders = h.market.runtime.store.db
    .prepare('SELECT COUNT(*) AS c FROM market_order WHERE negotiation_id = ?')
    .get(ids.negotiationId) as { c: number };
  expect(orders.c).toBe(0);
  expect(await stockOf(h, 'na-item')).toBe(stock);
  const refusedEvents = h.market.runtime.store.db
    .prepare(
      "SELECT summary_json FROM agent_event WHERE negotiation_id = ? AND event_type = 'ORDER_REFUSED'",
    )
    .all(ids.negotiationId) as { summary_json: string }[];
  expect(
    refusedEvents.map((e) => (JSON.parse(e.summary_json) as { reason: string }).reason),
  ).toEqual(['NEGOTIATION_NOT_AGREED']);
}

describe('US2-AC1: a negotiation that is not AGREED cannot be ordered', () => {
  it('OFFERED (still open)', async () => {
    const { ids } = await quote();
    expect(state(ids.negotiationId)).toBe('OFFERED');
    await expectNotAgreed(ids);
  });

  it('REJECTED by the buyer’s decline', async () => {
    const { ids, task } = await quote();
    await rpc(
      h,
      token,
      sendMessage(
        payloads.decline(ids.negotiationId, task.payload['offerId'] as string, 'BUYER_DECLINED'),
        {
          taskId: ids.taskId,
          contextId: ids.contextId,
        },
      ),
    );
    expect(state(ids.negotiationId)).toBe('REJECTED');
    await expectNotAgreed(ids);
  });

  it('REJECTED because the product was not available', async () => {
    const { ids } = await quote('na-missing-product');
    expect(state(ids.negotiationId)).toBe('REJECTED');
    await expectNotAgreed(ids);
  });

  it('CANCELED by the buyer', async () => {
    const { ids } = await quote();
    await rpc(h, token, {
      jsonrpc: '2.0',
      id: 'c',
      method: 'CancelTask',
      params: { id: ids.taskId },
    });
    expect(state(ids.negotiationId)).toBe('CANCELED');
    await expectNotAgreed(ids);
  });

  it('EXPIRED (offer validity passed on the Market store clock)', async () => {
    const { ids } = await quote();
    h.marketClock.advance(6 * 60 * 1000);
    try {
      await rpc(h, token, {
        jsonrpc: '2.0',
        id: 'g',
        method: 'GetTask',
        params: { id: ids.taskId },
      });
      expect(state(ids.negotiationId)).toBe('EXPIRED');
      await expectNotAgreed(ids);
    } finally {
      h.marketClock.advance(-6 * 60 * 1000);
    }
  });

  it.each(['NO_AGREEMENT', 'FAILED'] as const)('%s (test-data row)', async (outcome) => {
    await expectNotAgreed(finalRow(outcome));
  });
});
