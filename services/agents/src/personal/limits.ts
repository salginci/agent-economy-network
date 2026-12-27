// SPDX-License-Identifier: Apache-2.0
// Buyer limits (Feature 002 T043; FR-016; data-model.md §2.1). Set only by the buyer's owner through
// the local `limits` command; each change appends a BUYER_LIMIT_SET event in the same transaction.
import { appendEvent } from '../shared/events.js';
import type { AgentStore } from '../shared/store/sqlite.js';

export interface BuyerLimit {
  readonly productId: string;
  readonly currency: 'USD';
  readonly targetCents: number;
  readonly maxCents: number;
}

export class LimitError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'LimitError';
  }
}

export const PRODUCT_ID = /^[A-Za-z0-9._-]{1,64}$/;

export function setLimit(store: AgentStore, limit: BuyerLimit): BuyerLimit {
  if (!PRODUCT_ID.test(limit.productId)) throw new LimitError('invalid product ID');
  if (!Number.isSafeInteger(limit.targetCents) || limit.targetCents <= 0)
    throw new LimitError('target must be > 0');
  if (!Number.isSafeInteger(limit.maxCents) || limit.maxCents < limit.targetCents) {
    throw new LimitError('max must be at or above target');
  }
  return store.transaction((db) => {
    db.prepare(
      `INSERT INTO buyer_limit (product_id, currency, target_price_cents, max_price_cents, updated_at) VALUES (?, 'USD', ?, ?, ?)
       ON CONFLICT (product_id) DO UPDATE SET target_price_cents = excluded.target_price_cents,
         max_price_cents = excluded.max_price_cents, updated_at = excluded.updated_at`,
    ).run(limit.productId, limit.targetCents, limit.maxCents, store.nowIso());
    appendEvent(store, {
      type: 'BUYER_LIMIT_SET',
      summary: {
        productId: limit.productId,
        currency: 'USD',
        targetCents: limit.targetCents,
        maxCents: limit.maxCents,
      },
    });
    return { ...limit, currency: 'USD' };
  });
}

interface Row {
  product_id: string;
  target_price_cents: number;
  max_price_cents: number;
}

const toLimit = (r: Row): BuyerLimit => ({
  productId: r.product_id,
  currency: 'USD',
  targetCents: r.target_price_cents,
  maxCents: r.max_price_cents,
});

export function getLimit(store: AgentStore, productId: string): BuyerLimit | undefined {
  const row = store.db
    .prepare('SELECT * FROM buyer_limit WHERE product_id = ?')
    .get(productId) as unknown as Row | undefined;
  return row === undefined ? undefined : toLimit(row);
}

export function listLimits(store: AgentStore): BuyerLimit[] {
  return (
    store.db.prepare('SELECT * FROM buyer_limit ORDER BY product_id').all() as unknown as Row[]
  ).map(toLimit);
}
