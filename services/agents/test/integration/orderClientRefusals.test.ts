// SPDX-License-Identifier: Apache-2.0
// T040 (Feature 003, US2): the buyer's mapping of seller refusals (FR-009, FR-031, FR-032).
// - A business refusal → REFUSED with buyer_order.last_refusal_reason; the CLI prints the reason
//   (exit 0, a confirmed result) and the agreement stays orderable: a later `place` is sent again.
// - -32001 → REFUSED / NEGOTIATION_NOT_FOUND.
// - Other definitive errors (for example a correlation mismatch) are failures, not refusals: exit 1.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOrderCommand } from '../../src/cli/orderCommand.js';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { putProduct } from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { agreedNegotiation, stockOf } from '../support/order.js';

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

async function agree(productId: string, quantity: number, stock: number) {
  await putProduct(h, productId, {
    listPriceCents: 500,
    floorPriceCents: 400,
    stockQuantity: stock,
  });
  setLimit(store, { productId, currency: 'USD', targetCents: 500, maxCents: 500 });
  const r = await createPersonalNegotiator({ config: h.personal.config, store }).negotiate({
    productId,
    quantity,
  });
  if (!r.ok || r.outcome !== 'AGREED') throw new Error('not agreed');
  return r.negotiationId;
}

/** A buyer-side AGREED row the Market Agent does not know (test data), so the seller answers -32001. */
function unknownToSeller(id: string = randomUUIDv7()): string {
  const offerId = randomUUIDv7();
  const now = new Date().toISOString();
  store.transaction((db) => {
    db.prepare(
      `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label, task_id,
         context_id, product_id, quantity, state, task_state, buyer_rounds_used, created_at, updated_at)
       VALUES (?, ?, ?, 'SIMULATED', ?, ?, 'cr-ghost', 1, 'OFFERED', 'TASK_STATE_INPUT_REQUIRED', 0, ?, ?)`,
    ).run(
      id,
      h.market.agentId,
      `${h.market.origin}/a2a/jsonrpc`,
      randomUUIDv7(),
      randomUUIDv7(),
      now,
      now,
    );
    db.prepare(
      `INSERT INTO offer (negotiation_id, offer_id, kind, round, product_id, product_name, unit, quantity,
         unit_price_cents, total_cents, issued_at, expires_at)
       VALUES (?, ?, 'OFFER', 0, 'cr-ghost', 'Ghost', 'each', 1, 100, 100, ?, ?)`,
    ).run(id, offerId, now, now);
    db.prepare(
      `UPDATE negotiation SET state = 'AGREED', outcome = 'AGREED', task_state = 'TASK_STATE_COMPLETED',
         current_offer_id = ?, agreed_unit_price_cents = 100, agreed_total_cents = 100,
         outcome_observed_by = 'BOTH', updated_at = ? WHERE negotiation_id = ?`,
    ).run(offerId, now, id);
  });
  return id;
}

const run = async (nid: string) => {
  const out: string[] = [];
  const code = await runOrderCommand(['--config', h.personal.configPath, 'place', nid], {
    stdout: (t) => out.push(t),
    stderr: (t) => out.push(t),
    shellEnv: {},
  });
  return { code, text: out.join('\n') };
};

describe('T040: refusal mapping', () => {
  it('-32001 → REFUSED / NEGOTIATION_NOT_FOUND, recorded and printed (exit 0)', async () => {
    const nid = unknownToSeller();
    const { code, text } = await run(nid);
    expect(code).toBe(0);
    expect(text).toContain('REFUSED NEGOTIATION_NOT_FOUND');
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'REFUSED',
      last_refusal_reason: 'NEGOTIATION_NOT_FOUND',
      order_id: null,
    });
  });

  it('a business refusal is printed with its reason, and the agreement stays orderable', async () => {
    const nid = await agree('cr-stock', 3, 5);
    await putProduct(h, 'cr-stock', {
      listPriceCents: 500,
      floorPriceCents: 400,
      stockQuantity: 1,
    });
    const first = await run(nid);
    expect(first.code).toBe(0);
    expect(first.text).toContain('REFUSED INSUFFICIENT_STOCK');
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'REFUSED',
      last_refusal_reason: 'INSUFFICIENT_STOCK',
    });
    expect(await stockOf(h, 'cr-stock')).toBe(1);
    // Restocked by the owner: a new attempt is sent (a new messageId) and succeeds.
    await putProduct(h, 'cr-stock', {
      listPriceCents: 500,
      floorPriceCents: 400,
      stockQuantity: 4,
    });
    const second = await run(nid);
    expect(second.code).toBe(0);
    expect(second.text).toContain('status PLACED');
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'CONFIRMED',
      last_refusal_reason: null,
    });
    expect(await stockOf(h, 'cr-stock')).toBe(1);
  });

  it('a correlation mismatch is a failure, not a refusal: exit 1; the agreement is not consumed', async () => {
    // A genuine seller agreement for the harness buyer, mirrored on the buyer side with a wrong
    // context (test data), so the seller answers -32602 ORDER_CORRELATION_MISMATCH.
    await putProduct(h, 'cr-corr', { listPriceCents: 500, floorPriceCents: 400, stockQuantity: 5 });
    const real = await agreedNegotiation(h, { productId: 'cr-corr', quantity: 1 });
    const nid = unknownToSeller(real.negotiationId);
    const { code, text } = await run(nid);
    expect(code).toBe(1);
    expect(text).toContain('order failed: ORDER_CORRELATION_MISMATCH');
    expect(text).not.toContain('REFUSED');
    // 2026-12-18: a received definitive technical error is FAILED, never a stored refusal.
    expect(getBuyerOrder(store.db, nid)).toMatchObject({
      request_state: 'FAILED',
      order_id: null,
    });
    expect(
      h.market.runtime.store.db
        .prepare('SELECT COUNT(*) AS c FROM market_order WHERE negotiation_id = ?')
        .get(nid),
    ).toEqual({ c: 0 });
    expect(await stockOf(h, 'cr-corr')).toBe(5);
  });
});
