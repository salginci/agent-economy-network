// SPDX-License-Identifier: Apache-2.0
// Feature 003 test helpers (T004). Test-only: production code cannot import test support (the
// existing ESLint rule). Order requests are built here as raw JSON-RPC bodies, independent of the
// production builders, so tests can also send malformed variants (contracts/a2a-order-mapping.md).
import { randomUUIDv7 } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { NEGOTIATION_EXTENSION_URI } from '../../src/shared/negotiation/contract.js';
import {
  buyerCaller,
  payloads,
  rpc,
  sendMessage,
  taskOf,
  type RpcResult,
  type Caller,
} from './a2a.js';
import type { Harness } from './harness.js';

/** The order extension identifier (D-047), written here independently of the production constant. */
export const ORDER_URI = 'urn:uuid:5d2ed703-906c-4841-916e-6f86b11c4296';
export const NEGOTIATION_URI = NEGOTIATION_EXTENSION_URI;
/** The exact header value every order request carries (a2a-order-mapping.md §2). */
export const ORDER_HEADER = `${NEGOTIATION_URI},${ORDER_URI}`;

export interface AgreedIds {
  readonly negotiationId: string;
  readonly taskId: string;
  readonly contextId: string;
  readonly unitPriceCents: number;
  readonly totalCents: number;
}

/**
 * Drives a real Feature 002 negotiation to AGREED at the harness Market Agent over A2A: a quote,
 * then acceptance of the round-0 offer. The Market Agent's own records are then a genuine
 * agreement. (Buyer-side agreements for client tests use the Personal Agent negotiator.)
 */
export async function agreedNegotiation(
  h: Harness,
  p: { productId: string; quantity: number; token?: Caller },
): Promise<AgreedIds> {
  const token = p.token ?? (await buyerCaller(h));
  const negotiationId = randomUUIDv7();
  const quote = taskOf(
    await rpc(h, token, sendMessage(payloads.quote(negotiationId, p.productId, p.quantity))),
  );
  if (quote.state !== 'TASK_STATE_INPUT_REQUIRED')
    throw new Error(`quote not offered: ${quote.state}`);
  const offerId = quote.payload['offerId'] as string;
  const accepted = taskOf(
    await rpc(
      h,
      token,
      sendMessage(payloads.accept(negotiationId, offerId), {
        taskId: quote.id,
        contextId: quote.contextId,
      }),
    ),
  );
  if (accepted.state !== 'TASK_STATE_COMPLETED' || accepted.payload['outcome'] !== 'AGREED') {
    throw new Error(`not agreed: ${accepted.state} ${String(accepted.payload['outcome'])}`);
  }
  const terms = accepted.payload['agreedTerms'] as {
    unitPrice: { amountCents: number };
    totalPrice: { amountCents: number };
  };
  return {
    negotiationId,
    taskId: quote.id,
    contextId: quote.contextId,
    unitPriceCents: terms.unitPrice.amountCents,
    totalCents: terms.totalPrice.amountCents,
  };
}

export type OrderType = 'PLACE_ORDER' | 'CANCEL_ORDER' | 'GET_ORDER';

export interface OrderMessageOptions {
  readonly messageId?: string;
  readonly orderId?: string;
  /** Overrides; `null` omits the field entirely. */
  readonly contextId?: string | null;
  readonly referenceTaskIds?: readonly string[] | null;
  readonly taskId?: string;
  readonly extensions?: readonly string[] | null;
  /** Extra payload fields (for example forbidden commercial terms). */
  readonly extra?: Record<string, unknown>;
  /** Replaces the whole data payload. */
  readonly data?: unknown;
}

let counter = 0;

/** A raw JSON-RPC SendMessage body for an order operation. */
export function orderMessage(
  type: OrderType,
  ids: { negotiationId: string; taskId: string; contextId: string },
  o: OrderMessageOptions = {},
): Record<string, unknown> {
  const data = o.data ?? {
    contract: 'aen.order',
    version: '1.0',
    type,
    negotiationId: ids.negotiationId,
    truthLabel: 'LIVE',
    ...(o.orderId !== undefined ? { orderId: o.orderId } : {}),
    ...o.extra,
  };
  const message: Record<string, unknown> = {
    role: 'ROLE_USER',
    messageId: o.messageId ?? randomUUIDv7(),
    parts: [{ mediaType: 'application/json', data }],
  };
  if (o.taskId !== undefined) message['taskId'] = o.taskId;
  const contextId = o.contextId === undefined ? ids.contextId : o.contextId;
  if (contextId !== null) message['contextId'] = contextId;
  const refs = o.referenceTaskIds === undefined ? [ids.taskId] : o.referenceTaskIds;
  if (refs !== null) message['referenceTaskIds'] = refs;
  const extensions = o.extensions === undefined ? [ORDER_URI] : o.extensions;
  if (extensions !== null) message['extensions'] = extensions;
  return {
    jsonrpc: '2.0',
    id: `order-rpc-${++counter}`,
    method: 'SendMessage',
    params: { message, configuration: { acceptedOutputModes: ['application/json'] } },
  };
}

