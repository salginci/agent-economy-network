// SPDX-License-Identifier: Apache-2.0
// T049 (US3): catalog changes during an active negotiation (FR-027a, FR-027b, I-2). Issued offers are
// immutable; price changes affect only new seller offers; a removed product still lets an unexpired
// offer be accepted; stock is never read and never changed by negotiation.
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

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
});
afterAll(async () => h?.close());

const offerRows = (nid: string) =>
  h.market.runtime.store.db
    .prepare('SELECT * FROM offer WHERE negotiation_id = ? ORDER BY issued_at, offer_id')
    .all(nid);
const stockOf = (id: string) =>
  (
    h.market.runtime.store.db
      .prepare('SELECT stock_quantity FROM catalog_product WHERE product_id = ?')
      .get(id) as { stock_quantity: number }
  ).stock_quantity;

async function quote(productId: string, qty = 1): Promise<{ nid: string; task: TaskView }> {
  const nid = randomUUIDv7();
  return {
    nid,
    task: taskOf(await rpc(h, token, sendMessage(payloads.quote(nid, productId, qty)))),
  };
}

describe('US-3.8: price changes while an offer is outstanding', () => {
  it('accepts at the original offer terms and leaves offer rows unchanged', async () => {
    await putProduct(h, 'p-price', {
      listPriceCents: 1000,
      floorPriceCents: 800,
      name: 'Original name',
    });
    const f = await quote('p-price');
    const before = offerRows(f.nid);
    await putProduct(h, 'p-price', {
      listPriceCents: 1500,
      floorPriceCents: 1200,
      name: 'Renamed',
    });
    expect(offerRows(f.nid)).toEqual(before);
    const r = taskOf(
      await rpc(
        h,
        token,
        sendMessage(payloads.accept(f.nid, f.task.payload['offerId'] as string), {
          taskId: f.task.id,
        }),
      ),
    );
    expect(r.payload).toMatchObject({
      outcome: 'AGREED',
      agreedTerms: { unitPrice: { amountCents: 1000 }, productName: 'Original name' },
    });
  });

  it('uses the current prices for the next new seller offer', async () => {
    await putProduct(h, 'p-next', { listPriceCents: 1000, floorPriceCents: 800 });
    const f = await quote('p-next');
    await putProduct(h, 'p-next', { listPriceCents: 1000, floorPriceCents: 950, name: 'New name' });
    const r = taskOf(
      await rpc(
        h,
        token,
        sendMessage(payloads.counter(f.nid, f.task.payload['offerId'] as string, 1, 600, 1), {
          taskId: f.task.id,
        }),
      ),
    );
    // ceil((1000 + 600) / 2) = 800, raised to the new floor 950; the new offer copies the current name.
    expect(r.payload).toMatchObject({
      type: 'OFFER',
      unitPrice: { amountCents: 950 },
      productName: 'New name',
    });
    expect(offerRows(f.nid)[0]).toMatchObject({
      unit_price_cents: 1000,
      product_name: 'Test item p-next',
    });
  });

  it('rejects any attempt to rewrite an issued offer (triggers)', async () => {
    await putProduct(h, 'p-immutable', { listPriceCents: 1000, floorPriceCents: 800 });
    const f = await quote('p-immutable');
    expect(() =>
      h.market.runtime.store.db
        .prepare('UPDATE offer SET unit_price_cents = 1 WHERE negotiation_id = ?')
        .run(f.nid),
    ).toThrow(/immutable/);
  });
});

describe('US-3.9: product removed during a negotiation', () => {
  it('still accepts an unexpired issued offer (AGREED)', async () => {
    await putProduct(h, 'p-removed-a', { listPriceCents: 1000, floorPriceCents: 800 });
    const f = await quote('p-removed-a');
    await removeProduct(h, 'p-removed-a');
    const r = taskOf(
      await rpc(
        h,
        token,
        sendMessage(payloads.accept(f.nid, f.task.payload['offerId'] as string), {
          taskId: f.task.id,
        }),
      ),
    );
    expect(r).toMatchObject({ state: 'TASK_STATE_COMPLETED', payload: { outcome: 'AGREED' } });
  });

  it('refuses a counteroffer that needs a new seller response: REJECTED, task REJECTED', async () => {
    await putProduct(h, 'p-removed-b', { listPriceCents: 1000, floorPriceCents: 800 });
    const f = await quote('p-removed-b');
    await removeProduct(h, 'p-removed-b');
    const r = taskOf(
      await rpc(
        h,
        token,
        sendMessage(payloads.counter(f.nid, f.task.payload['offerId'] as string, 1, 600, 1), {
          taskId: f.task.id,
        }),
      ),
    );
    expect(r).toMatchObject({
      state: 'TASK_STATE_REJECTED',
      payload: { outcome: 'REJECTED', reason: 'PRODUCT_REMOVED' },
    });
  });
});

describe('FR-027b: stock', () => {
  it('stock changes never affect negotiation, and agreements never change stock', async () => {
    await putProduct(h, 'p-stock', {
      listPriceCents: 1000,
      floorPriceCents: 800,
      stockQuantity: 3,
    });
    const f = await quote('p-stock', 50); // more than in stock: still quoted
    expect(f.task.state).toBe('TASK_STATE_INPUT_REQUIRED');
    await putProduct(h, 'p-stock', {
      listPriceCents: 1000,
      floorPriceCents: 800,
      stockQuantity: 0,
    });
    const r = taskOf(
      await rpc(
        h,
        token,
        sendMessage(payloads.accept(f.nid, f.task.payload['offerId'] as string), {
          taskId: f.task.id,
        }),
      ),
    );
    expect(r.payload).toMatchObject({ outcome: 'AGREED', agreedTerms: { quantity: 50 } });
    expect(stockOf('p-stock')).toBe(0);
  });
});
