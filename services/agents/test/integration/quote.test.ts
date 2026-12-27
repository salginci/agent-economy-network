// SPDX-License-Identifier: Apache-2.0
// T044 (US2): quote request and structured offer (FR-006, FR-007, FR-014, FR-015, FR-017, FR-021,
// D-034, D-035). Seller side over real HTTP A2A with real issuer tokens; buyer side through the
// Personal Agent's quote step.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { validateA2A } from '../../src/shared/a2a/schema.js';
import { exportEvents } from '../../src/shared/events.js';
import { validateNegotiationPayload } from '../../src/shared/negotiation/contract.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import {
  buyerCaller,
  count,
  payloads,
  putProduct,
  removeProduct,
  rpc,
  sendMessage,
  taskOf,
  type Caller,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
let token: Caller;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
  await putProduct(h, 'test-quote', {
    listPriceCents: 499,
    floorPriceCents: 400,
    stockQuantity: 5,
  });
  await putProduct(h, 'test-no-stock', {
    listPriceCents: 250,
    floorPriceCents: 200,
    stockQuantity: 0,
  });
  await putProduct(h, 'test-removed', { listPriceCents: 300, floorPriceCents: 250 });
  await removeProduct(h, 'test-removed');
});
afterAll(async () => h?.close());

function expectValidResponse(r: Awaited<ReturnType<typeof rpc>>): void {
  expect(r.status).toBe(200);
  const result = r.json['result'] as Record<string, unknown>;
  expect(validateA2A('Send Message Response', result)).toEqual({ ok: true });
  expect(validateNegotiationPayload(taskOf(r).payload)).toMatchObject({ ok: true });
}

describe('US-2.1: quote request', () => {
  it('returns INPUT_REQUIRED with a round-0 OFFER at the current list price, valid 5 minutes', async () => {
    const nid = randomUUIDv7();
    const r = await rpc(h, token, sendMessage(payloads.quote(nid, 'test-quote', 2)));
    expectValidResponse(r);
    const t = taskOf(r);
    expect(t.state).toBe('TASK_STATE_INPUT_REQUIRED');
    expect(t.payload).toMatchObject({
      type: 'OFFER',
      negotiationId: nid,
      round: 0,
      isFinal: false,
      productId: 'test-quote',
      productName: 'Test item test-quote',
      unit: 'each',
      quantity: 2,
      unitPrice: { currency: 'USD', amountCents: 499 },
      totalPrice: { currency: 'USD', amountCents: 998 },
      truthLabel: 'LIVE',
    });
    expect(
      Date.parse(t.payload['expiresAt'] as string) - Date.parse(t.payload['issuedAt'] as string),
    ).toBe(300_000);
    // Buyer identity comes from the token subject.
    const row = h.market.runtime.store.db
      .prepare('SELECT buyer_agent_id, task_id FROM negotiation WHERE negotiation_id = ?')
      .get(nid);
    expect(row).toEqual({ buyer_agent_id: h.personal.agentId, task_id: t.id });
  });

  it('quotes a product with zero stock: stock is never read (I-2, FR-027b)', async () => {
    const r = await rpc(h, token, sendMessage(payloads.quote(randomUUIDv7(), 'test-no-stock', 3)));
    expectValidResponse(r);
    expect(taskOf(r)).toMatchObject({
      state: 'TASK_STATE_INPUT_REQUIRED',
      payload: { type: 'OFFER', unitPrice: { amountCents: 250 } },
    });
  });
});

describe('US-2.2: unknown or removed product', () => {
  for (const productId of ['test-unknown', 'test-removed']) {
    it(`refuses ${productId} with TASK_STATE_REJECTED and OUTCOME REJECTED / PRODUCT_NOT_AVAILABLE`, async () => {
      const r = await rpc(h, token, sendMessage(payloads.quote(randomUUIDv7(), productId, 1)));
      expectValidResponse(r);
      expect(taskOf(r)).toMatchObject({
        state: 'TASK_STATE_REJECTED',
        payload: { type: 'OUTCOME', outcome: 'REJECTED', reason: 'PRODUCT_NOT_AVAILABLE' },
      });
      expect(taskOf(r).payload).not.toHaveProperty('agreedTerms');
    });
  }
});

