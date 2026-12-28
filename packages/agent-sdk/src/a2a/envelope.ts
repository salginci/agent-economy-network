// SPDX-License-Identifier: Apache-2.0
// JSON-RPC envelope, A2A headers and negotiation message extraction (Feature 002 T024;
// contracts/a2a-mapping.md §2–§3, contracts/negotiation-extension.md §3–§4).
import { NEGOTIATION_EXTENSION_URI } from '../negotiation/contract.js';
import { ORDER_CONTRACT, ORDER_EXTENSION_URI } from '../order/contract.js';
import { PAYMENT_CONTRACT, PAYMENT_EXTENSION_URI } from '../payment/contract.js';
import { rpcErrors, type RpcId } from './errors.js';
import type { A2AMessage } from './messages.js';
import { validateA2A } from './schema.js';

export const A2A_VERSION = '1.0';
export const JSON_MEDIA_TYPE = 'application/json';
export const A2A_METHODS = ['SendMessage', 'GetTask', 'CancelTask'] as const;

export interface JsonRpcRequest {
  readonly id: string | number;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** Best-effort id for error responses (null when the request cannot be read). */
export function requestIdOf(raw: string): RpcId {
  try {
    const v = JSON.parse(raw) as unknown;
    if (isObject(v) && (typeof v['id'] === 'string' || typeof v['id'] === 'number')) return v['id'];
  } catch {
    // fall through
  }
  return null;
}

/** Parses one JSON-RPC 2.0 request. Throws -32700 for invalid JSON and -32600 for invalid envelopes. */
export function parseJsonRpc(raw: string): JsonRpcRequest {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw rpcErrors.parse();
  }
  if (!isObject(value) || value['jsonrpc'] !== '2.0' || typeof value['method'] !== 'string') {
    throw rpcErrors.invalidRequest();
  }
  const id = value['id'];
  if (typeof id !== 'string' && typeof id !== 'number') throw rpcErrors.invalidRequest();
  const params = value['params'] ?? {};
  if (!isObject(params)) throw rpcErrors.invalidRequest();
  return { id, method: value['method'], params };
}

type HeaderBag = Readonly<Record<string, string | string[] | undefined>>;

function header(headers: HeaderBag, name: string): string | undefined {
  const v = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(v) ? v.join(',') : v;
}

