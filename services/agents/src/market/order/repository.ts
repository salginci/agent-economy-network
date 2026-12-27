// SPDX-License-Identifier: Apache-2.0
// Market Agent order persistence (Feature 003 T020; data-model.md §1.1–§1.3; D-049, D-050; R-5,
// R-11). Every function runs inside the caller's BEGIN IMMEDIATE transaction (it never opens one),
// so the order record, the stock change, events and the duplicate-message response commit together.
// No network call is ever made from here.
import type { DatabaseSync } from 'node:sqlite';
import { getOffer, type OfferRow } from '../../shared/negotiation/records.js';
import type { OrderRequestType, OrderStatus } from '../../shared/order/contract.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import type { SellerNegotiation } from '../negotiation/repository.js';

/** A market_order row (data-model.md §1.1). */
export interface OrderRow {
  readonly order_id: string;
  readonly negotiation_id: string;
  readonly buyer_agent_id: string;
  readonly seller_agent_id: string;
  readonly product_id: string;
  readonly product_name: string;
  readonly unit: string;
  readonly quantity: number;
  readonly currency: 'USD';
  readonly unit_price_cents: number;
  readonly total_cents: number;
  readonly agreed_at: string;
  readonly status: OrderStatus;
  readonly placed_at: string;
  readonly canceled_at: string | null;
  readonly creation_task_id: string;
  readonly cancel_task_id: string | null;
}

/** An order_task row (data-model.md §1.2). */
export interface OrderTaskRow {
  readonly task_id: string;
  readonly context_id: string;
  readonly buyer_agent_id: string;
  readonly negotiation_id: string;
  readonly order_id: string | null;
  readonly request_type: OrderRequestType;
  readonly task_state: 'TASK_STATE_COMPLETED' | 'TASK_STATE_REJECTED';
  readonly task_json: string;
  readonly created_at: string;
}

const stockRow = (db: DatabaseSync, productId: string) =>
  db
    .prepare('SELECT stock_quantity, removed_at FROM catalog_product WHERE product_id = ?')
    .get(productId) as { stock_quantity: number; removed_at: string | null } | undefined;

/**
 * OD-1, D-050: one conditional statement decides availability and decrements; it changes exactly
 * one row only if the product is active and has enough stock. `before`/`after` are read in the same
 * transaction for the STOCK_DECREMENTED event.
 */
export function decrementStock(
  store: AgentStore,
  productId: string,
  quantity: number,
): { changed: boolean; before: number; after: number } {
  const before = stockRow(store.db, productId)?.stock_quantity ?? 0;
  const { changes } = store.db
    .prepare(
      `UPDATE catalog_product SET stock_quantity = stock_quantity - ?, updated_at = ?
       WHERE product_id = ? AND removed_at IS NULL AND stock_quantity >= ?`,
    )
    .run(quantity, store.nowIso(), productId, quantity);
  const changed = Number(changes) === 1;
  return { changed, before, after: changed ? before - quantity : before };
}

/**
 * OD-2, Q-R1: restores the quantity to the product's existing stock record whatever its removal
 * state, and never changes removed_at (a removed product stays removed until the owner re-adds it).
 * Called only after markCanceled changed exactly one row, in the same transaction.
 */
export function restoreStock(
  store: AgentStore,
  productId: string,
  quantity: number,
): { before: number; after: number; productRemoved: boolean } {
  const row = stockRow(store.db, productId);
  if (row === undefined) throw new Error('the ordered product record is missing'); // no-delete trigger
  store.db
    .prepare(
      'UPDATE catalog_product SET stock_quantity = stock_quantity + ?, updated_at = ? WHERE product_id = ?',
    )
    .run(quantity, store.nowIso(), productId);
  return {
    before: row.stock_quantity,
    after: row.stock_quantity + quantity,
    productRemoved: row.removed_at !== null,
  };
}

