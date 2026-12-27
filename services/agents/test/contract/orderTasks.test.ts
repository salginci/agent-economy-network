// SPDX-License-Identifier: Apache-2.0
// T021 (Feature 003): GetTask and CancelTask on order tasks (D-048, OD-7;
// contracts/a2a-order-mapping.md §6). Order tasks are seeded directly in the Market store (test data)
// because the order operations are implemented by the user-story tasks.
// Feature 003 T064 (US7; Q13, US7-AC6/7, OD-2, OD-7): CancelTask on a real order-creation task is
// -32002 and changes nothing; cancelling an order is CANCEL_ORDER only, and the seller owner has no
// cancellation route or command.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertOrderTask } from '../../src/market/order/repository.js';
import { buildOrderAgentMessage } from '../../src/shared/a2a/messages.js';
import { ORDER_NOTICE } from '../../src/shared/order/contract.js';
import { runOrdersCommand } from '../../src/cli/ordersCommand.js';
import { buyerCaller, callerFor, putProduct, rpc, taskOf, type Caller } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import {
  activateSecondBuyer,
  agreedNegotiation,
  errorOf,
  orderMessage,
  orderStateSnapshot,
  sendOrder,
  stockOf,
  type AgreedIds,
} from '../support/order.js';

let h: Harness;
let token: Caller;
let other: Awaited<ReturnType<typeof activateSecondBuyer>>;
let otherToken: Caller;
let agreed: AgreedIds;
let orderTaskId: string;
/** A contract-valid stored order task: GET_ORDER answered NO_ORDER (test data). */
const storedTask = (id: string, contextId: string) => ({
  id,
  contextId,
  status: {
    state: 'TASK_STATE_COMPLETED',
    timestamp: '2026-12-12T10:00:00.000Z',
    message: buildOrderAgentMessage(
      {
        contract: 'aen.order',
        version: '1.0',
        type: 'ORDER_RESPONSE',
        negotiationId: agreed.negotiationId,
        truthLabel: 'LIVE',
        inResponseTo: 'GET_ORDER',
        result: 'NO_ORDER',
        respondedAt: '2026-12-12T10:00:00.000Z',
        notice: ORDER_NOTICE,
      },
      {
        messageId: 'status-message-1',
        taskId: id,
        contextId,
        referenceTaskIds: [agreed.taskId],
      },
    ),
  },
});

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  other = await activateSecondBuyer(h);
  otherToken = await callerFor(h, other.agentId, h.market.agentId);
  await putProduct(h, 'ot-item', { listPriceCents: 1000, floorPriceCents: 800, stockQuantity: 7 });
  agreed = await agreedNegotiation(h, { productId: 'ot-item', quantity: 2, token });
  orderTaskId = randomUUIDv7();
  const store = h.market.runtime.store;
  store.transaction(() =>
    insertOrderTask(store.db, {
      task_id: orderTaskId,
      context_id: agreed.contextId,
      buyer_agent_id: h.personal.agentId,
      negotiation_id: agreed.negotiationId,
      order_id: null,
      request_type: 'GET_ORDER',
      task_state: 'TASK_STATE_COMPLETED',
      task_json: JSON.stringify(storedTask(orderTaskId, agreed.contextId)),
      created_at: '2026-12-12T10:00:00.000Z',
    }),
  );
});
afterAll(async () => {
  await other?.close();
  await h?.close();
});

const call = (method: string, id: string, t = token) =>
  rpc(h, t, { jsonrpc: '2.0', id: 'x', method, params: { id } });

describe('GetTask on order tasks', () => {
  it('returns the stored task exactly', async () => {
    const r = await call('GetTask', orderTaskId);
    expect(r.json['result']).toEqual(storedTask(orderTaskId, agreed.contextId));
  });

  it('another caller, or an unknown ID → uniform -32001', async () => {
    const a = errorOf(await call('GetTask', orderTaskId, otherToken));
    const b = errorOf(await call('GetTask', randomUUIDv7(), otherToken));
    expect(a.code).toBe(-32001);
    expect(b).toEqual(a);
  });
});

