// Feature 003 test support: a loopback Market Agent double, activated through the real Feature 001
// path, whose card and order responses are controlled per test. Used to exercise the buyer's
// response validation and dispute handling, which a correct Market Agent never triggers.
// Test-only data: nothing here is presented as a real catalog or agreement.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUIDv7 } from 'node:crypto';
import { buildCard } from '@aen/registry/test-support/agentFixtures';
import { buildOrderAgentMessage } from '../../src/shared/a2a/messages.js';
import { ORDER_NOTICE } from '../../src/shared/order/contract.js';
import type { AgentStore } from '../../src/shared/store/sqlite.js';
import type { Harness } from './harness.js';
import { NEGOTIATION_URI, ORDER_URI } from './order.js';

export interface InboundRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

interface OrderRequestView {
  readonly rpcId: string;
  readonly contextId: string;
  readonly referenceTaskIds: string[];
  readonly data: { type: string; negotiationId: string };
}

/** What the double answers to an order POST: a full JSON-RPC response body (object). */
export type Responder = (req: OrderRequestView, sellerAgentId: string) => Record<string, unknown>;

/** A contract-valid PLACED response with the given terms (defaults: the buyer's test agreement). */
export function placedResponder(
  terms: {
    productId?: string;
    productName?: string;
    unit?: string;
    quantity?: number;
    unitPriceCents?: number;
    extensions?: readonly string[] | null;
    /** Feature 003 US5 (T051): the reported result; NO_ORDER carries no order. Default PLACED. */
    result?: 'PLACED' | 'FOUND' | 'NO_ORDER' | 'CANCELED' | 'ALREADY_CANCELED';
    /** Feature 003 US7 (T061): the reported order status. Default PLACED, or CANCELED for a cancel result. */
    status?: 'PLACED' | 'CANCELED';
    /** A fixed order ID, so repeated answers report the same order. Default: a new ID each time. */
    orderId?: string;
  } = {},
): Responder {
  return (req, sellerAgentId) => {
    const taskId = randomUUIDv7();
    const quantity = terms.quantity ?? 1;
    const unit = terms.unitPriceCents ?? 450;
    const now = new Date().toISOString();
    const result = terms.result ?? 'PLACED';
    const status =
      terms.status ??
      (result === 'CANCELED' || result === 'ALREADY_CANCELED' ? 'CANCELED' : 'PLACED');
    const message = buildOrderAgentMessage(
      {
        contract: 'aen.order',
        version: '1.0',
        type: 'ORDER_RESPONSE',
        negotiationId: req.data.negotiationId,
        truthLabel: 'LIVE',
        inResponseTo: req.data.type,
        result,
        ...(result === 'NO_ORDER'
          ? {}
          : {
              order: {
                orderId: terms.orderId ?? randomUUIDv7(),
                negotiationId: req.data.negotiationId,
                buyerAgentId: randomUUIDv7(),
                sellerAgentId,
                productId: terms.productId ?? 'dbl-item',
                productName: terms.productName ?? 'Double item',
                unit: terms.unit ?? 'each',
                quantity,
                unitPrice: { currency: 'USD', amountCents: unit },
                totalPrice: { currency: 'USD', amountCents: unit * quantity },
                status,
                agreedAt: now,
                placedAt: now,
                ...(status === 'CANCELED' ? { canceledAt: now } : {}),
              },
            }),
        orderWindowEndsAt: new Date(Date.now() + 86_400_000).toISOString(),
        respondedAt: now,
        notice: ORDER_NOTICE,
      },
      {
        messageId: randomUUIDv7(),
        taskId,
        contextId: req.contextId,
        referenceTaskIds: req.referenceTaskIds,
      },
    ) as unknown as Record<string, unknown>;
    if (terms.extensions === null) delete message['extensions'];
    else if (terms.extensions !== undefined) message['extensions'] = [...terms.extensions];
    return {
      jsonrpc: '2.0',
      id: req.rpcId,
      result: {
        task: {
          id: taskId,
          contextId: req.contextId,
          status: { state: 'TASK_STATE_COMPLETED', timestamp: now, message },
        },
      },
    };
  };
}

