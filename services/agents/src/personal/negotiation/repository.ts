// SPDX-License-Identifier: Apache-2.0
// Buyer-side negotiation persistence (Feature 002; data-model.md §2.2, §2.4).
import type { DatabaseSync } from 'node:sqlite';
import type { Outcome } from '../../shared/negotiation/contract.js';

export type BuyerState = 'QUOTE_REQUESTED' | 'OFFERED' | 'COUNTERED' | Outcome;

export interface BuyerNegotiation {
  readonly negotiation_id: string;
  readonly seller_agent_id: string;
  readonly endpoint_url: string;
  readonly seller_ownership_truth_label: string;
  readonly task_id: string | null;
  readonly context_id: string | null;
  readonly product_id: string;
  readonly quantity: number;
  readonly state: BuyerState;
  readonly task_state: string | null;
  readonly buyer_rounds_used: number;
  readonly final_response_sent: number;
  readonly current_offer_id: string | null;
  readonly outcome: Outcome | null;
  readonly outcome_reason: string | null;
  readonly agreed_unit_price_cents: number | null;
  readonly agreed_total_cents: number | null;
  readonly outcome_observed_by: 'BOTH' | 'BUYER_ONLY' | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export function getBuyerNegotiation(
  db: DatabaseSync,
  negotiationId: string,
): BuyerNegotiation | undefined {
  return db
    .prepare('SELECT * FROM negotiation WHERE negotiation_id = ?')
    .get(negotiationId) as unknown as BuyerNegotiation | undefined;
}

export function insertBuyerNegotiation(
  db: DatabaseSync,
  n: Pick<
    BuyerNegotiation,
    | 'negotiation_id'
    | 'seller_agent_id'
    | 'endpoint_url'
    | 'seller_ownership_truth_label'
    | 'product_id'
    | 'quantity'
  >,
  now: string,
): void {
  db.prepare(
    `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label, product_id, quantity,
       state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'QUOTE_REQUESTED', ?, ?)`,
  ).run(
    n.negotiation_id,
    n.seller_agent_id,
    n.endpoint_url,
    n.seller_ownership_truth_label,
    n.product_id,
    n.quantity,
    now,
    now,
  );
}

export function updateBuyerNegotiation(
  db: DatabaseSync,
  negotiationId: string,
  change: Partial<BuyerNegotiation> & { updated_at: string },
): void {
  const entries = Object.entries(change);
  db.prepare(
    `UPDATE negotiation SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE negotiation_id = ?`,
  ).run(...(entries.map(([, v]) => v) as (string | number | null)[]), negotiationId);
}
