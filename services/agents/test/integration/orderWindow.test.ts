// SPDX-License-Identifier: Apache-2.0
// T037 (Feature 003, US2): the 24-hour order window (Q5, OD-5, FR-009a, D-049).
// agreedAt is the Market Agent's persisted negotiation.updated_at of the AGREED row; the Market
// store clock decides; an order is allowed only while now < agreedAt + 24 h.
//
// Part A drives the real Market A2A handler with a store whose clock the test sets exactly (the
// D-046 test-only store clock), so the boundary is checked to the millisecond. Agreements are made
// through the real Feature 002 negotiation messages on the same handler.
// Part B uses the full harness: the buyer's own clock never authorizes or refuses an order.
import { randomUUID, randomUUIDv7 } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createA2AHandler } from '../../src/market/a2a/handler.js';
import { upsertProduct } from '../../src/market/catalog/repository.js';
import { expireDue } from '../../src/market/negotiation/engine.js';
import { MARKET_MIGRATIONS } from '../../src/market/store/schema.js';
import { createOrderClient } from '../../src/personal/order/client.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { createLogger } from '../../src/shared/logger.js';
import { openStore, type AgentStore } from '../../src/shared/store/sqlite.js';
import { payloads, putProduct, sendMessage, taskOf, type RpcResult } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { NEGOTIATION_URI, ORDER_HEADER, orderMessage, stockOf } from '../support/order.js';

const DAY = 86_400_000;

describe('Part A: the exact boundary on the Market store clock', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aen-order-window-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let clockMs = Date.parse('2026-12-12T10:00:00.000Z');
  const store: AgentStore = openStore({
    path: path.join(dir, 'market.sqlite'),
    role: 'MARKET_AGENT',
    agentId: randomUUID(),
    migrations: MARKET_MIGRATIONS,
    now: () => new Date(clockMs),
  });
  const handler = createA2AHandler({ store, logger: createLogger({ level: 'silent' }) });
  const buyer = randomUUID();
  const call = (body: unknown, header: string): RpcResult => {
    const text = JSON.stringify(
      handler.handle(buyer, JSON.stringify(body), {
        'a2a-version': '1.0',
        'a2a-extensions': header,
      }),
    );
    return { status: 200, text, json: JSON.parse(text) as Record<string, unknown> };
  };
  upsertProduct(store, 'win-item', {
    name: 'Window item',
    unit: 'each',
    currency: 'USD',
    listPriceCents: 500,
    floorPriceCents: 400,
    stockQuantity: 50,
  });
  const stock = () =>
    (
      store.db
        .prepare("SELECT stock_quantity FROM catalog_product WHERE product_id = 'win-item'")
        .get() as {
        stock_quantity: number;
      }
    ).stock_quantity;

  /** A genuine agreement via Feature 002 messages at the current clock; returns ids and agreedAt. */
  function agree() {
    const negotiationId = randomUUIDv7();
    const q = taskOf(
      call(sendMessage(payloads.quote(negotiationId, 'win-item', 1)), NEGOTIATION_URI),
    );
    const a = taskOf(
      call(
        sendMessage(payloads.accept(negotiationId, q.payload['offerId'] as string), {
          taskId: q.id,
          contextId: q.contextId,
        }),
        NEGOTIATION_URI,
      ),
    );
    expect(a.payload['outcome']).toBe('AGREED');
    const agreedAt = (
      store.db
        .prepare('SELECT updated_at FROM negotiation WHERE negotiation_id = ?')
        .get(negotiationId) as {
        updated_at: string;
      }
    ).updated_at;
    return { ids: { negotiationId, taskId: q.id, contextId: q.contextId }, agreedAt };
  }

  const place = (
    ids: { negotiationId: string; taskId: string; contextId: string },
    messageId?: string,
  ) => {
    const r = call(
      orderMessage('PLACE_ORDER', ids, messageId !== undefined ? { messageId } : {}),
      ORDER_HEADER,
    );
    return taskOf(r);
  };

  it('agreedAt is the AGREED row’s updated_at, written with the Market store clock', () => {
    const { agreedAt } = agree();
    expect(agreedAt).toBe(new Date(clockMs).toISOString());
  });

  it('agreedAt + 24 h − 1 ms → PLACED, with orderWindowEndsAt = agreedAt + 24 h', () => {
    const { ids, agreedAt } = agree();
    clockMs = Date.parse(agreedAt) + DAY - 1;
    const t = place(ids);
    expect(t.state).toBe('TASK_STATE_COMPLETED');
    expect(t.payload).toMatchObject({
      result: 'PLACED',
      orderWindowEndsAt: new Date(Date.parse(agreedAt) + DAY).toISOString(),
    });
  });

  it.each([
    ['exactly agreedAt + 24 h', 0],
    ['agreedAt + 24 h + 1 ms', 1],
    ['a week later', 6 * DAY],
  ])(
    '%s → AGREEMENT_ORDER_WINDOW_EXPIRED; still AGREED; allowance not consumed; stock unchanged',
    (_l, extra) => {
      const { ids, agreedAt } = agree();
      clockMs = Date.parse(agreedAt) + DAY + extra;
      const before = stock();
      const messageId = randomUUIDv7();
      const t = place(ids, messageId);
      expect(t.state).toBe('TASK_STATE_REJECTED');
      expect(t.payload).toMatchObject({
        result: 'REFUSED',
        reason: 'AGREEMENT_ORDER_WINDOW_EXPIRED',
        orderWindowEndsAt: new Date(Date.parse(agreedAt) + DAY).toISOString(),
      });
      expect(t.payload).not.toHaveProperty('order');
      const n = store.db
        .prepare('SELECT state, updated_at FROM negotiation WHERE negotiation_id = ?')
        .get(ids.negotiationId) as { state: string; updated_at: string };
      expect(n).toEqual({ state: 'AGREED', updated_at: agreedAt });
      expect(
        store.db
          .prepare('SELECT COUNT(*) AS c FROM market_order WHERE negotiation_id = ?')
          .get(ids.negotiationId),
      ).toEqual({ c: 0 });
      expect(stock()).toBe(before);
      // D-051: the refusal response is what is stored for this messageId (a replay returns the same
      // refusal); no successful result, order or stock change is recorded.
      const stored = store.db
        .prepare('SELECT response_json FROM processed_message WHERE message_id = ?')
        .get(messageId) as { response_json: string };
      expect(JSON.stringify(JSON.parse(stored.response_json))).toContain(
        'AGREEMENT_ORDER_WINDOW_EXPIRED',
      );
      expect(place(ids, messageId).payload).toEqual(t.payload);
    },
  );

  it('no operation extends the window: refusals, the expiry sweep, GetTask and catalog changes leave agreedAt unchanged', () => {
    const { ids, agreedAt } = agree();
    clockMs = Date.parse(agreedAt) + DAY + 5;
    place(ids);
    expireDue(store);
    call(
      { jsonrpc: '2.0', id: 'g', method: 'GetTask', params: { id: ids.taskId } },
      NEGOTIATION_URI,
    );
    upsertProduct(store, 'win-item', {
      name: 'Window item',
      unit: 'each',
      currency: 'USD',
      listPriceCents: 700,
      floorPriceCents: 600, // a metadata-only change (OD-9: stock omitted keeps it)
    });
    const n = store.db
      .prepare('SELECT updated_at FROM negotiation WHERE negotiation_id = ?')
      .get(ids.negotiationId);
    expect(n).toEqual({ updated_at: agreedAt });
    expect(() =>
      store.db
        .prepare(
          "UPDATE negotiation SET updated_at = '2099-01-01T00:00:00.000Z' WHERE negotiation_id = ?",
        )
        .run(ids.negotiationId),
    ).toThrow(/final negotiation cannot change/);
  });
});

