// SPDX-License-Identifier: Apache-2.0
// T042 (Feature 003, US3): parallel orders never oversell (Q9, SC-004; OD-1, D-050). Each of 20
// repeated runs: stock S = 10 and 12 distinct genuine agreements whose quantities sum to 22 > S,
// all ordered in parallel. Uses the harness's Registry rate-policy seam (D-041), as the Feature 002
// concurrency tests do.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportEvents } from '../../src/shared/events.js';
import { buyerCaller, putProduct, type Caller } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { agreedNegotiation, orderMessage, sendOrder, stockOf } from '../support/order.js';

const RUNS = 20;
const S = 10;
const QUANTITIES = [1, 2, 3, 1, 2, 3, 1, 2, 3, 1, 2, 1]; // 12 agreements, total 22 > S

let h: Harness;
let token: Caller;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
});
afterAll(async () => {
  await h?.close();
});

describe('SC-004: parallel orders over limited stock', () => {
  it.each(Array.from({ length: RUNS }, (_, i) => i + 1))('run %i of 20', async (run) => {
    const productId = `cc-run-${run}`;
    await putProduct(h, productId, { listPriceCents: 500, floorPriceCents: 400, stockQuantity: S });
    const agreements = [];
    for (const quantity of QUANTITIES)
      agreements.push({
        quantity,
        ids: await agreedNegotiation(h, { productId, quantity, token }),
      });
    expect(QUANTITIES.reduce((a, b) => a + b, 0)).toBeGreaterThan(S);

    const results = await Promise.all(
      agreements.map(async (a) => {
        const r = await sendOrder(h, token, orderMessage('PLACE_ORDER', a.ids));
        const data =
          (
            r.json['result'] as {
              task: { status: { message: { parts: { data: Record<string, unknown> }[] } } };
            }
          ).task.status.message.parts[0]?.data ?? {};
        return { quantity: a.quantity, result: data['result'], reason: data['reason'] };
      }),
    );

    for (const r of results) {
      expect(['PLACED', 'REFUSED']).toContain(r.result);
      if (r.result === 'REFUSED') expect(r.reason).toBe('INSUFFICIENT_STOCK');
    }
    const placed = results.filter((r) => r.result === 'PLACED');
    const placedTotal = placed.reduce((a, r) => a + r.quantity, 0);
    expect(placedTotal).toBeLessThanOrEqual(S);
    const finalStock = await stockOf(h, productId);
    expect(finalStock).toBeGreaterThanOrEqual(0);
    expect(finalStock).toBe(S - placedTotal);
    // Every refused request would have fit only if stock were larger: none was refused wrongly.
    for (const r of results.filter((x) => x.result === 'REFUSED'))
      expect(r.quantity).toBeGreaterThan(finalStock);

    const decrements = agreements.flatMap((a) =>
      exportEvents(h.market.runtime.store, { negotiationId: a.ids.negotiationId }).filter(
        (e) => e.eventType === 'STOCK_DECREMENTED',
      ),
    );
    expect(decrements).toHaveLength(placed.length);
    for (const d of decrements) expect(d.summary['after'] as number).toBeGreaterThanOrEqual(0);
    const orderRows = h.market.runtime.store.db
      .prepare(
        `SELECT COUNT(*) AS c, COALESCE(SUM(quantity), 0) AS q FROM market_order WHERE product_id = ?`,
      )
      .get(productId) as { c: number; q: number };
    expect(orderRows).toEqual({ c: placed.length, q: placedTotal });
  });
});