/**
 * Sends an order request to the harness Market Agent. By default both activation mechanisms are
 * present: the header carries `ORDER_HEADER`. Pass `a2aExtensions` (or `undefined` explicitly via
 * `omitExtensionsHeader`) to test other header values.
 */
export function sendOrder(
  h: Harness,
  token: Caller,
  body: unknown,
  opts: { a2aExtensions?: string; omitExtensionsHeader?: boolean } = {},
): Promise<RpcResult> {
  return rpc(h, token, body, {
    'a2a-extensions':
      opts.omitExtensionsHeader === true ? undefined : (opts.a2aExtensions ?? ORDER_HEADER),
  });
}

/** Current stock of a product, read through the owner catalog interface (removed products included). */
export async function stockOf(h: Harness, productId: string): Promise<number> {
  const res = await fetch(
    `http://localhost:${h.market.port}/owner/v1/catalog/products?includeRemoved=true`,
    { headers: { authorization: await h.ownerCredential(h.market.ownerSubject) } },
  );
  if (res.status !== 200) throw new Error(`catalog list failed: ${res.status}`);
  const body = (await res.json()) as { data: { productId: string; stockQuantity: number }[] };
  const p = body.data.find((x) => x.productId === productId);
  if (p === undefined) throw new Error(`no product ${productId}`);
  return p.stockQuantity;
}

/** Row count of a table in a store (market by default). */
export const rows = (h: Harness, table: string): number =>
  (h.market.runtime.store.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number })
    .c;

/**
 * Activates a second, client-only buyer through the real Feature 001 path (its card is served on a
 * loopback fixture) and returns its agent ID and a close function. Same approach as the Feature 002
 * task-access test.
 */
export async function activateSecondBuyer(
  h: Harness,
  ownerSubject = 'other-buyer-owner',
): Promise<{ agentId: string; ownerSubject: string; close: () => Promise<void> }> {
  const { buildCard } = await import('@aen/registry/test-support/agentFixtures');
  const http = await import('node:http');
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const origin = `http://localhost:${port}`;
  const body = JSON.stringify(
    buildCard(origin, { skills: [] }, [{ url: `${origin}/a2a/jsonrpc` }]),
  );
  server.on('request', (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
  const agentId = await h.activate(origin, ownerSubject);
  return {
    agentId,
    ownerSubject,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

/** Reads an RPC error's code and ErrorInfo reason/domain. */
export function errorOf(r: RpcResult): {
  code: number;
  reason: string | null;
  domain: string | null;
} {
  const e = r.json['error'] as
    { code: number; data?: { reason: string; domain: string }[] } | undefined;
  if (e === undefined) throw new Error(`expected an error: ${r.text}`);
  return { code: e.code, reason: e.data?.[0]?.reason ?? null, domain: e.data?.[0]?.domain ?? null };
}

/** Counts of every table an order request could write to (market store). */
export function orderStateSnapshot(h: Harness): Record<string, number | string> {
  const db = h.market.runtime.store.db;
  const c = (t: string) => (db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as { c: number }).c;
  return {
    processed_message: c('processed_message'),
    order_task: c('order_task'),
    market_order: c('market_order'),
    agent_event_order: (
      db
        .prepare(
          `SELECT COUNT(*) AS c FROM agent_event WHERE order_id IS NOT NULL
             OR event_type IN ('ORDER_PLACED','ORDER_REFUSED','STOCK_CHECKED','STOCK_DECREMENTED',
               'ORDER_CANCELED','STOCK_RESTORED','ORDER_STATUS_REPORTED')`,
        )
        .get() as { c: number }
    ).c,
    catalog: JSON.stringify(
      db
        .prepare(
          'SELECT product_id, stock_quantity, removed_at FROM catalog_product ORDER BY product_id',
        )
        .all(),
    ),
  };
}

export interface A2AInterruption {
  /** Bodies of the A2A POSTs that reached the Market Agent and were dropped without an answer. */
  readonly dropped: string[];
  /** Re-attaches the Market Agent's own request handling (the seller is back). */
  restore(): void;
}

/**
 * Feature 003 US5 (T052): makes the harness Market Agent's A2A endpoint unavailable while its Agent
 * Card stays served: every POST to /a2a/jsonrpc has its connection reset before any processing, so
 * the buyer gets no answer (as with a seller stopped between the card check and the send). Nothing
 * reaches the Market Agent's handler or store. `restore()` re-attaches the original handler.
 */
export function interruptMarketA2A(h: Harness): A2AInterruption {
  const server = h.market.runtime.app.server;
  const original = server.listeners('request') as ((...args: unknown[]) => void)[];
  const dropped: string[] = [];
  server.removeAllListeners('request');
  server.on('request', (req: IncomingMessage, res: unknown) => {
    if (req.method === 'POST' && req.url === '/a2a/jsonrpc') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        dropped.push(body);
        req.socket.destroy();
      });
      return;
    }
    for (const l of original) l.call(server, req, res);
  });
  return {
    dropped,
    restore() {
      server.removeAllListeners('request');
      for (const l of original) server.on('request', l);
    },
  };
}
