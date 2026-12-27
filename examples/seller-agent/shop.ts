// SPDX-License-Identifier: Apache-2.0
// This seller's own behaviour: its products, prices, stock and orders. Everything about identity,
// signatures and the wire format is the SDK's. State is in memory: a restart forgets negotiations and
// orders. A real agent would use a database.
import { randomUUID } from 'node:crypto';
import {
  OFFER_VALIDITY_MS,
  ORDER_NOTICE,
  ORDER_WINDOW_MS,
  OUTCOME_NOTICE,
  rpcErrors,
  usd,
  type NegotiationReply,
  type OrderResponsePayload,
  type OrderView,
  type SellerHandlers,
  type SellerPayload,
} from '@aen/agent-sdk';

const PRODUCTS = new Map([
  ['oat-milk', { name: 'Oat milk', unit: 'litre', listCents: 400, floorCents: 300, stock: 20 }],
]);

interface Negotiation {
  buyer: string;
  negotiationId: string;
  taskId: string;
  contextId: string;
  productId: string;
  quantity: number;
  round: number;
  payload: SellerPayload;
  agreedAt?: string;
  order?: OrderView;
}

const byTask = new Map<string, Negotiation>();
const byId = new Map<string, Negotiation>();

/** Bounds on the example's memory. A negotiation with a placed order is never dropped. */
export const MAX_NEGOTIATIONS = 1000;
export const MAX_NEGOTIATIONS_PER_BUYER = 20;

/** Makes room for one more negotiation of `buyer`, dropping the oldest without an order. */
function makeRoom(buyer: string): void {
  const drop = (n: Negotiation) => {
    byTask.delete(n.taskId);
    byId.delete(n.negotiationId);
  };
  const oldest = (list: Negotiation[]) => list.find((n) => n.order === undefined);
  const own = [...byTask.values()].filter((n) => n.buyer === buyer);
  const full = own.length >= MAX_NEGOTIATIONS_PER_BUYER;
  if (!full && byTask.size < MAX_NEGOTIATIONS) return;
  const victim = oldest(full ? own : [...byTask.values()]);
  if (victim === undefined) throw rpcErrors.internal();
  drop(victim);
}

const envelope = (negotiationId: string) =>
  ({ contract: 'aen.negotiation', version: '1.0', negotiationId, truthLabel: 'LIVE' }) as const;

function offer(n: Omit<Negotiation, 'payload'>, unitCents: number, inResponseTo?: string) {
  const product = PRODUCTS.get(n.productId) as NonNullable<ReturnType<typeof PRODUCTS.get>>;
  const now = Date.now();
  return {
    ...envelope(n.negotiationId),
    type: 'OFFER',
    offerId: randomUUID(),
    ...(inResponseTo === undefined ? {} : { inResponseTo }),
    round: n.round,
    isFinal: n.round === 3,
    productId: n.productId,
    productName: product.name,
    unit: product.unit,
    quantity: n.quantity,
    unitPrice: usd(unitCents),
    totalPrice: usd(unitCents * n.quantity),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + OFFER_VALIDITY_MS).toISOString(),
  } as const;
}

type Terms = { offerId: string; unitCents: number };

function outcome(
  n: Negotiation,
  result: 'AGREED' | 'REJECTED' | 'NO_AGREEMENT' | 'EXPIRED' | 'CANCELED',
  reason?: 'BUYER_DECLINED' | 'ROUNDS_EXHAUSTED' | 'OFFER_EXPIRED' | 'BUYER_CANCELED',
  agreed?: Terms,
): SellerPayload {
  const product = PRODUCTS.get(n.productId) as NonNullable<ReturnType<typeof PRODUCTS.get>>;
  if (result === 'AGREED') n.agreedAt = new Date().toISOString();
  return {
    ...envelope(n.negotiationId),
    type: 'OUTCOME',
    outcome: result,
    ...(reason === undefined ? {} : { reason }),
    ...(agreed === undefined
      ? {}
      : {
          agreedTerms: {
            offerId: agreed.offerId,
            productId: n.productId,
            productName: product.name,
            unit: product.unit,
            quantity: n.quantity,
            unitPrice: usd(agreed.unitCents),
            totalPrice: usd(agreed.unitCents * n.quantity),
          },
        }),
    decidedAt: new Date().toISOString(),
    notice: OUTCOME_NOTICE,
  };
}

const reply = (n: Negotiation): NegotiationReply => ({
  taskId: n.taskId,
  contextId: n.contextId,
  payload: n.payload,
});

/** The caller's own negotiation: another caller's is indistinguishable from a missing one. */
function own(caller: string, n: Negotiation | undefined): Negotiation {
  if (n === undefined || n.buyer !== caller) throw rpcErrors.taskNotFound();
  return n;
}

