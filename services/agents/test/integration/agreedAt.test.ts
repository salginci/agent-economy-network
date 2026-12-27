// SPDX-License-Identifier: Apache-2.0
// T038 (Feature 003, US2): the authoritative agreedAt (Q6, D-049). For a fresh agreement made through
// the real Feature 002 flow:
// - market_order.agreed_at equals the seller negotiation's updated_at;
// - it equals the decidedAt the buyer received in the OUTCOME (outbound_message.response_json);
// - the seller's NEGOTIATION_STATE_CHANGED (to AGREED) occurred_at is at or after it and < 1 s later;
// - the AGREED row cannot be updated (Feature 002 trigger), and later operations leave it unchanged.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expireDue } from '../../src/market/negotiation/engine.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { createOrderClient } from '../../src/personal/order/client.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';

let h: Harness;
let store: AgentStore;

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
});
afterAll(async () => {
  store?.close();
  await h?.close();
});

const sellerRow = (nid: string) =>
  h.market.runtime.store.db
    .prepare('SELECT state, updated_at FROM negotiation WHERE negotiation_id = ?')
    .get(nid) as { state: string; updated_at: string };

/** decidedAt from the buyer's stored OUTCOME responses (Feature 002 outbound_message). */
function buyerDecidedAt(nid: string): string[] {
  const rows = store.db
    .prepare(
      'SELECT response_json FROM outbound_message WHERE negotiation_id = ? AND response_json IS NOT NULL',
    )
    .all(nid) as { response_json: string }[];
  return rows.flatMap((r) => {
    const data = (
      JSON.parse(r.response_json) as {
        result?: {
          task?: { status?: { message?: { parts?: { data?: Record<string, unknown> }[] } } };
        };
      }
    ).result?.task?.status?.message?.parts?.[0]?.data;
    return data?.['type'] === 'OUTCOME' ? [String(data['decidedAt'])] : [];
  });
}

describe('D-049: the authoritative agreedAt', () => {
  it('equals the seller’s AGREED updated_at, the buyer’s OUTCOME.decidedAt and the order’s agreed_at; the event corroborates it', async () => {
    await putProduct(h, 'aa-item', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 5 });
    setLimit(store, { productId: 'aa-item', currency: 'USD', targetCents: 500, maxCents: 500 });
    const r = await createPersonalNegotiator({ config: h.personal.config, store }).negotiate({
      productId: 'aa-item',
      quantity: 1,
    });
    if (!r.ok || r.outcome !== 'AGREED') throw new Error('not agreed');
    const nid = r.negotiationId;
    const seller = sellerRow(nid);
    expect(seller.state).toBe('AGREED');
    expect(buyerDecidedAt(nid)).toEqual([seller.updated_at]);

    const event = exportEvents(h.market.runtime.store, { negotiationId: nid }).find(
      (e) => e.eventType === 'NEGOTIATION_STATE_CHANGED' && e.summary['to'] === 'AGREED',
    );
    const lag = Date.parse(event?.occurredAt ?? '') - Date.parse(seller.updated_at);
    expect(lag).toBeGreaterThanOrEqual(0);
    expect(lag).toBeLessThan(1000);

    expect((await createOrderClient({ config: h.personal.config, store }).place(nid)).status).toBe(
      'PLACED',
    );
    const order = h.market.runtime.store.db
      .prepare('SELECT agreed_at FROM market_order WHERE negotiation_id = ?')
      .get(nid) as { agreed_at: string };
    expect(order.agreed_at).toBe(seller.updated_at);

    // Unchanged after later operations: the order, an expiry sweep, a catalog change.
    expireDue(h.market.runtime.store);
    await putProduct(h, 'aa-item', { listPriceCents: 900, floorPriceCents: 800, stockQuantity: 9 });
    expect(sellerRow(nid)).toEqual(seller);
    expect(() =>
      h.market.runtime.store.db
        .prepare(
          "UPDATE negotiation SET updated_at = '2099-01-01T00:00:00.000Z' WHERE negotiation_id = ?",
        )
        .run(nid),
    ).toThrow(/final negotiation cannot change/);
    expect(sellerRow(nid)).toEqual(seller);
  });
});
