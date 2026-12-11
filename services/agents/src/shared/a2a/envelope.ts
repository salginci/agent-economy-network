// JSON-RPC envelope, A2A headers and negotiation message extraction (Feature 002 T024;
// contracts/a2a-mapping.md §2–§3, contracts/negotiation-extension.md §3–§4).
import { NEGOTIATION_EXTENSION_URI } from '../negotiation/contract.js';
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

/** A2A §3.6 and §4.6: version 1.0 and the negotiation extension must both be requested. */
export function checkA2AHeaders(headers: HeaderBag): void {
  if (header(headers, 'a2a-version')?.trim() !== A2A_VERSION) throw rpcErrors.versionNotSupported();
  const extensions = (header(headers, 'a2a-extensions') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (!extensions.includes(NEGOTIATION_EXTENSION_URI)) throw rpcErrors.extensionRequired();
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
  const extensions = message['extensions'];
  if (!Array.isArray(extensions) || !extensions.includes(NEGOTIATION_EXTENSION_URI))
    throw rpcErrors.extensionRequired();
  const parts = message['parts'];
  if (!Array.isArray(parts) || parts.length !== 1) throw rpcErrors.contractInvalid();
  const part = parts[0] as unknown;
  if (!isObject(part) || part['mediaType'] !== JSON_MEDIA_TYPE || !('data' in part))
    throw rpcErrors.contractInvalid();
  for (const k of ['text', 'raw', 'url']) if (k in part) throw rpcErrors.contractInvalid();
  return { message: message as unknown as A2AMessage, data: part['data'] };
}