describe('CancelTask on order tasks (OD-7)', () => {
  it('is always -32002 and changes nothing', async () => {
    const before = orderStateSnapshot(h);
    const stock = await stockOf(h, 'ot-item');
    expect(errorOf(await call('CancelTask', orderTaskId)).code).toBe(-32002);
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(await stockOf(h, 'ot-item')).toBe(stock);
    expect(
      JSON.parse(
        (
          h.market.runtime.store.db
            .prepare('SELECT task_json FROM order_task WHERE task_id = ?')
            .get(orderTaskId) as {
            task_json: string;
          }
        ).task_json,
      ),
    ).toEqual(storedTask(orderTaskId, agreed.contextId));
  });

  it('another caller → -32001, not -32002 (existence not revealed)', async () => {
    expect(errorOf(await call('CancelTask', orderTaskId, otherToken)).code).toBe(-32001);
  });
});

describe('negotiation tasks are unchanged', () => {
  it('GetTask returns the AGREED negotiation task; CancelTask on it is -32002 as in Feature 002', async () => {
    const t = taskOf(await call('GetTask', agreed.taskId));
    expect(t.state).toBe('TASK_STATE_COMPLETED');
    expect(t.payload['outcome']).toBe('AGREED');
    expect(errorOf(await call('CancelTask', agreed.taskId)).code).toBe(-32002);
  });
});

describe('T064: a placed order is never cancelled through A2A CancelTask (OD-7)', () => {
  it('CancelTask on the real order-creation task → -32002; the order stays PLACED and stock unchanged', async () => {
    await putProduct(h, 'ot-real', {
      listPriceCents: 1000,
      floorPriceCents: 800,
      stockQuantity: 6,
    });
    const ids = await agreedNegotiation(h, { productId: 'ot-real', quantity: 2, token });
    const placed = taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', ids)));
    expect(placed).toMatchObject({ state: 'TASK_STATE_COMPLETED', payload: { result: 'PLACED' } });
    const orderId = (placed.payload['order'] as { orderId: string }).orderId;
    const creationTask = (
      h.market.runtime.store.db
        .prepare('SELECT creation_task_id FROM market_order WHERE order_id = ?')
        .get(orderId) as { creation_task_id: string }
    ).creation_task_id;
    expect(creationTask).toBe(placed.id);

    const before = orderStateSnapshot(h);
    const r = errorOf(await call('CancelTask', creationTask));
    expect(r.code).toBe(-32002);
    expect(orderStateSnapshot(h)).toEqual(before);
    expect(await stockOf(h, 'ot-real')).toBe(4);
    expect(
      h.market.runtime.store.db
        .prepare('SELECT status, canceled_at, cancel_task_id FROM market_order WHERE order_id = ?')
        .get(orderId),
    ).toEqual({ status: 'PLACED', canceled_at: null, cancel_task_id: null });
    // GetTask still returns the terminal creation snapshot.
    expect(taskOf(await call('GetTask', creationTask)).payload['result']).toBe('PLACED');

    // The cancellation itself is a CANCEL_ORDER business request in its own new task.
    const canceled = taskOf(
      await sendOrder(h, token, orderMessage('CANCEL_ORDER', ids, { orderId })),
    );
    expect(canceled).toMatchObject({
      state: 'TASK_STATE_COMPLETED',
      payload: { result: 'CANCELED' },
    });
    expect(canceled.id).not.toBe(creationTask);
    // CancelTask on the (terminal) cancellation task is -32002 too.
    expect(errorOf(await call('CancelTask', canceled.id)).code).toBe(-32002);
  });

  it('the seller owner has no cancellation route or command (OD-2, FR-020d)', async () => {
    const owner = await h.ownerCredential(h.market.ownerSubject);
    const base = `http://localhost:${h.market.port}/owner/v1/orders`;
    const orderId = randomUUIDv7();
    for (const [method, url] of [
      ['DELETE', base],
      ['POST', base],
      ['DELETE', `${base}/${orderId}`],
      ['POST', `${base}/${orderId}/cancel`],
      ['PATCH', `${base}/${orderId}`],
    ] as const) {
      const res = await fetch(url, { method, headers: { authorization: owner } });
      expect([404, 405], `${method} ${url}`).toContain(res.status);
    }
    const file = h.writeConfig('ot-catalog.env', {
      AEN_ENVIRONMENT_PROFILE: 'test',
      AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
      AEN_MARKET_AGENT_URL: `http://localhost:${h.market.port}`,
      AEN_OWNER_CREDENTIAL: owner,
    });
    const out: string[] = [];
    const io = {
      stdout: (t: string) => out.push(t),
      stderr: (t: string) => out.push(t),
      shellEnv: {},
    };
    expect(await runOrdersCommand(['--config', file, 'cancel', orderId], io)).toBe(2);
    expect(out.join('\n')).toMatch(/usage: orders --config <catalog file> list/);
  });
});
