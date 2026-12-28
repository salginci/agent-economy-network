// SPDX-License-Identifier: Apache-2.0
// AEN payment contract v1 (Feature 009 T006; contracts/payment-extension.md). This file is the only place in
// source where the payment extension identifier is written. The payloads carry x402 v2 data; nothing here
// signs, moves or verifies money, and a valid payload authorizes nothing by itself.
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';

export const PAYMENT_EXTENSION_URI = 'urn:uuid:7187467d-8057-4895-a3e7-681d334c464a';
export const PAYMENT_CONTRACT = 'aen.payment';
export const PAYMENT_VERSION = '1.0';

export const PAYMENT_REQUEST_TYPES = [
  'GET_PAYMENT_TERMS',
  'SUBMIT_PAYMENT',
  'GET_PAYMENT',
] as const;
export type PaymentRequestType = (typeof PAYMENT_REQUEST_TYPES)[number];

export type PaymentRefusalReason =
  | 'ORDER_NOT_PAYABLE'
  | 'WINDOW_CLOSED'
  | 'TERMS_MISMATCH'
  | 'SIGNATURE_INVALID'
  | 'OTHER_AUTHORIZATION_HELD';
export type PaymentFailureReason = 'FACILITATOR_REFUSED' | 'REVERTED';

/** SIMULATED is the local fake chain; LIVE is the public testnet. Never mainnet. */
export type PaymentTruthLabel = 'LIVE' | 'SIMULATED';

export interface PaymentRequirements {
  readonly scheme: 'exact';
  readonly network: string;
  /** Token atomic units. */
  readonly amount: string;
  readonly asset: string;
  readonly payTo: string;
  readonly maxTimeoutSeconds: number;
  readonly extra: { readonly name: string; readonly version: string };
}

export interface PaymentRequired {
  readonly x402Version: 2;
  readonly resource: { readonly url: string };
  readonly accepts: readonly [PaymentRequirements];
}

export interface TransferAuthorization {
  readonly from: string;
  readonly to: string;
  readonly value: string;
  readonly validAfter: string;
  readonly validBefore: string;
  readonly nonce: string;
}

export interface PaymentPayload {
  readonly x402Version: 2;
  readonly resource: { readonly url: string };
  readonly accepted: PaymentRequirements;
  readonly payload: { readonly signature: string; readonly authorization: TransferAuthorization };
}

interface Envelope {
  readonly contract: typeof PAYMENT_CONTRACT;
  readonly version: typeof PAYMENT_VERSION;
  readonly negotiationId: string;
  readonly truthLabel: PaymentTruthLabel;
}

export type PaymentBuyerPayload = Envelope &
  (
    | { readonly type: 'GET_PAYMENT_TERMS' | 'GET_PAYMENT'; readonly orderId: string }
    | {
        readonly type: 'SUBMIT_PAYMENT';
        readonly orderId: string;
        readonly paymentPayload: PaymentPayload;
      }
  );

export type PaymentResult =
  | { readonly result: 'TERMS'; readonly paymentRequired: PaymentRequired }
  | { readonly result: 'SETTLED'; readonly transaction: string }
  | { readonly result: 'PENDING' | 'NONE' }
  | { readonly result: 'FAILED'; readonly reason: PaymentFailureReason }
  | { readonly result: 'EXPIRED'; readonly reason?: 'CANCELED_ON_CHAIN' }
  | { readonly result: 'REFUSED'; readonly reason: PaymentRefusalReason };

export type PaymentResponsePayload = Envelope &
  PaymentResult & {
    readonly type: 'PAYMENT_RESPONSE';
    readonly inResponseTo: PaymentRequestType;
    readonly orderId: string;
    readonly respondedAt: string;
  };

export type PaymentContractPayload = PaymentBuyerPayload | PaymentResponsePayload;

export type PaymentValidationResult =
  | { readonly ok: true; readonly payload: PaymentContractPayload }
  | { readonly ok: false; readonly errors: readonly string[] };

const SCHEMA_URL = new URL('./payment-v1.schema.json', import.meta.url);
let compiled: ValidateFunction | undefined;

function validator(): ValidateFunction {
  if (compiled === undefined) {
    const schema = JSON.parse(readFileSync(SCHEMA_URL, 'utf8')) as { $id: string };
    if (schema.$id !== PAYMENT_EXTENSION_URI) {
      throw new Error('The vendored payment schema $id does not match the extension identifier');
    }
    const ajv = new Ajv2020({ strict: true, allErrors: false, validateFormats: false });
    compiled = ajv.compile(schema);
  }
  return compiled;
}

/** Validates one payload against payment-v1.schema.json. Never throws for payload content. */
export function validatePaymentPayload(value: unknown): PaymentValidationResult {
  const validate = validator();
  if (validate(value)) return { ok: true, payload: value as PaymentContractPayload };
  return {
    ok: false,
    errors: (validate.errors ?? [])
      .slice(0, 5)
      .map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`),
  };
}

export const isPaymentBuyerPayload = (p: PaymentContractPayload): p is PaymentBuyerPayload =>
  (PAYMENT_REQUEST_TYPES as readonly string[]).includes(p.type);