/** The URIs in the A2A-Extensions service parameter (one comma-separated header field, §9.2). */
function activatedExtensions(headers: HeaderBag): string[] {
  return (header(headers, 'a2a-extensions') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/**
 * A2A §3.6 and §4.6: version 1.0 and the negotiation extension must both be requested. This is the
 * only place that answers -32008: the negotiation extension is `required: true` in the card
 * (§3.3.2, §3.3.4), so its absence from the HTTP header is ExtensionSupportRequiredError.
 */
export function checkA2AHeaders(headers: HeaderBag): void {
  if (header(headers, 'a2a-version')?.trim() !== A2A_VERSION) throw rpcErrors.versionNotSupported();
  if (!activatedExtensions(headers).includes(NEGOTIATION_EXTENSION_URI))
    throw rpcErrors.extensionRequired();
}

/**
 * Feature 003: the exact A2A-Extensions value for order requests: the required negotiation URI, then
 * the order URI, in one comma-separated field without spaces (contracts/a2a-order-mapping.md §2).
 */
export const ORDER_A2A_EXTENSIONS_HEADER = `${NEGOTIATION_EXTENSION_URI},${ORDER_EXTENSION_URI}`;

/** The single data Part's payload, if the params have that shape; never throws. */
function peekData(params: unknown): unknown {
  if (!isObject(params) || !isObject(params['message'])) return undefined;
  const parts = params['message']['parts'];
  if (!Array.isArray(parts) || parts.length !== 1 || !isObject(parts[0])) return undefined;
  return parts[0]['data'];
}

function messageExtensions(params: unknown): unknown {
  return isObject(params) && isObject(params['message'])
    ? params['message']['extensions']
    : undefined;
}

/**
 * Feature 003 (OD-10): a SendMessage is an order request if Message.extensions contains the order
 * URI or its single data Part has `contract: "aen.order"`. The header alone never makes a request
 * an order request. Never throws.
 */
export function isOrderRequest(params: unknown): boolean {
  const ext = messageExtensions(params);
  if (Array.isArray(ext) && ext.includes(ORDER_EXTENSION_URI)) return true;
  const data = peekData(params);
  return isObject(data) && data['contract'] === ORDER_CONTRACT;
}

export const routeByExtension = (params: unknown): 'order' | 'negotiation' =>
  isOrderRequest(params) ? 'order' : 'negotiation';

/**
 * Feature 003 (D-047, OD-10): an order request must activate the order extension through both A2A
 * v1.0.1 mechanisms: the order URI in the HTTP A2A-Extensions header (§3.2.6, §9.2) and
 * Message.extensions exactly [order URI] (proto field 7). Otherwise -32602
 * ORDER_EXTENSION_NOT_ACTIVATED, never -32008 (the order extension is `required: false`).
 * Runs after checkA2AHeaders and before any state change.
 */
export function checkOrderActivation(headers: HeaderBag, params: unknown): void {
  if (!activatedExtensions(headers).includes(ORDER_EXTENSION_URI))
    throw rpcErrors.orderInvalidParams('ORDER_EXTENSION_NOT_ACTIVATED');
  const ext = messageExtensions(params);
  if (!Array.isArray(ext) || ext.length !== 1 || ext[0] !== ORDER_EXTENSION_URI)
    throw rpcErrors.orderInvalidParams('ORDER_EXTENSION_NOT_ACTIVATED');
}

/**
 * Extracts the negotiation payload from SendMessage params: a valid A2A Message from the client
 * (ROLE_USER), listing the extension, with exactly one Part holding `data` and mediaType
 * application/json. The payload itself is validated separately against the negotiation schema.
 */
export function extractNegotiationData(params: unknown): { message: A2AMessage; data: unknown } {
  if (!isObject(params) || validateA2A('Send Message Request', params).ok !== true)
    throw rpcErrors.contractInvalid();
  const message = params['message'];
  if (!isObject(message)) throw rpcErrors.contractInvalid();
  if (
    message['role'] !== 'ROLE_USER' ||
    typeof message['messageId'] !== 'string' ||
    message['messageId'] === ''
  ) {
    throw rpcErrors.contractInvalid();
  }
  // A message that does not declare the negotiation extension is a message-level contract
  // violation (-32602), not an activation failure: activation is the HTTP header, checked by
  // checkA2AHeaders (-32008). Corrected in Feature 003 (owner, 2026-12-12).
  const extensions = message['extensions'];
  if (!Array.isArray(extensions) || !extensions.includes(NEGOTIATION_EXTENSION_URI))
    throw rpcErrors.contractInvalid();
  const parts = message['parts'];
  if (!Array.isArray(parts) || parts.length !== 1) throw rpcErrors.contractInvalid();
  const part = parts[0] as unknown;
  if (!isObject(part) || part['mediaType'] !== JSON_MEDIA_TYPE || !('data' in part))
    throw rpcErrors.contractInvalid();
  for (const k of ['text', 'raw', 'url']) if (k in part) throw rpcErrors.contractInvalid();
  return { message: message as unknown as A2AMessage, data: part['data'] };
}

/**
 * Feature 003 (D-048): extracts an order message after activation was checked. Same message rules
 * as negotiation (ROLE_USER, a messageId, exactly one JSON data Part) with ORDER_CONTRACT_INVALID,
 * plus the structural correlation rules (ORDER_CORRELATION_MISMATCH): no taskId (a new task is
 * always created), a contextId, and exactly one referenced task. Whether the contextId and the
 * referenced task belong to the caller's negotiation is decided later, after the ownership check.
 */
export function extractOrderData(params: unknown): {
  message: A2AMessage & { contextId: string; referenceTaskIds: readonly [string] };
  data: unknown;
} {
  if (!isObject(params) || validateA2A('Send Message Request', params).ok !== true)
    throw rpcErrors.orderInvalidParams('ORDER_CONTRACT_INVALID');
  const message = params['message'];
  if (!isObject(message)) throw rpcErrors.orderInvalidParams('ORDER_CONTRACT_INVALID');
  if (
    message['role'] !== 'ROLE_USER' ||
    typeof message['messageId'] !== 'string' ||
    message['messageId'] === ''
  ) {
    throw rpcErrors.orderInvalidParams('ORDER_CONTRACT_INVALID');
  }
  const parts = message['parts'];
  if (!Array.isArray(parts) || parts.length !== 1)
    throw rpcErrors.orderInvalidParams('ORDER_CONTRACT_INVALID');
  const part = parts[0] as unknown;
  if (!isObject(part) || part['mediaType'] !== JSON_MEDIA_TYPE || !('data' in part))
    throw rpcErrors.orderInvalidParams('ORDER_CONTRACT_INVALID');
  for (const k of ['text', 'raw', 'url'])
    if (k in part) throw rpcErrors.orderInvalidParams('ORDER_CONTRACT_INVALID');
  const refs = message['referenceTaskIds'];
  if (
    'taskId' in message ||
    typeof message['contextId'] !== 'string' ||
    message['contextId'] === '' ||
    !Array.isArray(refs) ||
    refs.length !== 1 ||
    typeof refs[0] !== 'string' ||
    refs[0] === ''
  ) {
    throw rpcErrors.orderInvalidParams('ORDER_CORRELATION_MISMATCH');
  }
  return {
    message: message as unknown as A2AMessage & {
      contextId: string;
      referenceTaskIds: readonly [string];
    },
    data: part['data'],
  };
}

/** Feature 009: the required negotiation URI, then the payment URI, without spaces. */
export const PAYMENT_A2A_EXTENSIONS_HEADER = `${NEGOTIATION_EXTENSION_URI},${PAYMENT_EXTENSION_URI}`;

/** As isOrderRequest: decided by Message.extensions or the data Part, never by the header. */
export function isPaymentRequest(params: unknown): boolean {
  const ext = messageExtensions(params);
  if (Array.isArray(ext) && ext.includes(PAYMENT_EXTENSION_URI)) return true;
  const data = peekData(params);
  return isObject(data) && data['contract'] === PAYMENT_CONTRACT;
}

/**
 * Feature 009: activation through both mechanisms, then the same message and correlation rules as an order
 * message. No new error reason: refusals are plain -32602 (contracts/payment-extension.md).
 */
export function extractPaymentData(headers: HeaderBag, params: unknown) {
  const ext = messageExtensions(params);
  if (
    !activatedExtensions(headers).includes(PAYMENT_EXTENSION_URI) ||
    !Array.isArray(ext) ||
    ext.length !== 1 ||
    ext[0] !== PAYMENT_EXTENSION_URI
  )
    throw rpcErrors.invalidParams();
  try {
    return extractOrderData(params);
  } catch {
    throw rpcErrors.invalidParams();
  }
}
