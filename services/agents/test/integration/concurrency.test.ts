// SPDX-License-Identifier: Apache-2.0
// T056 (US3): concurrency and consistency (FR-020, FR-021, SC-002, SC-003). Uses the harness's
// Registry rate-policy test seam (D-041), so the 10 consecutive runs are not throttled.
import { randomUUIDv7 } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setLimit } from '../../src/personal/limits.js';
import { createPersonalNegotiator } from '../../src/personal/negotiation/negotiator.js';
import { openPersonalStore } from '../../src/personal/runtime.js';
import { exportEvents } from '../../src/shared/events.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import { buyerCaller, payloads, putProduct, rpc, sendMessage, taskOf } from '../support/a2a.js';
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

const negotiator = () => createPersonalNegotiator({ config: h.personal.config, store });

describe('FR-021: parallel duplicates', () => {
  it('applies one state transition for parallel duplicates of one messageId', async () => {
    await putProduct(h, 'c-dup', { listPriceCents: 1000, floorPriceCents: 800 });
    const token = await buyerCaller(h);
    const nid = randomUUIDv7();
    const q = taskOf(await rpc(h, token, sendMessage(payloads.quote(nid, 'c-dup', 1))));
    const body = sendMessage(payloads.counter(nid, q.payload['offerId'] as string, 1, 600, 1), {
      taskId: q.id,
      contextId: q.contextId,
    });
    const results = await Promise.all(Array.from({ length: 8 }, () => rpc(h, token, body)));
    expect(new Set(results.map((r) => r.text)).size).toBe(1);
    const db = h.market.runtime.store.db;
    expect(db.prepare('SELECT COUNT(*) AS c FROM offer WHERE negotiation_id = ?').get(nid)).toEqual(
      { c: 3 },
    ); // quote, counter, answer
    expect(
      db.prepare('SELECT buyer_rounds_used FROM negotiation WHERE negotiation_id = ?').get(nid),
    ).toEqual({ buyer_rounds_used: 1 });
    const replays = exportEvents(h.market.runtime.store, { negotiationId: nid }).filter(
      (e) => e.eventType === 'DUPLICATE_MESSAGE_REPLAYED',
    );
    expect(replays).toHaveLength(7);
  });
});

describe('independent concurrent negotiations', () => {
  it('runs concurrent negotiations between the same two agents independently', async () => {
    const cases = [
      { id: 'c-a', list: 400, floor: 300, target: 450, max: 500, expected: 'AGREED' },
      { id: 'c-b', list: 1000, floor: 800, target: 500, max: 700, expected: 'NO_AGREEMENT' },
      { id: 'c-c', list: 1000, floor: 500, target: 250, max: 510, expected: 'AGREED' },
    ];
    for (const c of cases) {
      await putProduct(h, c.id, { listPriceCents: c.list, floorPriceCents: c.floor });
      setLimit(store, { productId: c.id, currency: 'USD', targetCents: c.target, maxCents: c.max });
    }
    const results = await Promise.all(
      cases.map((c) => negotiator().negotiate({ productId: c.id, quantity: 1 })),
    );
    expect(results.map((r) => r.ok && r.outcome)).toEqual(cases.map((c) => c.expected));
  });
});

/** The order-independent shape of one negotiation: messages and decisions without IDs or times. */
function sequence(s: AgentStore, nid: string): unknown[] {
  return exportEvents(s, { negotiationId: nid })
    .filter((e) =>
      ['MESSAGE_SENT', 'MESSAGE_RECEIVED', 'DECISION', 'NEGOTIATION_FINISHED'].includes(
        e.eventType,
      ),
    )
    .map((e) => {
      const {
        offerId: _o,
        counterOfferId: _c,
        inResponseTo: _i,
        acceptsOfferId: _a,
        expiresAt: _x,
        agreedTerms,
        ...rest
      } = e.summary as Record<string, unknown>;
      void _o;
      void _c;
      void _i;
      void _a;
      void _x;
      const terms = agreedTerms as Record<string, unknown> | undefined;
      return { type: e.eventType, ...rest, ...(terms ? { agreed: terms['unitPrice'] } : {}) };
    });
}

describe('SC-002 and SC-003', () => {
  it('produces identical message sequences and outcomes over 10 consecutive runs', async () => {
    await putProduct(h, 'c-repeat', { listPriceCents: 1000, floorPriceCents: 500 });
    setLimit(store, { productId: 'c-repeat', currency: 'USD', targetCents: 250, maxCents: 510 });
    const runs: { outcome: string; buyer: unknown[]; seller: unknown[] }[] = [];
    for (let i = 0; i < 10; i++) {
      const r = await negotiator().negotiate({ productId: 'c-repeat', quantity: 2 });
      if (!r.ok) throw new Error('unreachable');
      runs.push({
        outcome: r.outcome,
        buyer: sequence(store, r.negotiationId),
        seller: sequence(h.market.runtime.store, r.negotiationId),
      });
    }
    expect(runs[0]?.outcome).toBe('AGREED');
    for (const run of runs) expect(run).toEqual(runs[0]);
  });

  it('records an identical outcome and terms in both stores for every finished negotiation', () => {
    const cols =
      'negotiation_id, outcome, outcome_reason, agreed_unit_price_cents, agreed_total_cents, current_offer_id';
    const seller = new Map(
      (
        h.market.runtime.store.db
          .prepare(`SELECT ${cols} FROM negotiation WHERE outcome IS NOT NULL`)
          .all() as { negotiation_id: string }[]
      ).map((r) => [r.negotiation_id, r]),
    );
    const buyer = store.db
      .prepare(
        `SELECT ${cols}, outcome_observed_by FROM negotiation WHERE outcome_observed_by = 'BOTH'`,
      )
      .all() as {
      negotiation_id: string;
      outcome_observed_by?: string;
    }[];
    expect(buyer.length).toBeGreaterThanOrEqual(13);
    for (const b of buyer) {
      const { outcome_observed_by: _ob, ...terms } = b;
      void _ob;
      expect(seller.get(b.negotiation_id)).toEqual(terms);
    }
  });
});
