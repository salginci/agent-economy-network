// SPDX-License-Identifier: Apache-2.0
// Negotiation and offer records shared by both agents' stores (data-model.md §1.2–§1.3, §2.2–§2.3).
// Offers are immutable rows; payloads are built from rows so both agents describe them identically.
import type { DatabaseSync } from 'node:sqlite';
import {
  OUTCOME_NOTICE,
  usd,
  type AgreedTerms,
  type OfferPayload,
  type Outcome,
  type OutcomePayload,
  type OutcomeReason,
} from './contract.js';

export interface OfferRow {
  readonly negotiation_id: string;
  readonly offer_id: string;
  readonly kind: 'OFFER' | 'COUNTER_OFFER';
  readonly round: number;
  readonly in_response_to: string | null;
  readonly is_final: number;
  readonly product_id: string;
  readonly product_name: string;
  readonly unit: string;
  readonly quantity: number;
  readonly unit_price_cents: number;
  readonly total_cents: number;
  readonly issued_at: string;
  readonly expires_at: string;
}

export function insertOffer(db: DatabaseSync, o: OfferRow): void {
  db.prepare(
    `INSERT INTO offer (negotiation_id, offer_id, kind, round, in_response_to, is_final, product_id, product_name, unit,
       quantity, unit_price_cents, total_cents, issued_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    o.negotiation_id,
    o.offer_id,
    o.kind,
    o.round,
    o.in_response_to,
    o.is_final,
    o.product_id,
    o.product_name,
    o.unit,
    o.quantity,
    o.unit_price_cents,
    o.total_cents,
    o.issued_at,
    o.expires_at,
  );
}

export function getOffer(
  db: DatabaseSync,
  negotiationId: string,
  offerId: string,
): OfferRow | undefined {
  return db
    .prepare('SELECT * FROM offer WHERE negotiation_id = ? AND offer_id = ?')
    .get(negotiationId, offerId) as unknown as OfferRow | undefined;
}

export function offerExists(db: DatabaseSync, offerId: string): boolean {
  return db.prepare('SELECT 1 FROM offer WHERE offer_id = ?').get(offerId) !== undefined;
}

export function offerPayload(o: OfferRow): OfferPayload {
  return {
    contract: 'aen.negotiation',
    version: '1.0',
    type: 'OFFER',
    negotiationId: o.negotiation_id,
    truthLabel: 'LIVE',
    offerId: o.offer_id,
    ...(o.in_response_to !== null ? { inResponseTo: o.in_response_to } : {}),
    round: o.round,
    isFinal: o.is_final === 1,
    productId: o.product_id,
    productName: o.product_name,
    unit: o.unit,
    quantity: o.quantity,
    unitPrice: usd(o.unit_price_cents),
    totalPrice: usd(o.total_cents),
    issuedAt: o.issued_at,
    expiresAt: o.expires_at,
  };
}

export function agreedTermsOf(o: OfferRow): AgreedTerms {
  return {
    offerId: o.offer_id,
    productId: o.product_id,
    productName: o.product_name,
    unit: o.unit,
    quantity: o.quantity,
    unitPrice: usd(o.unit_price_cents),
    totalPrice: usd(o.total_cents),
  };
}

export function outcomePayload(input: {
  negotiationId: string;
  outcome: Outcome;
  reason: OutcomeReason | null;
  decidedAt: string;
  agreed?: OfferRow;
}): OutcomePayload {
  return {
    contract: 'aen.negotiation',
    version: '1.0',
    type: 'OUTCOME',
    negotiationId: input.negotiationId,
    truthLabel: 'LIVE',
    outcome: input.outcome,
    ...(input.reason !== null ? { reason: input.reason } : {}),
    ...(input.outcome === 'AGREED' && input.agreed !== undefined
      ? { agreedTerms: agreedTermsOf(input.agreed) }
      : {}),
    decidedAt: input.decidedAt,
    notice: OUTCOME_NOTICE,
  };
}
