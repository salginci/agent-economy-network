// Contract audit of every HTTP response the Market Agent and the issuer serve in the integration
// suites (T062; FR-006, Constitution XIII). JSON-RPC responses are checked against the vendored A2A
// v1.0.1 schema and their payloads against negotiation-v1.schema.json; issuer and catalog responses
// against their OpenAPI contracts. Violations are collected and fail the test file on harness close.
// Feature 003: order responses are checked against order-v1.schema.json (status message extensions
// exactly [order URI]) and order errors carry ErrorInfo in the aen.order domain.
import type { HttpResponseObservation } from '../../src/shared/http.js';
import { validateA2A } from '../../src/shared/a2a/schema.js';
import { validateNegotiationPayload } from '../../src/shared/negotiation/contract.js';
import { ORDER_EXTENSION_URI, validateOrderPayload } from '../../src/shared/order/contract.js';

const ORDER_REASONS = new Set([
  'ORDER_EXTENSION_NOT_ACTIVATED',
  'ORDER_CONTRACT_INVALID',
  'ORDER_CORRELATION_MISMATCH',
  'NEGOTIATION_NOT_FOUND',
  'ORDER_NOT_FOUND',
]);
const errorInfoOk = (d: Record<string, unknown>): boolean =>
  d['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo' &&
  typeof d['reason'] === 'string' &&
  (d['domain'] === 'aen.negotiation'
    ? !ORDER_REASONS.has(d['reason'])
    : d['domain'] === 'aen.order' && ORDER_REASONS.has(d['reason']));
import { loadContract, type ContractValidator } from './openapi.js';

let issuerContract: ContractValidator | undefined;
let ownerContract: ContractValidator | undefined;

export interface Auditor {
  readonly observe: (o: HttpResponseObservation) => void;
  readonly violations: string[];
  readonly checked: () => number;
}

function json(payload: unknown): unknown {
  try {
    return JSON.parse(
      typeof payload === 'string'
        ? payload
        : Buffer.isBuffer(payload)
          ? payload.toString('utf8')
          : '',
    ) as unknown;
  } catch {
    return undefined;
  }
}

function auditJsonRpc(o: HttpResponseObservation, body: Record<string, unknown>): string | null {
  if (o.statusCode === 401 || o.statusCode === 403 || o.statusCode === 503) {
    return Object.keys(body).length === 1 && typeof body['error'] === 'string'
      ? null
      : 'auth failure body is not the fixed body';
  }
  if (body['jsonrpc'] !== '2.0' || !('id' in body)) return 'not a JSON-RPC 2.0 response';
  if (body['error'] !== undefined) {
    const e = body['error'] as Record<string, unknown>;
    if (typeof e['code'] !== 'number' || typeof e['message'] !== 'string')
      return 'invalid JSON-RPC error';
    const data = e['data'] as Record<string, unknown>[] | undefined;
    if (data !== undefined && !data.every(errorInfoOk)) {
      return 'error data is not google.rpc.ErrorInfo';
    }
    return null;
  }
  let method: string;
  try {
    method = (JSON.parse(String(o.requestBody)) as { method?: string }).method ?? '';
  } catch {
    return 'result for an unparsable request';
  }
  const result = body['result'] as Record<string, unknown>;
  const task = (method === 'SendMessage' ? result['task'] : result) as
    { status?: { message?: { extensions?: string[]; parts?: { data?: unknown }[] } } } | undefined;
  const shape =
    method === 'SendMessage'
      ? validateA2A('Send Message Response', result)
      : validateA2A('Task', result);
  if (!shape.ok) return `${method} result violates A2A v1.0.1: ${shape.errors.join('; ')}`;
  const payload = task?.status?.message?.parts?.[0]?.data;
  const extensions = task?.status?.message?.extensions;
  if (Array.isArray(extensions) && extensions.includes(ORDER_EXTENSION_URI)) {
    if (extensions.length !== 1) return `${method} order status message extensions are not [order]`;
    const op = validateOrderPayload(payload);
    return op.ok && op.payload.type === 'ORDER_RESPONSE'
      ? null
      : `${method} status payload violates the order schema`;
  }
  const p = validateNegotiationPayload(payload);
  if (!p.ok || (p.payload.type !== 'OFFER' && p.payload.type !== 'OUTCOME'))
    return `${method} status payload violates the negotiation schema`;
  return null;
}

export function createAuditor(component: 'market' | 'issuer'): Auditor {
  const violations: string[] = [];
  let checked = 0;
  return {
    violations,
    checked: () => checked,
    observe(o) {
      const path = o.url.split('?')[0] ?? '';
      const body = json(o.payload);
      let problem: string | null = null;
      try {
        if (component === 'market' && path === '/a2a/jsonrpc' && o.method === 'POST') {
          problem =
            body === undefined
              ? 'non-JSON response'
              : auditJsonRpc(o, body as Record<string, unknown>);
        } else if (component === 'market' && path.startsWith('/owner/v1/catalog/products')) {
          ownerContract ??= loadContract('market-agent-owner.openapi.yaml');
          const op = {
            GET: 'listCatalogProducts',
            PUT: 'upsertCatalogProduct',
            DELETE: 'removeCatalogProduct',
          }[o.method];
          if (op !== undefined) ownerContract.check(op, o.statusCode, body);
        } else if (component === 'issuer' && path === '/v1/agent-tokens') {
          issuerContract ??= loadContract('token-issuer.openapi.yaml');
          issuerContract.check('issueAgentToken', o.statusCode, body);
        } else if (component === 'issuer' && path === '/.well-known/jwks.json') {
          issuerContract ??= loadContract('token-issuer.openapi.yaml');
          issuerContract.check('getJwks', o.statusCode, body);
        } else {
          return;
        }
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
      }
      checked++;
      if (problem !== null)
        violations.push(`${component} ${o.method} ${path} ${o.statusCode}: ${problem}`);
    },
  };
}
