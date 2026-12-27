// SPDX-License-Identifier: Apache-2.0
// T031 (Feature 003, US1): the seller reports terms that differ from the buyer's agreement (Q16,
// US1-AC5, FR-016, OD-6). A seller test double answers with a different unit price. The buyer records
// DISPUTED with ORDER_TERMS_MISMATCH and mismatch_json; both the agreement and the reported values
// are kept; the CLI never shows the order as matching.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOrderCommand } from '../../src/cli/orderCommand.js';
import { getBuyerOrder } from '../../src/personal/order/repository.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { startHarness, type Harness } from '../support/harness.js';
import { placedResponder, startSellerDouble, type SellerDouble } from '../support/sellerDouble.js';

let h: Harness;
let store: AgentStore;
let double: SellerDouble;

beforeAll(async () => {
  h = await startHarness();
  store = openPersonalStore(h.personal.config);
  double = await startSellerDouble(h);
});
afterAll(async () => {
  store?.close();
  await double?.close();
  await h?.close();
});

describe('US1-AC5: terms mismatch', () => {
  it('records DISPUTED / ORDER_TERMS_MISMATCH, keeps both records, and the CLI flags the discrepancy', async () => {
    const nid = double.agreement(store, { quantity: 2, unitPriceCents: 450 });
    double.respond = placedResponder({ quantity: 2, unitPriceCents: 999 });
    const out: string[] = [];
    const code = await runOrderCommand(['--config', h.personal.configPath, 'place', nid], {
      stdout: (t) => out.push(t),
      stderr: (t) => out.push(t),
      shellEnv: {},
    });
    expect(code).toBe(1);

    const copy = getBuyerOrder(store.db, nid);
    expect(copy?.request_state).toBe('DISPUTED');
    expect(copy?.reported_unit_price_cents).toBe(999);
    expect(copy?.reported_total_cents).toBe(1998);
    expect(JSON.parse(copy?.mismatch_json ?? '[]')).toEqual([
      { field: 'unitPriceCents', agreed: 450, reported: 999 },
      { field: 'totalCents', agreed: 900, reported: 1998 },
    ]);
    const agreement = store.db
      .prepare(
        'SELECT agreed_unit_price_cents, agreed_total_cents FROM negotiation WHERE negotiation_id = ?',
      )
      .get(nid);
    expect(agreement).toEqual({ agreed_unit_price_cents: 450, agreed_total_cents: 900 });

    const disputed = exportEvents(store, { negotiationId: nid }).filter(
      (e) => e.eventType === 'ORDER_DISPUTED',
    );
    expect(disputed).toHaveLength(1);
    expect(disputed[0]?.summary).toMatchObject({ reason: 'ORDER_TERMS_MISMATCH' });
    expect(
      exportEvents(store, { negotiationId: nid }).some((e) => e.eventType === 'ORDER_CONFIRMED'),
    ).toBe(false);

    const text = out.join('\n');
    expect(text).toContain('DISPUTED');
    expect(text).toContain('ORDER_TERMS_MISMATCH');
    expect(text).toMatch(/unitPriceCents.*450.*999/);
    expect(text).not.toMatch(/\bPLACED\b.*matches/i);
    expect(text).not.toMatch(/^.*\bCONFIRMED\b/m);
  });

  it('a later place for the disputed agreement is refused locally and the copy stays DISPUTED', async () => {
    const nid = double.agreement(store, { quantity: 1, unitPriceCents: 450 });
    double.respond = placedResponder({ quantity: 1, unitPriceCents: 451 });
    const io = { stdout: () => undefined, stderr: () => undefined, shellEnv: {} };
    await runOrderCommand(['--config', h.personal.configPath, 'place', nid], io);
    const posts = double.inbound.filter((r) => r.method === 'POST').length;
    expect(await runOrderCommand(['--config', h.personal.configPath, 'place', nid], io)).toBe(1);
    expect(double.inbound.filter((r) => r.method === 'POST').length).toBe(posts);
    expect(getBuyerOrder(store.db, nid)?.request_state).toBe('DISPUTED');
  });
});