describe('US-2.3: invalid requests', () => {
  const errorOf = (r: Awaited<ReturnType<typeof rpc>>) =>
    r.json['error'] as { code: number; data?: { reason: string }[] };

  it('refuses a malformed payload with -32602 NEGOTIATION_CONTRACT_INVALID and creates no rows', async () => {
    const before = [count(h, 'negotiation'), count(h, 'processed_message'), count(h, 'offer')];
    for (const bad of [
      { ...payloads.quote(randomUUIDv7(), 'test-quote', 0) },
      { ...payloads.quote(randomUUIDv7(), 'test-quote', 1), buyerAgentId: h.personal.agentId },
      { ...payloads.quote(randomUUIDv7(), 'test-quote', 1), truthLabel: 'SIMULATED' },
      { ...payloads.quote(randomUUIDv7(), 'test-quote', 1), version: '2.0' },
      payloads.accept(randomUUIDv7(), randomUUIDv7()), // a buyer message without a task
    ]) {
      const r = await rpc(h, token, sendMessage(bad));
      expect(errorOf(r)).toMatchObject({
        code: -32602,
        data: [{ reason: 'NEGOTIATION_CONTRACT_INVALID' }],
      });
    }
    expect([count(h, 'negotiation'), count(h, 'processed_message'), count(h, 'offer')]).toEqual(
      before,
    );
  });

  it('requires A2A-Version 1.0 (-32009) and the extension (-32008)', async () => {
    const body = sendMessage(payloads.quote(randomUUIDv7(), 'test-quote', 1));
    // A removed version header breaks the signature: refused before any JSON-RPC processing.
    expect((await rpc(h, token, body, { 'a2a-version': undefined })).status).toBe(401);
    expect(errorOf(await rpc(h, token, body, { 'a2a-version': '0.3' })).code).toBe(-32009);
    expect(errorOf(await rpc(h, token, body, { 'a2a-extensions': undefined })).code).toBe(-32008);
  });

  it('refuses two parts with -32602', async () => {
    const body = sendMessage(payloads.quote(randomUUIDv7(), 'test-quote', 1)) as unknown as {
      params: { message: { parts: unknown[] } };
    };
    body.params.message.parts = [...body.params.message.parts, ...body.params.message.parts];
    expect(errorOf(await rpc(h, token, body))).toMatchObject({
      code: -32602,
      data: [{ reason: 'NEGOTIATION_CONTRACT_INVALID' }],
    });
  });

  it('maps invalid JSON to -32700 and an invalid envelope to -32600', async () => {
    expect(errorOf(await rpc(h, token, '{not json')).code).toBe(-32700);
    expect(errorOf(await rpc(h, token, { jsonrpc: '2.0', method: 'SendMessage' })).code).toBe(
      -32600,
    );
  });
});

describe('US-2.4: duplicate and reused message IDs', () => {
  it('replays a duplicate byte for byte without a second negotiation', async () => {
    const messageId = randomUUIDv7();
    const body = sendMessage(payloads.quote(randomUUIDv7(), 'test-quote', 1), { messageId });
    const first = await rpc(h, token, body);
    const negotiations = count(h, 'negotiation');
    const second = await rpc(h, token, body);
    expect(second.text).toBe(first.text);
    expect(count(h, 'negotiation')).toBe(negotiations);
    expect(
      exportEvents(h.market.runtime.store).filter(
        (e) => e.eventType === 'DUPLICATE_MESSAGE_REPLAYED' && e.messageId === messageId,
      ),
    ).toHaveLength(1);
  });

  it('refuses a reused message ID with a different payload (MESSAGE_ID_REUSED)', async () => {
    const messageId = randomUUIDv7();
    await rpc(
      h,
      token,
      sendMessage(payloads.quote(randomUUIDv7(), 'test-quote', 1), { messageId }),
    );
    const r = await rpc(
      h,
      token,
      sendMessage(payloads.quote(randomUUIDv7(), 'test-quote', 2), { messageId }),
    );
    expect(r.json['error']).toMatchObject({
      code: -32602,
      data: [{ reason: 'MESSAGE_ID_REUSED' }],
    });
  });
});

describe('buyer side: the Personal Agent quote step', () => {
  let store: AgentStore;
  beforeAll(() => {
    store = openPersonalStore(h.personal.config);
  });
  afterAll(() => store?.close());

  it('discovers, authenticates and records the quote in both agents (MVP end to end)', async () => {
    const negotiator = createPersonalNegotiator({ config: h.personal.config, store });
    const r = await negotiator.requestQuote({ productId: 'test-quote', quantity: 3 });
    expect(r, JSON.stringify(r)).toMatchObject({
      ok: true,
      offer: { round: 0, unitPrice: { amountCents: 499 }, quantity: 3 },
    });
    if (!r.ok) throw new Error('unreachable');
    const buyerRow = store.db
      .prepare('SELECT state, task_id, seller_agent_id FROM negotiation WHERE negotiation_id = ?')
      .get(r.negotiationId);
    expect(buyerRow).toMatchObject({ state: 'OFFERED', seller_agent_id: h.market.agentId });
    const sellerRow = h.market.runtime.store.db
      .prepare('SELECT state, task_id FROM negotiation WHERE negotiation_id = ?')
      .get(r.negotiationId) as { state: string; task_id: string };
    expect(sellerRow.state).toBe('OFFERED');
    expect((buyerRow as { task_id: string }).task_id).toBe(sellerRow.task_id);
    const buyerTypes = exportEvents(store, { negotiationId: r.negotiationId }).map(
      (e) => e.eventType,
    );
    expect(buyerTypes).toEqual([
      'COUNTERPART_DISCOVERED',
      'COUNTERPART_VALIDATED',
      'ACTIVE_CHECK_PASSED',
      'COUNTERPART_VALIDATED',
      'MESSAGE_SENT',
      'MESSAGE_RECEIVED',
      'NEGOTIATION_STATE_CHANGED',
    ]);
    const sellerTypes = exportEvents(h.market.runtime.store, {
      negotiationId: r.negotiationId,
    }).map((e) => e.eventType);
    expect(sellerTypes).toEqual([
      'MESSAGE_RECEIVED',
      'DECISION',
      'NEGOTIATION_STATE_CHANGED',
      'MESSAGE_SENT',
    ]);
    // Offers are stored identically on both sides.
    const offerCols = 'offer_id, kind, round, unit_price_cents, total_cents, issued_at, expires_at';
    expect(
      store.db
        .prepare(`SELECT ${offerCols} FROM offer WHERE negotiation_id = ?`)
        .all(r.negotiationId),
    ).toEqual(
      h.market.runtime.store.db
        .prepare(`SELECT ${offerCols} FROM offer WHERE negotiation_id = ?`)
        .all(r.negotiationId),
    );
  });
});
