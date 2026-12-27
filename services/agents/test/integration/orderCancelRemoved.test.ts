// SPDX-License-Identifier: Apache-2.0
// T063 (Feature 003, US7): cancellation after the product was removed (Q12, Q-R1, FR-020e, FR-030a;
// OD-8, OD-9; D-050). The quantity goes back exactly once to the product's existing stock record;
// the product stays removed (not re-enabled, not orderable, not quotable) until the owner re-adds
// it, and a re-add without --stock keeps the restored units.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCatalogCommand } from '../../src/cli/catalogCommand.js';
import { exportEvents } from '../../src/shared/events.js';
import { randomUUIDv7 } from 'node:crypto';
import {
  buyerCaller,
  payloads,
  putProduct,
  removeProduct,
  rpc,
  sendMessage,
  taskOf,
  type Caller,
} from '../support/a2a.js';
import { startHarness, type Harness } from '../support/harness.js';
import { agreedNegotiation, orderMessage, sendOrder, type AgreedIds } from '../support/order.js';

let h: Harness;
let token: Caller;

beforeAll(async () => {
  h = await startHarness();
  token = await buyerCaller(h);
});
afterAll(async () => h?.close());

const product = (productId: string) =>
  h.market.runtime.store.db
    .prepare(
      'SELECT stock_quantity, removed_at, name, list_price_cents FROM catalog_product WHERE product_id = ?',
    )
    .get(productId) as {
    stock_quantity: number;
    removed_at: string | null;
    name: string;
    list_price_cents: number;
  };
const restoredEvents = (nid: string) =>
  exportEvents(h.market.runtime.store, { negotiationId: nid }).filter(
    (e) => e.eventType === 'STOCK_RESTORED',
  );
const cancel = (o: AgreedIds, orderId: string) =>
  sendOrder(h, token, orderMessage('CANCEL_ORDER', o, { orderId })).then(taskOf);

describe('Q-R1: cancel an order whose product was removed after placement', () => {
  let o: AgreedIds;
  let orderId: string;
  let spare: AgreedIds;
  let removedAt: string | null;

  beforeAll(async () => {
    await putProduct(h, 'qr-item', {
      listPriceCents: 800,
      floorPriceCents: 700,
      stockQuantity: 10,
    });
    o = await agreedNegotiation(h, { productId: 'qr-item', quantity: 3, token });
    spare = await agreedNegotiation(h, { productId: 'qr-item', quantity: 1, token });
    const placed = taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', o)));
    orderId = (placed.payload['order'] as { orderId: string }).orderId;
    expect(product('qr-item').stock_quantity).toBe(7);
    await removeProduct(h, 'qr-item');
    removedAt = product('qr-item').removed_at;
    expect(removedAt).not.toBeNull();
  });

  it('restores the quantity once to the existing record; removed_at is unchanged', async () => {
    const r = await cancel(o, orderId);
    expect(r).toMatchObject({
      state: 'TASK_STATE_COMPLETED',
      payload: { result: 'CANCELED', order: { orderId, status: 'CANCELED' } },
    });
    expect(product('qr-item')).toMatchObject({ stock_quantity: 10, removed_at: removedAt });
    const restored = restoredEvents(o.negotiationId);
    expect(restored).toHaveLength(1);
    expect(restored[0]?.summary).toMatchObject({
      productId: 'qr-item',
      quantity: 3,
      before: 7,
      after: 10,
      productRemoved: true,
    });
  });

  it('the product stays not orderable (PRODUCT_REMOVED) and not quotable (PRODUCT_NOT_AVAILABLE)', async () => {
    const r = taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', spare)));
    expect(r).toMatchObject({
      state: 'TASK_STATE_REJECTED',
      payload: { result: 'REFUSED', reason: 'PRODUCT_REMOVED' },
    });
    const quote = taskOf(
      await rpc(h, token, sendMessage(payloads.quote(randomUUIDv7(), 'qr-item', 1))),
    );
    expect(quote).toMatchObject({
      state: 'TASK_STATE_REJECTED',
      payload: { outcome: 'REJECTED', reason: 'PRODUCT_NOT_AVAILABLE' },
    });
    expect(product('qr-item')).toMatchObject({ stock_quantity: 10, removed_at: removedAt });
  });

  it('a repeated cancellation never restores again', async () => {
    const again = await cancel(o, orderId);
    expect(again.payload['result']).toBe('ALREADY_CANCELED');
    expect(product('qr-item').stock_quantity).toBe(10);
    expect(restoredEvents(o.negotiationId)).toHaveLength(1);
  });

  it('the owner re-adds it without --stock: the restored stock is available again', async () => {
    const credential = await h.ownerCredential(h.market.ownerSubject);
    const file = h.writeConfig('qr-catalog.env', {
      AEN_ENVIRONMENT_PROFILE: 'test',
      AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
      AEN_MARKET_AGENT_URL: `http://localhost:${h.market.port}`,
      AEN_OWNER_CREDENTIAL: credential,
    });
    const out: string[] = [];
    const code = await runCatalogCommand(
      [
        '--config',
        file,
        'put',
        'qr-item',
        '--name',
        'Re-added item',
        '--unit',
        'each',
        '--list-price',
        '8.00',
        '--floor-price',
        '7.00',
      ],
      { stdout: (t) => out.push(t), stderr: (t) => out.push(t), shellEnv: {} },
    );
    expect(code, out.join('\n')).toBe(0);
    expect(out.join('\n')).toMatch(/stock 10\tactive/);
    expect(product('qr-item')).toMatchObject({ stock_quantity: 10, removed_at: null });
    // The restored units are orderable again (a fresh agreement on the re-added product).
    const fresh = await agreedNegotiation(h, { productId: 'qr-item', quantity: 10, token });
    expect(
      taskOf(await sendOrder(h, token, orderMessage('PLACE_ORDER', fresh))).payload['result'],
    ).toBe('PLACED');
    expect(product('qr-item').stock_quantity).toBe(0);
  });
});
