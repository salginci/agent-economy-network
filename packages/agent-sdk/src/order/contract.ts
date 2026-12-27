// SPDX-License-Identifier: Apache-2.0
// AEN order contract v1 (Feature 003 T006; D-047; contracts/order-extension.md, order-v1.schema.json).
// This file is the only place in source where the order extension identifier is written. Payloads
// are validated strictly (Ajv 2020, strict mode, no unknown fields) before any state change.
// Orders are never paid: payment, settlement and fulfillment are outside Feature 003.
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import type { Money } from '../negotiation/contract.js';

export const ORDER_EXTENSION_URI = 'urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296';
export const ORDER_CONTRACT = 'aen.order';
export const ORDER_VERSION = '1.0';
/** The fixed notice carried by every ORDER_RESPONSE (FR-019); equal to the schema's const. */
export const ORDER_NOTICE =
  'Not paid. Payment, settlement and fulfillment are outside Feature 003; physical fulfillment remains SIMULATED in the marketplace.';
/** OD-5 / D-049: an order may be created while now < agreedAt + 24 h (Market Agent store clock). */
export const ORDER_WINDOW_MS = 24 * 60 * 60 * 1000;

export const ORDER_REQUEST_TYPES = ['PLACE_ORDER', 'CANCEL_ORDER', 'GET_ORDER'] as const;
export type OrderRequestType = (typeof ORDER_REQUEST_TYPES)[number];

export const ORDER_RESULTS = [
  'PLACED',
  'ALREADY_ORDERED',
  'REFUSED',
  'CANCELED',
  'ALREADY_CANCELED',
  'FOUND',
  'NO_ORDER',
] as const;
export type OrderResult = (typeof ORDER_RESULTS)[number];

/** Business refusal reasons carried in ORDER_RESPONSE (TASK_STATE_REJECTED; D-048). */
export const ORDER_REFUSAL_REASONS = [
  'NEGOTIATION_NOT_AGREED',
  'AGREEMENT_ORDER_WINDOW_EXPIRED',
  'PRODUCT_REMOVED',
  'INSUFFICIENT_STOCK',
] as const;
export type OrderRefusalReason = (typeof ORDER_REFUSAL_REASONS)[number];

export type OrderStatus = 'PLACED' | 'CANCELED';

interface Envelope {
  readonly contract: typeof ORDER_CONTRACT;
  readonly version: typeof ORDER_VERSION;
  readonly negotiationId: string;
  readonly truthLabel: 'LIVE';
}

export interface PlaceOrderPayload extends Envelope {
  readonly type: 'PLACE_ORDER';
}
export interface GetOrderPayload extends Envelope {
  readonly type: 'GET_ORDER';
}
export interface CancelOrderPayload extends Envelope {
  readonly type: 'CANCEL_ORDER';
  readonly orderId: string;
}

export interface OrderView {
  readonly orderId: string;
  readonly negotiationId: string;
  readonly buyerAgentId: string;
  readonly sellerAgentId: string;
  readonly productId: string;
  readonly productName: string;
  readonly unit: string;
  readonly quantity: number;
  readonly unitPrice: Money;
  readonly totalPrice: Money;
  readonly status: OrderStatus;
  readonly agreedAt: string;
  readonly placedAt: string;
  readonly canceledAt?: string;
}

export interface OrderResponsePayload extends Envelope {
  readonly type: 'ORDER_RESPONSE';
  readonly inResponseTo: OrderRequestType;
  readonly result: OrderResult;
  readonly reason?: OrderRefusalReason;
  readonly order?: OrderView;
  readonly orderWindowEndsAt?: string;
  readonly respondedAt: string;
  readonly notice: typeof ORDER_NOTICE;
}

export type OrderBuyerPayload = PlaceOrderPayload | GetOrderPayload | CancelOrderPayload;
export type OrderPayload = OrderBuyerPayload | OrderResponsePayload;

export type OrderValidationResult =
  | { readonly ok: true; readonly payload: OrderPayload }
  | { readonly ok: false; readonly errors: readonly string[] };

const SCHEMA_URL = new URL('./order-v1.schema.json', import.meta.url);
let compiled: ValidateFunction | undefined;

function validator(): ValidateFunction {
  if (compiled === undefined) {
    const schema = JSON.parse(readFileSync(SCHEMA_URL, 'utf8')) as { $id: string };
    if (schema.$id !== ORDER_EXTENSION_URI) {
      throw new Error('The vendored order schema $id does not match the extension identifier');
    }
    const ajv = new Ajv2020({ strict: true, allErrors: false, validateFormats: false });
    compiled = ajv.compile(schema);
  }
  return compiled;
}

/** Validates one payload against order-v1.schema.json. Never throws for payload content. */
export function validateOrderPayload(value: unknown): OrderValidationResult {
  const validate = validator();
  if (validate(value)) return { ok: true, payload: value as OrderPayload };
  return {
    ok: false,
    errors: (validate.errors ?? [])
      .slice(0, 5)
      .map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`),
  };
}

export const isOrderBuyerPayload = (p: OrderPayload): p is OrderBuyerPayload =>
  (ORDER_REQUEST_TYPES as readonly string[]).includes(p.type);
