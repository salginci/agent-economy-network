// SPDX-License-Identifier: Apache-2.0
// AEN negotiation contract v1 (Feature 002 T020; D-035, FR-007; contracts/negotiation-extension.md).
// This file is the only place in source where the extension identifier is written. Payloads are
// validated strictly (Ajv 2020, strict mode, no unknown fields) before any state change.
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';

export const NEGOTIATION_EXTENSION_URI = 'urn:uuid:2a78412e-97ed-4d87-86df-e86b4239db72';
export const NEGOTIATION_CONTRACT = 'aen.negotiation';
export const NEGOTIATION_VERSION = '1.0';
export const NEGOTIATION_SKILL_ID = 'grocery-price-negotiation';
/** The same contract under a name that does not say what is traded (D-071). */
export const COMMERCE_NEGOTIATION_SKILL_ID = 'commerce-negotiation';
export type NegotiationSkillId = typeof NEGOTIATION_SKILL_ID | typeof COMMERCE_NEGOTIATION_SKILL_ID;
export const OUTCOME_NOTICE =
  'Negotiated terms only. No inventory was reserved. Order placement, payment and delivery are outside Feature 002.';
/** Offers are valid for five minutes (C-002). */
export const OFFER_VALIDITY_MS = 5 * 60 * 1000;

export interface Money {
  readonly currency: 'USD';
  readonly amountCents: number;
}

interface Envelope {
  readonly contract: 'aen.negotiation';
  readonly version: '1.0';
  readonly negotiationId: string;
  readonly truthLabel: 'LIVE';
}

export interface QuoteRequest extends Envelope {
  readonly type: 'QUOTE_REQUEST';
  readonly productId: string;
  readonly quantity: number;
}

export interface OfferPayload extends Envelope {
  readonly type: 'OFFER';
  readonly offerId: string;
  readonly inResponseTo?: string;
  readonly round: number;
  readonly isFinal: boolean;
  readonly productId: string;
  readonly productName: string;
  readonly unit: string;
  readonly quantity: number;
  readonly unitPrice: Money;
  readonly totalPrice: Money;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface CounterOfferPayload extends Envelope {
  readonly type: 'COUNTER_OFFER';
  readonly counterOfferId: string;
  readonly inResponseTo: string;
  readonly round: number;
  readonly unitPrice: Money;
  readonly totalPrice: Money;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface AcceptPayload extends Envelope {
  readonly type: 'ACCEPT';
  readonly acceptsOfferId: string;
}

export type DeclineReason = 'ROUNDS_EXHAUSTED' | 'BUYER_DECLINED';
export interface DeclinePayload extends Envelope {
  readonly type: 'DECLINE';
  readonly inResponseTo: string;
  readonly reason: DeclineReason;
}

export type Outcome = 'AGREED' | 'REJECTED' | 'NO_AGREEMENT' | 'EXPIRED' | 'CANCELED' | 'FAILED';
export type OutcomeReason =
  | 'PRODUCT_NOT_AVAILABLE'
  | 'PRODUCT_REMOVED'
  | 'BUYER_DECLINED'
  | 'ROUNDS_EXHAUSTED'
  | 'OFFER_EXPIRED'
  | 'BUYER_CANCELED'
  | 'SELLER_ERROR';

export interface AgreedTerms {
  readonly offerId: string;
  readonly productId: string;
  readonly productName: string;
  readonly unit: string;
  readonly quantity: number;
  readonly unitPrice: Money;
  readonly totalPrice: Money;
}

export interface OutcomePayload extends Envelope {
  readonly type: 'OUTCOME';
  readonly outcome: Outcome;
  readonly reason?: OutcomeReason;
  readonly agreedTerms?: AgreedTerms;
  readonly decidedAt: string;
  readonly notice: typeof OUTCOME_NOTICE;
}

export type BuyerPayload = QuoteRequest | CounterOfferPayload | AcceptPayload | DeclinePayload;
export type SellerPayload = OfferPayload | OutcomePayload;
export type NegotiationPayload = BuyerPayload | SellerPayload;

export type ValidationResult =
  | { readonly ok: true; readonly payload: NegotiationPayload }
  | { readonly ok: false; readonly errors: readonly string[] };

const SCHEMA_URL = new URL('./negotiation-v1.schema.json', import.meta.url);
let compiled: ValidateFunction | undefined;

function validator(): ValidateFunction {
  if (compiled === undefined) {
    const schema = JSON.parse(readFileSync(SCHEMA_URL, 'utf8')) as { $id: string };
    if (schema.$id !== NEGOTIATION_EXTENSION_URI) {
      throw new Error(
        'The vendored negotiation schema $id does not match the extension identifier',
      );
    }
    const ajv = new Ajv2020({ strict: true, allErrors: false, validateFormats: false });
    compiled = ajv.compile(schema);
  }
  return compiled;
}

/** Validates one payload against negotiation-v1.schema.json. Never throws for payload content. */
export function validateNegotiationPayload(value: unknown): ValidationResult {
  const validate = validator();
  if (validate(value)) return { ok: true, payload: value as NegotiationPayload };
  return {
    ok: false,
    errors: (validate.errors ?? [])
      .slice(0, 5)
      .map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`),
  };
}

export const usd = (amountCents: number): Money => ({ currency: 'USD', amountCents });