export function insertOrder(db: DatabaseSync, o: OrderRow): void {
  db.prepare(
    `INSERT INTO market_order (order_id, negotiation_id, buyer_agent_id, seller_agent_id, product_id, product_name,
       unit, quantity, currency, unit_price_cents, total_cents, agreed_at, status, placed_at, canceled_at,
       creation_task_id, cancel_task_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    o.order_id,
    o.negotiation_id,
    o.buyer_agent_id,
    o.seller_agent_id,
    o.product_id,
    o.product_name,
    o.unit,
    o.quantity,
    o.currency,
    o.unit_price_cents,
    o.total_cents,
    o.agreed_at,
    o.status,
    o.placed_at,
    o.canceled_at,
    o.creation_task_id,
    o.cancel_task_id,
  );
}

export function getOrderForNegotiation(
  db: DatabaseSync,
  negotiationId: string,
): OrderRow | undefined {
  return db
    .prepare('SELECT * FROM market_order WHERE negotiation_id = ?')
    .get(negotiationId) as unknown as OrderRow | undefined;
}

/** Caller-scoped: another buyer's order is indistinguishable from a missing one. */
export function getOrderForCaller(
  db: DatabaseSync,
  orderId: string,
  buyerAgentId: string,
): OrderRow | undefined {
  return db
    .prepare('SELECT * FROM market_order WHERE order_id = ? AND buyer_agent_id = ?')
    .get(orderId, buyerAgentId) as unknown as OrderRow | undefined;
}

/** OD-2: the guarded PLACED → CANCELED change; returns the number of rows changed (0 or 1). */
export function markCanceled(
  db: DatabaseSync,
  orderId: string,
  buyerAgentId: string,
  canceledAt: string,
  cancelTaskId: string,
): number {
  const { changes } = db
    .prepare(
      `UPDATE market_order SET status = 'CANCELED', canceled_at = ?, cancel_task_id = ?
       WHERE order_id = ? AND buyer_agent_id = ? AND status = 'PLACED'`,
    )
    .run(canceledAt, cancelTaskId, orderId, buyerAgentId);
  return Number(changes);
}

export function insertOrderTask(db: DatabaseSync, t: OrderTaskRow): void {
  db.prepare(
    `INSERT INTO order_task (task_id, context_id, buyer_agent_id, negotiation_id, order_id, request_type, task_state,
       task_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    t.task_id,
    t.context_id,
    t.buyer_agent_id,
    t.negotiation_id,
    t.order_id,
    t.request_type,
    t.task_state,
    t.task_json,
    t.created_at,
  );
}

/** Caller-scoped (D-048): another caller's order task is indistinguishable from a missing one. */
export function getOrderTaskForCaller(
  db: DatabaseSync,
  taskId: string,
  buyerAgentId: string,
): OrderTaskRow | undefined {
  return db
    .prepare('SELECT * FROM order_task WHERE task_id = ? AND buyer_agent_id = ?')
    .get(taskId, buyerAgentId) as unknown as OrderTaskRow | undefined;
}

/**
 * D-049: the authoritative agreedAt is negotiation.updated_at of an AGREED row. Feature 002 sets it
 * in the agreeing transaction and its trigger negotiation_final_is_final freezes it afterwards.
 */
export function agreedAtOf(n: SellerNegotiation): string | undefined {
  return n.state === 'AGREED' ? n.updated_at : undefined;
}

export interface AgreedOrderTerms {
  readonly productId: string;
  readonly productName: string;
  readonly unit: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly totalCents: number;
}

/**
 * FR-006, R-11: the order's terms come only from the persisted agreement: the negotiation's
 * product, quantity and agreed prices, and the agreed offer's name and unit. The catalog is never
 * read for terms. Only for an AGREED negotiation.
 */
export function agreedOrderTerms(db: DatabaseSync, n: SellerNegotiation): AgreedOrderTerms {
  if (
    n.state !== 'AGREED' ||
    n.current_offer_id === null ||
    n.agreed_unit_price_cents === null ||
    n.agreed_total_cents === null
  ) {
    throw new Error('agreedOrderTerms requires an AGREED negotiation');
  }
  const offer = getOffer(db, n.negotiation_id, n.current_offer_id) as OfferRow | undefined;
  if (offer === undefined) throw new Error('the agreed offer is missing');
  return {
    productId: n.product_id,
    productName: offer.product_name,
    unit: offer.unit,
    quantity: n.quantity,
    unitPriceCents: n.agreed_unit_price_cents,
    totalCents: n.agreed_total_cents,
  };
}

/** T057 (FR-018): every order of this Market Agent, newest placement first, optionally by status. */
export function listOrders(db: DatabaseSync, status?: OrderStatus): OrderRow[] {
  return (status === undefined
    ? db.prepare('SELECT * FROM market_order ORDER BY placed_at DESC, order_id DESC').all()
    : db
        .prepare(
          'SELECT * FROM market_order WHERE status = ? ORDER BY placed_at DESC, order_id DESC',
        )
        .all(status)) as unknown as OrderRow[];
}