describe('Part B: the buyer’s clock never decides (full harness)', () => {
  let h: Harness;
  let store: AgentStore;
  let skewMs = 0;

  beforeAll(async () => {
    h = await startHarness();
    store = openPersonalStore(h.personal.config, () => new Date(Date.now() + skewMs));
  });
  afterAll(async () => {
    store?.close();
    await h?.close();
  });

  async function agree(productId: string) {
    await putProduct(h, productId, { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 5 });
    setLimit(store, { productId, currency: 'USD', targetCents: 500, maxCents: 500 });
    const r = await createPersonalNegotiator({ config: h.personal.config, store }).negotiate({
      productId,
      quantity: 1,
    });
    if (!r.ok || r.outcome !== 'AGREED') throw new Error('not agreed');
    return r.negotiationId;
  }

  it('buyer clock 2 days ahead, seller inside the window → PLACED', async () => {
    const nid = await agree('wb-ahead');
    skewMs = 2 * DAY;
    try {
      const r = await createOrderClient({ config: h.personal.config, store }).place(nid);
      expect(r.status).toBe('PLACED');
    } finally {
      skewMs = 0;
    }
  });

  it('seller clock 25 h later, buyer clock unchanged → REFUSED AGREEMENT_ORDER_WINDOW_EXPIRED, stock unchanged', async () => {
    const nid = await agree('wb-late');
    h.marketClock.advance(25 * 60 * 60 * 1000);
    try {
      const before = await stockOf(h, 'wb-late');
      const r = await createOrderClient({ config: h.personal.config, store }).place(nid);
      expect(r).toEqual({ status: 'REFUSED', reason: 'AGREEMENT_ORDER_WINDOW_EXPIRED' });
      expect(getBuyerOrder(store.db, nid)).toMatchObject({
        request_state: 'REFUSED',
        last_refusal_reason: 'AGREEMENT_ORDER_WINDOW_EXPIRED',
        order_id: null,
      });
      expect(await stockOf(h, 'wb-late')).toBe(before);
    } finally {
      h.marketClock.advance(-25 * 60 * 60 * 1000);
    }
  });
});
