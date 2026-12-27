// SPDX-License-Identifier: Apache-2.0
// T035 (Feature 003, US2): only the caller's own agreements can become orders (Q3; FR-005, FR-017;
// D-048). Unknown and foreign negotiations get one identical -32001 NEGOTIATION_NOT_FOUND (existence
// is not revealed); a correlation mismatch on the caller's own negotiation is -32602
// ORDER_CORRELATION_MISMATCH. No refusal creates a task, an order, a duplicate record or a stock change.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buyerCaller, callerFor, putProduct, type Caller } from '../support/a2a.js';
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
let mine: AgreedIds;
let mineToo: AgreedIds;
let theirs: AgreedIds;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  other = await activateSecondBuyer(h);
  otherToken = await callerFor(h, other.agentId, h.market.agentId);
  await putProduct(h, 'own-item', { listPriceCents: 600, floorPriceCents: 500, stockQuantity: 10 });
  mine = await agreedNegotiation(h, { productId: 'own-item', quantity: 1, token });
  mineToo = await agreedNegotiation(h, { productId: 'own-item', quantity: 1, token });
  theirs = await agreedNegotiation(h, { productId: 'own-item', quantity: 1, token: otherToken });
});
afterAll(async () => {
  await other?.close();
  await h?.close();
});

/** Sends, asserts nothing changed, and returns the error. */
async function refused(t: Caller, body: Record<string, unknown>) {
  const before = orderStateSnapshot(h);
  const stock = await stockOf(h, 'own-item');
  const r = await sendOrder(h, t, body);
  expect(orderStateSnapshot(h)).toEqual(before);
  expect(await stockOf(h, 'own-item')).toBe(stock);
  return r;
}
const withoutId = (text: string) => text.replace(/"id":"[^"]*"/, '"id":"_"');

describe('unknown and foreign negotiations → one identical -32001 NEGOTIATION_NOT_FOUND', () => {
  it('another buyer’s agreement and an unknown negotiation are indistinguishable', async () => {
    const foreign = await refused(token, orderMessage('PLACE_ORDER', theirs));
    const unknown = await refused(
      token,
      orderMessage('PLACE_ORDER', { ...mine, negotiationId: randomUUIDv7() }),
    );
    expect(errorOf(foreign)).toEqual({
      code: -32001,
      reason: 'NEGOTIATION_NOT_FOUND',
      domain: 'aen.order',
    });
    expect(withoutId(foreign.text)).toBe(withoutId(unknown.text));
  });

  it('a foreign negotiation with its own (correct) correlation is still not found', async () => {
    // Even knowing the other buyer's context and task does not reveal anything.
    const r = await refused(token, orderMessage('PLACE_ORDER', theirs));
    expect(errorOf(r).code).toBe(-32001);
  });

  it('the other buyer can order its own agreement (control)', async () => {
    const r = await sendOrder(h, otherToken, orderMessage('PLACE_ORDER', theirs));
    expect((r.json['result'] as { task: { status: { state: string } } }).task.status.state).toBe(
      'TASK_STATE_COMPLETED',
    );
  });
});

describe('correlation on the caller’s own negotiation → -32602 ORDER_CORRELATION_MISMATCH', () => {
  const MISMATCH = { code: -32602, reason: 'ORDER_CORRELATION_MISMATCH', domain: 'aen.order' };

  it.each([
    ['a random contextId', () => ({ contextId: randomUUIDv7() })],
    ['another own negotiation’s contextId', () => ({ contextId: mineToo.contextId })],
    ['a random referenced task', () => ({ referenceTaskIds: [randomUUIDv7()] })],
    ['another own negotiation’s task', () => ({ referenceTaskIds: [mineToo.taskId] })],
    ['a foreign negotiation’s task', () => ({ referenceTaskIds: [theirs.taskId] })],
  ])('%s', async (_l, override) => {
    const r = await refused(token, orderMessage('PLACE_ORDER', mine, override()));
    expect(errorOf(r)).toEqual(MISMATCH);
  });

  it('a correct request afterwards places the order', async () => {
    const r = await sendOrder(h, token, orderMessage('PLACE_ORDER', mine));
    expect((r.json['result'] as { task: { status: { state: string } } }).task.status.state).toBe(
      'TASK_STATE_COMPLETED',
    );
  });
});
