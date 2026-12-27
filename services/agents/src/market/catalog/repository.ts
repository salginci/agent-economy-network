// SPDX-License-Identifier: Apache-2.0
// Catalog persistence (Feature 002 T041; data-model.md §1.1; FR-015, FR-015a, I-2, I-3). Rows change
// only through the owner interface; every change appends an event in the same transaction. Removal
// is a soft delete. Negotiation reads prices through `findForNegotiation` and never reads stock.
import { appendEvent } from '../../shared/events.js';
import type { AgentStore } from '../../shared/store/sqlite.js';

export interface Product {
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly currency: 'USD';
  readonly listPriceCents: number;
  readonly floorPriceCents: number;
  readonly stockQuantity: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly removedAt: string | null;
}

export interface ProductInput {
  readonly name: string;
  readonly unit: string;
  readonly currency: 'USD';
  readonly listPriceCents: number;
  readonly floorPriceCents: number;
  /**
   * Required for a new product. For an existing product (Feature 003 OD-9): omitted keeps the
   * current stock; given, it requires `expectedStockQuantity`.
   */
  readonly stockQuantity?: number;
  /** OD-9: the stock the owner last saw; compared with the persisted stock in the same transaction. */
  readonly expectedStockQuantity?: number;
}

export type CatalogErrorCode =
  'STOCK_REQUIRED' | 'EXPECTED_STOCK_REQUIRED' | 'EXPECTED_STOCK_NOT_ALLOWED' | 'STOCK_CHANGED';

/** OD-9 refusals. Thrown before any write, so the transaction rolls back with nothing applied. */
export class CatalogError extends Error {
  public constructor(
    public readonly code: CatalogErrorCode,
    public readonly currentStockQuantity?: number,
  ) {
    super(code);
    this.name = 'CatalogError';
  }
}

interface Row {
  product_id: string;
  name: string;
  unit: string;
  currency: 'USD';
  list_price_cents: number;
  floor_price_cents: number;
  stock_quantity: number;
  created_at: string;
  updated_at: string;
  removed_at: string | null;
}

const toProduct = (r: Row): Product => ({
  productId: r.product_id,
  name: r.name,
  unit: r.unit,
  currency: r.currency,
  listPriceCents: r.list_price_cents,
  floorPriceCents: r.floor_price_cents,
  stockQuantity: r.stock_quantity,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  removedAt: r.removed_at,
});

export function listProducts(store: AgentStore, includeRemoved: boolean): Product[] {
  const rows = store.db
    .prepare(
      includeRemoved
        ? 'SELECT * FROM catalog_product ORDER BY product_id'
        : 'SELECT * FROM catalog_product WHERE removed_at IS NULL ORDER BY product_id',
    )
    .all() as unknown as Row[];
  return rows.map(toProduct);
}

export function getProduct(store: AgentStore, productId: string): Product | undefined {
  const row = store.db
    .prepare('SELECT * FROM catalog_product WHERE product_id = ?')
    .get(productId) as unknown as Row | undefined;
  return row === undefined ? undefined : toProduct(row);
}

/** Name, unit and current prices of a product that is not removed (I-2). Stock is never selected. */
export function findForNegotiation(
  store: AgentStore,
  productId: string,
): { name: string; unit: string; listPriceCents: number; floorPriceCents: number } | undefined {
  const row = store.db
    .prepare(
      'SELECT name, unit, list_price_cents, floor_price_cents FROM catalog_product WHERE product_id = ? AND removed_at IS NULL',
    )
    .get(productId) as
    { name: string; unit: string; list_price_cents: number; floor_price_cents: number } | undefined;
  return row === undefined
    ? undefined
    : {
        name: row.name,
        unit: row.unit,
        listPriceCents: row.list_price_cents,
        floorPriceCents: row.floor_price_cents,
      };
}

/**
 * Creates, updates or re-adds a product in one BEGIN IMMEDIATE transaction, serialized with order
 * placement and cancellation (D-050). Feature 003 OD-9 for an existing product (active or removed):
 * without a stock value the current stock is kept (a re-add keeps stock restored by a cancellation,
 * Q-R1); with one, the expected stock is required and must equal the persisted stock, otherwise
 * STOCK_CHANGED is thrown before any write and nothing is applied. New products are unchanged.
 */
export function upsertProduct(store: AgentStore, productId: string, input: ProductInput): Product {
  return store.transaction((db) => {
    const now = store.nowIso();
    const existing = getProduct(store, productId);
    if (existing === undefined) {
      if (input.stockQuantity === undefined) throw new CatalogError('STOCK_REQUIRED');
      if (input.expectedStockQuantity !== undefined)
        throw new CatalogError('EXPECTED_STOCK_NOT_ALLOWED');
    } else if (input.stockQuantity !== undefined) {
      if (input.expectedStockQuantity === undefined)
        throw new CatalogError('EXPECTED_STOCK_REQUIRED');
      if (input.expectedStockQuantity !== existing.stockQuantity)
        throw new CatalogError('STOCK_CHANGED', existing.stockQuantity);
    } else if (input.expectedStockQuantity !== undefined) {
      throw new CatalogError('EXPECTED_STOCK_REQUIRED'); // an expected value without a new stock
    }
    const stockQuantity = input.stockQuantity ?? existing?.stockQuantity ?? 0;
    if (existing === undefined) {
      db.prepare(
        `INSERT INTO catalog_product (product_id, name, unit, currency, list_price_cents, floor_price_cents, stock_quantity,
           created_at, updated_at, removed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      ).run(
        productId,
        input.name,
        input.unit,
        input.currency,
        input.listPriceCents,
        input.floorPriceCents,
        stockQuantity,
        now,
        now,
      );
    } else {
      db.prepare(
        `UPDATE catalog_product SET name = ?, unit = ?, currency = ?, list_price_cents = ?, floor_price_cents = ?,
           stock_quantity = ?, updated_at = ?, removed_at = NULL WHERE product_id = ?`,
      ).run(
        input.name,
        input.unit,
        input.currency,
        input.listPriceCents,
        input.floorPriceCents,
        stockQuantity,
        now,
        productId,
      );
    }
    appendEvent(store, {
      type: 'CATALOG_PRODUCT_UPSERTED',
      summary: {
        productId,
        listPriceCents: input.listPriceCents,
        floorPriceCents: input.floorPriceCents,
        stockQuantity,
        stockChanged: existing === undefined || existing.stockQuantity !== stockQuantity,
        change:
          existing === undefined ? 'CREATED' : existing.removedAt !== null ? 'READDED' : 'UPDATED',
      },
    });
    return getProduct(store, productId) as Product;
  });
}

/** Soft delete; idempotent. Returns undefined when the product does not exist. */
export function removeProduct(store: AgentStore, productId: string): Product | undefined {
  return store.transaction((db) => {
    const existing = getProduct(store, productId);
    if (existing === undefined) return undefined;
    if (existing.removedAt === null) {
      const now = store.nowIso();
      db.prepare(
        'UPDATE catalog_product SET removed_at = ?, updated_at = ? WHERE product_id = ?',
      ).run(now, now, productId);
      appendEvent(store, { type: 'CATALOG_PRODUCT_REMOVED', summary: { productId } });
    }
    return getProduct(store, productId);
  });
}