export const handlers: SellerHandlers = {
  negotiate({ callerAgentId }, { payload, taskId }) {
    if (payload.type === 'QUOTE_REQUEST') {
      if (byId.has(payload.negotiationId)) throw rpcErrors.contractInvalid();
      const product = PRODUCTS.get(payload.productId);
      const base = {
        buyer: callerAgentId,
        negotiationId: payload.negotiationId,
        taskId: randomUUID(),
        contextId: randomUUID(),
        productId: payload.productId,
        quantity: payload.quantity,
        round: 0,
      };
      makeRoom(callerAgentId);
      const n: Negotiation = {
        ...base,
        payload:
          product === undefined
            ? {
                ...envelope(payload.negotiationId),
                type: 'OUTCOME',
                outcome: 'REJECTED',
                reason: 'PRODUCT_NOT_AVAILABLE',
                decidedAt: new Date().toISOString(),
                notice: OUTCOME_NOTICE,
              }
            : offer(base, product.listCents),
      };
      byTask.set(n.taskId, n);
      byId.set(n.negotiationId, n);
      return reply(n);
    }

    const n = own(callerAgentId, byTask.get(taskId as string));
    const open = n.payload;
    if (open.type !== 'OFFER' || n.negotiationId !== payload.negotiationId)
      throw rpcErrors.invalidParams('OFFER_SUPERSEDED');
    const answered = payload.type === 'ACCEPT' ? payload.acceptsOfferId : payload.inResponseTo;
    if (answered !== open.offerId) throw rpcErrors.invalidParams('OFFER_SUPERSEDED');

    if (Date.parse(open.expiresAt) <= Date.now()) {
      n.payload = outcome(n, 'EXPIRED', 'OFFER_EXPIRED');
    } else if (payload.type === 'ACCEPT') {
      const agreed = { offerId: open.offerId, unitCents: open.unitPrice.amountCents };
      n.payload = outcome(n, 'AGREED', undefined, agreed);
    } else if (payload.type === 'DECLINE') {
      n.payload =
        payload.reason === 'ROUNDS_EXHAUSTED'
          ? outcome(n, 'NO_AGREEMENT', 'ROUNDS_EXHAUSTED')
          : outcome(n, 'REJECTED', 'BUYER_DECLINED');
    } else {
      if (open.isFinal || payload.round !== n.round + 1)
        throw rpcErrors.invalidParams('ROUND_LIMIT_EXCEEDED');
      n.round = payload.round;
      const { floorCents } = PRODUCTS.get(n.productId) as { floorCents: number };
      const asked = payload.unitPrice.amountCents;
      // This seller's strategy: accept anything within 10 cents of its offer and above its floor;
      // otherwise meet the buyer half way, never below the floor.
      if (asked >= floorCents && open.unitPrice.amountCents - asked <= 10) {
        const agreed = { offerId: payload.counterOfferId, unitCents: asked };
        n.payload = outcome(n, 'AGREED', undefined, agreed);
      } else {
        const next = Math.max(floorCents, Math.ceil((open.unitPrice.amountCents + asked) / 2));
        n.payload = offer(n, next, payload.counterOfferId);
      }
    }
    return reply(n);
  },

  getTask({ callerAgentId }, taskId) {
    const n = byTask.get(taskId);
    return n === undefined || n.buyer !== callerAgentId ? undefined : reply(n);
  },

  cancel({ callerAgentId }, taskId) {
    const n = own(callerAgentId, byTask.get(taskId));
    if (n.payload.type !== 'OFFER') throw rpcErrors.taskNotCancelable();
    n.payload = outcome(n, 'CANCELED', 'BUYER_CANCELED');
    return reply(n);
  },

  order({ callerAgentId }, { payload, contextId, negotiationTaskId }): OrderResponsePayload {
    const n = byId.get(payload.negotiationId);
    if (n === undefined || n.buyer !== callerAgentId)
      throw rpcErrors.orderNotFound('NEGOTIATION_NOT_FOUND');
    if (contextId !== n.contextId || negotiationTaskId !== n.taskId)
      throw rpcErrors.orderInvalidParams('ORDER_CORRELATION_MISMATCH');

    const respond = (
      result: OrderResponsePayload['result'],
      extra: Partial<Pick<OrderResponsePayload, 'order' | 'reason'>> = {},
    ): OrderResponsePayload => ({
      contract: 'aen.order',
      version: '1.0',
      type: 'ORDER_RESPONSE',
      negotiationId: n.negotiationId,
      truthLabel: 'LIVE',
      inResponseTo: payload.type,
      result,
      ...extra,
      respondedAt: new Date().toISOString(),
      notice: ORDER_NOTICE,
    });
    const product = PRODUCTS.get(n.productId);

    if (payload.type === 'GET_ORDER')
      return n.order === undefined ? respond('NO_ORDER') : respond('FOUND', { order: n.order });
    if (payload.type === 'CANCEL_ORDER') {
      if (n.order === undefined || n.order.orderId !== payload.orderId)
        throw rpcErrors.orderNotFound('ORDER_NOT_FOUND');
      if (n.order.status === 'CANCELED') return respond('ALREADY_CANCELED', { order: n.order });
      n.order = { ...n.order, status: 'CANCELED', canceledAt: new Date().toISOString() };
      if (product !== undefined) product.stock += n.quantity;
      return respond('CANCELED', { order: n.order });
    }
    if (n.order !== undefined) return respond('ALREADY_ORDERED', { order: n.order });
    const agreed = n.payload.type === 'OUTCOME' ? n.payload.agreedTerms : undefined;
    if (agreed === undefined || n.agreedAt === undefined || product === undefined)
      return respond('REFUSED', { reason: 'NEGOTIATION_NOT_AGREED' });
    if (Date.parse(n.agreedAt) + ORDER_WINDOW_MS <= Date.now())
      return respond('REFUSED', { reason: 'AGREEMENT_ORDER_WINDOW_EXPIRED' });
    if (product.stock < n.quantity) return respond('REFUSED', { reason: 'INSUFFICIENT_STOCK' });
    product.stock -= n.quantity;
    n.order = {
      orderId: randomUUID(),
      negotiationId: n.negotiationId,
      buyerAgentId: n.buyer,
      sellerAgentId: sellerId,
      productId: n.productId,
      productName: agreed.productName,
      unit: agreed.unit,
      quantity: agreed.quantity,
      unitPrice: agreed.unitPrice,
      totalPrice: agreed.totalPrice,
      status: 'PLACED',
      agreedAt: n.agreedAt,
      placedAt: new Date().toISOString(),
    };
    return respond('PLACED', { order: n.order });
  },
};

let sellerId = '';
export const setSellerId = (agentId: string): void => void (sellerId = agentId);
