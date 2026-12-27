// SPDX-License-Identifier: Apache-2.0
// Seller-side negotiation persistence (Feature 002; data-model.md §1.2). Final states are frozen by
// triggers; identity fields never change.
import type { DatabaseSync } from 'node:sqlite';
import type { UsedTaskState } from '../../shared/store/agentEventTable.js';
import type { Outcome, OutcomeReason } from '../../shared/negotiation/contract.js';

export interface SellerNegotiation {
  readonly negotiation_id: string;
  readonly task_id: string;
  readonly context_id: string;
  readonly buyer_agent_id: string;
  readonly product_id: string;
  readonly quantity: number;
  readonly state: 'OFFERED' | Outcome;
  readonly task_state: UsedTaskState;
  readonly buyer_rounds_used: number;
  readonly final_response_sent: number;
  /** While OFFERED: the only offer that can be accepted or countered. Once AGREED: the agreed offer. */
  readonly current_offer_id: string | null;
  readonly outcome: Outcome | null;
  readonly outcome_reason: OutcomeReason | null;
  readonly agreed_unit_price_cents: number | null;
  readonly agreed_total_cents: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export function byTask(
  db: DatabaseSync,
  taskId: string,
  buyerAgentId: string,
): SellerNegotiation | undefined {
  return db
    .prepare('SELECT * FROM negotiation WHERE task_id = ? AND buyer_agent_id = ?')
    .get(taskId, buyerAgentId) as unknown as SellerNegotiation | undefined;
}

export function byId(db: DatabaseSync, negotiationId: string): SellerNegotiation | undefined {
  return db
    .prepare('SELECT * FROM negotiation WHERE negotiation_id = ?')
    .get(negotiationId) as unknown as SellerNegotiation | undefined;
}

export function insertNegotiation(db: DatabaseSync, n: SellerNegotiation): void {
  db.prepare(
    `INSERT INTO negotiation (negotiation_id, task_id, context_id, buyer_agent_id, product_id, quantity, state, task_state,
       buyer_rounds_used, final_response_sent, current_offer_id, outcome, outcome_reason, agreed_unit_price_cents,
       agreed_total_cents, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    n.negotiation_id,
    n.task_id,
    n.context_id,
    n.buyer_agent_id,
    n.product_id,
    n.quantity,
    n.state,
    n.task_state,
    n.buyer_rounds_used,
    n.final_response_sent,
    n.current_offer_id,
    n.outcome,
    n.outcome_reason,
    n.agreed_unit_price_cents,
    n.agreed_total_cents,
    n.created_at,
    n.updated_at,
  );
}

/** Applies a change to a non-final negotiation (the trigger rejects changes to final ones). */
export function updateNegotiation(
  db: DatabaseSync,
  negotiationId: string,
  change: Partial<SellerNegotiation> & { updated_at: string },
): void {
  const entries = Object.entries(change);
  db.prepare(
    `UPDATE negotiation SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE negotiation_id = ?`,
  ).run(...(entries.map(([, v]) => v) as (string | number | null)[]), negotiationId);
}

/** Outstanding negotiations whose current offer has expired at `nowIso` (D-040). */
export function dueForExpiry(db: DatabaseSync, nowIso: string): SellerNegotiation[] {
  return db
    .prepare(
      `SELECT n.* FROM negotiation n JOIN offer o ON o.negotiation_id = n.negotiation_id AND o.offer_id = n.current_offer_id
       WHERE n.state = 'OFFERED' AND o.expires_at <= ? ORDER BY o.expires_at, n.negotiation_id`,
    )
    .all(nowIso) as unknown as SellerNegotiation[];
}