export interface SellerDouble {
  readonly agentId: string;
  readonly origin: string;
  readonly inbound: InboundRequest[];
  respond: Responder;
  /** When set, every POST /a2a/jsonrpc is answered with this HTTP status and no JSON-RPC body. */
  httpStatus?: number;
  /** Inserts the buyer's AGREED negotiation with this double (and its agreed offer) into `store`. */
  agreement(
    store: AgentStore,
    terms?: { productId?: string; quantity?: number; unitPriceCents?: number },
  ): string;
  close(): Promise<void>;
}

export async function startSellerDouble(
  h: Harness,
  ownerSubject = 'double-seller-owner',
): Promise<SellerDouble> {
  const inbound: InboundRequest[] = [];
  const server = http.createServer();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  const card = {
    ...(buildCard(origin, { skills: [] }, [{ url: `${origin}/a2a/jsonrpc` }]) as Record<
      string,
      unknown
    >),
    capabilities: {
      streaming: false,
      pushNotifications: false,
      extensions: [
        { uri: NEGOTIATION_URI, description: 'negotiation', required: true },
        { uri: ORDER_URI, description: 'order', required: false },
      ],
    },
  };
  let agentId = '';
  const double: SellerDouble = {
    get agentId() {
      return agentId;
    },
    origin,
    inbound,
    respond: placedResponder(),
    agreement(store, terms = {}) {
      const id = randomUUIDv7();
      const offerId = randomUUIDv7();
      const quantity = terms.quantity ?? 1;
      const unit = terms.unitPriceCents ?? 450;
      const productId = terms.productId ?? 'dbl-item';
      const now = new Date().toISOString();
      store.transaction((db) => {
        db.prepare(
          `INSERT INTO negotiation (negotiation_id, seller_agent_id, endpoint_url, seller_ownership_truth_label,
             task_id, context_id, product_id, quantity, state, task_state, buyer_rounds_used, created_at, updated_at)
           VALUES (?, ?, ?, 'SIMULATED', ?, ?, ?, ?, 'OFFERED', 'TASK_STATE_INPUT_REQUIRED', 0, ?, ?)`,
        ).run(
          id,
          agentId,
          `${origin}/a2a/jsonrpc`,
          randomUUIDv7(),
          randomUUIDv7(),
          productId,
          quantity,
          now,
          now,
        );
        db.prepare(
          `INSERT INTO offer (negotiation_id, offer_id, kind, round, product_id, product_name, unit, quantity,
             unit_price_cents, total_cents, issued_at, expires_at)
           VALUES (?, ?, 'OFFER', 0, ?, 'Double item', 'each', ?, ?, ?, ?, ?)`,
        ).run(id, offerId, productId, quantity, unit, unit * quantity, now, now);
        db.prepare(
          `UPDATE negotiation SET state = 'AGREED', outcome = 'AGREED', task_state = 'TASK_STATE_COMPLETED',
             current_offer_id = ?, agreed_unit_price_cents = ?, agreed_total_cents = ?, outcome_observed_by = 'BOTH',
             updated_at = ? WHERE negotiation_id = ?`,
        ).run(offerId, unit, unit * quantity, now, id);
      });
      return id;
    },
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
  server.on('request', (req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      inbound.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      if (req.url === '/.well-known/agent-card.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(card));
        return;
      }
      if (req.method === 'POST' && req.url === '/a2a/jsonrpc') {
        const parsed = JSON.parse(body) as {
          id: string;
          params: {
            message: {
              contextId: string;
              referenceTaskIds: string[];
              parts: { data: OrderRequestView['data'] }[];
            };
          };
        };
        const m = parsed.params.message;
        const view: OrderRequestView = {
          rpcId: parsed.id,
          contextId: m.contextId,
          referenceTaskIds: m.referenceTaskIds,
          data: m.parts[0]?.data ?? { type: '', negotiationId: '' },
        };
        if (double.httpStatus !== undefined) {
          res.writeHead(double.httpStatus, { 'content-type': 'application/json' });
          res.end('{}');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(double.respond(view, agentId)));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  agentId = await h.activate(origin, ownerSubject);
  return double;
}

/** Feature 003 US7 (T061): a JSON-RPC error answer (for example the uniform -32001 ORDER_NOT_FOUND). */
export function errorResponder(code: number, reason: string): Responder {
  return (req) => ({
    jsonrpc: '2.0',
    id: req.rpcId,
    error: {
      code,
      message: 'refused',
      data: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason, domain: 'aen.order' }],
    },
  });
}
