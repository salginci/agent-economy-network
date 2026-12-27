// SPDX-License-Identifier: Apache-2.0
// Owner order listing (Feature 003 T057; FR-018, FR-019, OD-2; R-9;
// contracts/market-agent-owner-orders.openapi.yaml). Read-only. Authority is the Feature 002 owner
// check shared with the catalog routes: the caller's credential is verified with the Registry
// against this Market Agent; no caller-supplied owner identifier is accepted; failures are uniform
// (401, 404, 503). The query is validated after authentication (400). The Registry call completes
// before the store is read. There is no seller cancellation route (OD-2): only GET is registered.
import type { FastifyInstance } from 'fastify';
import { ORDER_NOTICE } from '../../shared/order/contract.js';
import type { OrderStatus } from '../../shared/order/contract.js';
import type { RegistryClient } from '../../shared/registryClient.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import { authorizeOwner, problem } from '../catalog/routes.js';
import { listOrders, type OrderRow } from './repository.js';

export const ORDERS_PATH = '/owner/v1/orders';
const STATUSES: readonly OrderStatus[] = ['PLACED', 'CANCELED'];

/** The contract's Order: the authoritative record, with owner-interface cents fields. */
function ownerView(o: OrderRow): Record<string, unknown> {
  return {
    orderId: o.order_id,
    negotiationId: o.negotiation_id,
    buyerAgentId: o.buyer_agent_id,
    productId: o.product_id,
    productName: o.product_name,
    unit: o.unit,
    quantity: o.quantity,
    unitPriceCents: o.unit_price_cents,
    totalCents: o.total_cents,
    currency: o.currency,
    status: o.status,
    agreedAt: o.agreed_at,
    placedAt: o.placed_at,
    ...(o.canceled_at !== null ? { canceledAt: o.canceled_at } : {}),
  };
}

/** The optional `status` filter; null when the query is invalid (unknown key, value or repeat). */
function parseQuery(query: unknown): { status?: OrderStatus } | null {
  if (query === null || typeof query !== 'object') return {};
  const q = query as Record<string, unknown>;
  if (Object.keys(q).some((k) => k !== 'status')) return null;
  const status = q['status'];
  if (status === undefined) return {};
  if (typeof status !== 'string' || !(STATUSES as readonly string[]).includes(status)) return null;
  return { status: status as OrderStatus };
}

export function registerOrderRoutes(
  app: FastifyInstance,
  deps: { store: AgentStore; registry: RegistryClient; marketAgentId: string },
): void {
  app.get(ORDERS_PATH, async (request, reply) => {
    if (!(await authorizeOwner(deps, request.headers.authorization, reply))) return reply;
    const query = parseQuery(request.query);
    if (query === null) return problem(reply, 'VALIDATION_FAILED');
    return reply.type('application/json').send({
      data: listOrders(deps.store.db, query.status).map(ownerView),
      notice: ORDER_NOTICE,
    });
  });
}
