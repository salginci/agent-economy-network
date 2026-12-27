// SPDX-License-Identifier: Apache-2.0
// Personal Agent order copy (Feature 003 T025; data-model.md §2.1; FR-015, FR-016, OD-6).
// The buyer's copy is never authoritative: seller-reported values are written only from validated
// seller responses. A difference from the buyer's own agreement is recorded as a dispute; neither
// the agreement nor the disputed reported values are ever overwritten to "fix" it. Functions run
// inside the caller's transaction and make no network call.
import type { DatabaseSync } from 'node:sqlite';
import type { OrderStatus, OrderView } from '../../shared/order/contract.js';
import type { AgentStore } from '../../shared/store/sqlite.js';

export type RequestState = 'REQUESTED' | 'CONFIRMED' | 'REFUSED' | 'FAILED' | 'DISPUTED';
export type CancelState = 'NONE' | 'REQUESTED' | 'CONFIRMED' | 'REFUSED' | 'FAILED';

/** A buyer_order row (data-model.md §2.1). */
export interface BuyerOrderRow {
  readonly negotiation_id: string;
  readonly request_state: RequestState;
  readonly last_refusal_reason: string | null;
  readonly order_id: string | null;
  readonly observed_status: OrderStatus | null;
  readonly reported_product_id: string | null;
  readonly reported_product_name: string | null;
  readonly reported_unit: string | null;
  readonly reported_quantity: number | null;
  readonly reported_unit_price_cents: number | null;
  readonly reported_total_cents: number | null;
  readonly agreed_at: string | null;
  readonly order_window_ends_at: string | null;
  readonly placed_at: string | null;
  readonly canceled_at: string | null;
  readonly cancel_state: CancelState;
  readonly mismatch_json: string | null;
  readonly creation_task_id: string | null;
  readonly cancel_task_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

/** The buyer's own agreed terms: its negotiation row plus the agreed offer's name and unit. */
export interface AgreedSnapshot {
  readonly productId: string;
  readonly productName: string;
  readonly unit: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly totalCents: number;
}

/**
 * One observed difference (FR-016, OD-6). `agreed` is what the buyer holds (its agreement, or its
 * copy for `orderId` and `status`); `reported` is the seller's answer (`NO_ORDER` for a missing order).
 */
export interface Mismatch {
  readonly field: keyof AgreedSnapshot | 'status' | 'orderId';
  readonly agreed: string | number;
  readonly reported: string | number;
}

/** FR-016 (pure): every field where the seller's reported order differs from the agreement. */
export function compareWithAgreement(agreed: AgreedSnapshot, reported: OrderView): Mismatch[] {
  const pairs: [keyof AgreedSnapshot, string | number, string | number][] = [
    ['productId', agreed.productId, reported.productId],
    ['productName', agreed.productName, reported.productName],
    ['unit', agreed.unit, reported.unit],
    ['quantity', agreed.quantity, reported.quantity],
    ['unitPriceCents', agreed.unitPriceCents, reported.unitPrice.amountCents],
    ['totalCents', agreed.totalCents, reported.totalPrice.amountCents],
  ];
  return pairs
    .filter(([, a, r]) => a !== r)
    .map(([field, a, r]) => ({ field, agreed: a, reported: r }));
}

/**
 * OD-6 (pure): only the buyer can cancel, so a PLACED report after a confirmed cancellation can only
 * come from a faulty seller; it is a dispute observation. Any other observation is consistent.
 */
export function compareStatus(
  known: { observed: OrderStatus | null; cancelConfirmed: boolean },
  reported: OrderStatus,
): Mismatch | undefined {
  return known.cancelConfirmed && reported === 'PLACED'
    ? { field: 'status', agreed: 'CANCELED', reported }
    : undefined;
}

export function getBuyerOrder(db: DatabaseSync, negotiationId: string): BuyerOrderRow | undefined {
  return db
    .prepare('SELECT * FROM buyer_order WHERE negotiation_id = ?')
    .get(negotiationId) as unknown as BuyerOrderRow | undefined;
}

/** A new placement attempt: creates the copy, or moves a REFUSED copy back to REQUESTED. */
export function recordRequested(store: AgentStore, negotiationId: string): void {
  const now = store.nowIso();
  store.db
    .prepare(
      `INSERT INTO buyer_order (negotiation_id, request_state, created_at, updated_at) VALUES (?, 'REQUESTED', ?, ?)
       ON CONFLICT (negotiation_id) DO UPDATE SET request_state = 'REQUESTED', updated_at = excluded.updated_at
       WHERE request_state IN ('REFUSED', 'FAILED')`,
    )
    .run(negotiationId, now, now);
}

/** A confirmed seller refusal (no order exists); the agreement stays orderable. */
export function recordRefused(store: AgentStore, negotiationId: string, reason: string): void {
  store.db
    .prepare(
      `UPDATE buyer_order SET request_state = 'REFUSED', last_refusal_reason = ?, updated_at = ?
       WHERE negotiation_id = ? AND request_state = 'REQUESTED'`,
    )
    .run(reason, store.nowIso(), negotiationId);
}

/**
 * A received definitive technical or protocol error (HTTP 401/403/429/503, a JSON-RPC error other than the
 * uniform NEGOTIATION_NOT_FOUND refusal): not a seller refusal, no order exists, the agreement stays
 * orderable by an explicit new attempt (a new messageId).
 */
export function recordFailed(store: AgentStore, negotiationId: string): void {
  store.db
    .prepare(
      `UPDATE buyer_order SET request_state = 'FAILED', updated_at = ?
       WHERE negotiation_id = ? AND request_state = 'REQUESTED'`,
    )
    .run(store.nowIso(), negotiationId);
}

/**
 * Records an order the seller reported. The seller's reported terms are written once, unless the
 * copy is DISPUTED, in which case the disputed values are kept and only the observed status and
 * timestamps follow the seller. A REQUESTED copy becomes CONFIRMED; DISPUTED is never cleared here.
 */
export function recordObservedOrder(
  store: AgentStore,
  negotiationId: string,
  order: OrderView,
  extra: { creationTaskId?: string; orderWindowEndsAt?: string },
): void {
  const current = getBuyerOrder(store.db, negotiationId);
  const now = store.nowIso();
  const keepTerms = current?.request_state === 'DISPUTED';
  if (current === undefined) {
    store.db
      .prepare(
        `INSERT INTO buyer_order (negotiation_id, request_state, created_at, updated_at) VALUES (?, 'CONFIRMED', ?, ?)`,
      )
      .run(negotiationId, now, now);
  }
  store.db
    .prepare(
      `UPDATE buyer_order SET
         request_state = CASE WHEN request_state = 'DISPUTED' THEN 'DISPUTED' ELSE 'CONFIRMED' END,
         last_refusal_reason = NULL,
         order_id = COALESCE(order_id, ?),
         observed_status = ?,
         reported_product_id = CASE WHEN ? THEN reported_product_id ELSE ? END,
         reported_product_name = CASE WHEN ? THEN reported_product_name ELSE ? END,
         reported_unit = CASE WHEN ? THEN reported_unit ELSE ? END,
         reported_quantity = CASE WHEN ? THEN reported_quantity ELSE ? END,
         reported_unit_price_cents = CASE WHEN ? THEN reported_unit_price_cents ELSE ? END,
         reported_total_cents = CASE WHEN ? THEN reported_total_cents ELSE ? END,
         agreed_at = CASE WHEN ? THEN COALESCE(agreed_at, ?) ELSE ? END,
         placed_at = CASE WHEN ? THEN COALESCE(placed_at, ?) ELSE ? END,
         canceled_at = CASE WHEN ? THEN COALESCE(canceled_at, ?) ELSE ? END,
         order_window_ends_at = COALESCE(?, order_window_ends_at),
         creation_task_id = COALESCE(creation_task_id, ?),
         updated_at = ?
       WHERE negotiation_id = ?`,
    )
    .run(
      order.orderId,
      order.status,
      keepTerms ? 1 : 0,
      order.productId,
      keepTerms ? 1 : 0,
      order.productName,
      keepTerms ? 1 : 0,
      order.unit,
      keepTerms ? 1 : 0,
      order.quantity,
      keepTerms ? 1 : 0,
      order.unitPrice.amountCents,
      keepTerms ? 1 : 0,
      order.totalPrice.amountCents,
      keepTerms ? 1 : 0,
      order.agreedAt,
      order.agreedAt,
      keepTerms ? 1 : 0,
      order.placedAt,
      order.placedAt,
      keepTerms ? 1 : 0,
      order.canceledAt ?? null,
      order.canceledAt ?? null,
      extra.orderWindowEndsAt ?? null,
      extra.creationTaskId ?? null,
      now,
      negotiationId,
    );
}

/** FR-016: marks the copy DISPUTED and records the differences; nothing else is changed. */
export function recordDispute(
  store: AgentStore,
  negotiationId: string,
  mismatches: readonly Mismatch[],
): void {
  if (mismatches.length === 0) return;
  store.db
    .prepare(
      `UPDATE buyer_order SET request_state = 'DISPUTED', mismatch_json = ?, updated_at = ? WHERE negotiation_id = ?`,
    )
    .run(JSON.stringify(mismatches), store.nowIso(), negotiationId);
}

export function setCancelState(
  store: AgentStore,
  negotiationId: string,
  state: CancelState,
  cancelTaskId?: string,
): void {
  store.db
    .prepare(
      `UPDATE buyer_order SET cancel_state = ?, cancel_task_id = COALESCE(?, cancel_task_id), updated_at = ?
       WHERE negotiation_id = ?`,
    )
    .run(state, cancelTaskId ?? null, store.nowIso(), negotiationId);
}

/** T056 (`order list`): every order copy of the buyer's own store, oldest first. No network. */
export function listBuyerOrders(db: DatabaseSync): BuyerOrderRow[] {
  return db
    .prepare('SELECT * FROM buyer_order ORDER BY created_at, negotiation_id')
    .all() as unknown as BuyerOrderRow[];
}
