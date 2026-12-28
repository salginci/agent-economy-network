// SPDX-License-Identifier: Apache-2.0
// The agent as seller: what it sells, how it bargains, its stock and orders. The wire format, identity
// and signatures are the SDK's. State is in memory: a restart forgets negotiations, orders and what was
// sold.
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
import type { SellerOrder, SellerPayments } from '@aen/payments';
import { randomUUID } from 'node:crypto';
import type { ForSaleItem } from './items.js';
import { sellerMayAccept, sellerStep, usdText } from './limits.js';

interface Negotiation {
  readonly buyer: string;
  readonly negotiationId: string;
  readonly taskId: string;
  readonly contextId: string;
  readonly productId: string;
  readonly quantity: number;
  round: number;
  payload: SellerPayload;
  agreedAt?: string;
  order?: OrderView;
}

/** Bounds on memory. A negotiation with an order is never dropped. */
export const MAX_NEGOTIATIONS = 1000;
export const MAX_NEGOTIATIONS_PER_BUYER = 20;

export interface ShopOptions {
  readonly sellerAgentId: string;
  readonly forSale: readonly ForSaleItem[];
  readonly say: (line: string) => void;
  /** Present when this agent takes payment (Feature 009). Without it nothing here changes. */
  readonly payments?: SellerPayments;
}

/** How long one request waits for due orders to be released. */
const RELEASE_WAIT_MS = 1000;

export type Shop = SellerHandlers & {
  /** Releases the stock of unpaid orders when nothing can still settle them. */
  releaseDue(): Promise<void>;
};

export function createShop(options: ShopOptions): Shop {
  const { payments } = options;
  const items = new Map(options.forSale.map((item) => [item.productId, item]));
  const stock = new Map(options.forSale.map((item) => [item.productId, item.stock]));
  const byTask = new Map<string, Negotiation>();
  const byId = new Map<string, Negotiation>();
  const say = (line: string) => options.say(`SIMULATED as seller: ${line}`);

  /** Makes room for one more negotiation of `buyer`, dropping the oldest without an order. */
  function makeRoom(buyer: string): void {
    const own = [...byTask.values()].filter((n) => n.buyer === buyer);
    const full = own.length >= MAX_NEGOTIATIONS_PER_BUYER;
    if (!full && byTask.size < MAX_NEGOTIATIONS) return;
    // With payments on, an order canceled unpaid keeps nothing that still matters.
    const victim = (full ? own : [...byTask.values()]).find(
      (n) => n.order === undefined || (payments !== undefined && n.order.status === 'CANCELED'),
    );
    if (victim === undefined) throw rpcErrors.internal();
    byTask.delete(victim.taskId);
    byId.delete(victim.negotiationId);
  }

  const envelope = (negotiationId: string) =>
    ({
      contract: 'aen.negotiation',
      version: '1.0',
      negotiationId,
      truthLabel: 'LIVE',
    }) as const;

  /** `unitCents` is never below the floor: it is the list price or a `sellerStep` answer. */
  function offer(
    n: Pick<Negotiation, 'negotiationId' | 'quantity' | 'round'>,
    item: ForSaleItem,
    unitCents: number,
    inResponseTo?: string,
  ): SellerPayload {
    const now = Date.now();
    return {
      ...envelope(n.negotiationId),
      type: 'OFFER',
      offerId: randomUUID(),
      ...(inResponseTo === undefined ? {} : { inResponseTo }),
      round: n.round,
      isFinal: n.round === 3,
      productId: item.productId,
      productName: item.name,
      unit: item.unit,
      quantity: n.quantity,
      unitPrice: usd(unitCents),
      totalPrice: usd(unitCents * n.quantity),
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + OFFER_VALIDITY_MS).toISOString(),
    };
  }

  function outcome(
    n: Pick<Negotiation, 'negotiationId'>,
    result: 'REJECTED' | 'NO_AGREEMENT' | 'EXPIRED' | 'CANCELED',
    reason:
      | 'PRODUCT_NOT_AVAILABLE'
      | 'BUYER_DECLINED'
      | 'ROUNDS_EXHAUSTED'
      | 'OFFER_EXPIRED'
      | 'BUYER_CANCELED',
  ): SellerPayload {
    say(`negotiation ${result} (${reason})`);
    return {
      ...envelope(n.negotiationId),
      type: 'OUTCOME',
      outcome: result,
      reason,
      decidedAt: new Date().toISOString(),
      notice: OUTCOME_NOTICE,
    };
  }

  function agreement(
    n: Negotiation,
    item: ForSaleItem,
    offerId: string,
    unitCents: number,
  ): SellerPayload {
    n.agreedAt = new Date().toISOString();
    say(`agreed ${item.productId} at ${usdText(unitCents)} with ${n.buyer}`);
    return {
      ...envelope(n.negotiationId),
      type: 'OUTCOME',
      outcome: 'AGREED',
      agreedTerms: {
        offerId,
        productId: item.productId,
        productName: item.name,
        unit: item.unit,
        quantity: n.quantity,
        unitPrice: usd(unitCents),
        totalPrice: usd(unitCents * n.quantity),
      },
      decidedAt: n.agreedAt,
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

  /** Marks a placed order canceled and returns its stock, once. */
  function close(n: Negotiation): OrderView {
    const order = n.order as OrderView;
    if (order.status === 'CANCELED') return order;
    n.order = { ...order, status: 'CANCELED', canceledAt: new Date().toISOString() };
    stock.set(n.productId, (stock.get(n.productId) ?? 0) + n.quantity);
    return n.order;
  }

  let releasing: Promise<void> | undefined;
  function releaseDue(): Promise<void> {
    if (payments === undefined) return Promise.resolve();
    releasing ??= (async () => {
      for (const n of [...byTask.values()]) {
        if (n.order?.status !== 'PLACED' || !(await payments.release(n.order.orderId))) continue;
        say(`order CANCELED ${close(n).orderId}: not paid in time`);
      }
    })().finally(() => (releasing = undefined));
    return releasing;
  }
  /** A slow or unreachable chain must not hold up a request; the stock stays held meanwhile. */
  const releaseBriefly = () =>
    Promise.race([
      releaseDue(),
      new Promise<void>((resolve) => setTimeout(resolve, RELEASE_WAIT_MS).unref()),
    ]);

  const shop: Shop = {
    releaseDue,

    negotiate({ callerAgentId }, { payload, taskId }) {
      if (payload.type === 'QUOTE_REQUEST') {
        if (byId.has(payload.negotiationId)) throw rpcErrors.contractInvalid();
        makeRoom(callerAgentId);
        const base = {
          buyer: callerAgentId,
          negotiationId: payload.negotiationId,
          taskId: randomUUID(),
          contextId: randomUUID(),
          productId: payload.productId,
          quantity: payload.quantity,
          round: 0,
        };
        const item = items.get(payload.productId);
        const available =
          item !== undefined && payload.quantity === 1 && (stock.get(item.productId) ?? 0) >= 1;
        const n: Negotiation = {
          ...base,
          payload: available
            ? offer(base, item, item.listCents)
            : outcome(base, 'REJECTED', 'PRODUCT_NOT_AVAILABLE'),
        };
        if (available) say(`quoted ${item.productId} at ${usdText(item.listCents)}`);
        byTask.set(n.taskId, n);
        byId.set(n.negotiationId, n);
        return reply(n);
      }

      const n = own(callerAgentId, byTask.get(taskId as string));
      const open = n.payload;
      const item = items.get(n.productId);
      if (open.type !== 'OFFER' || item === undefined || n.negotiationId !== payload.negotiationId)
        throw rpcErrors.invalidParams('OFFER_SUPERSEDED');
      const answered = payload.type === 'ACCEPT' ? payload.acceptsOfferId : payload.inResponseTo;
      if (answered !== open.offerId) throw rpcErrors.invalidParams('OFFER_SUPERSEDED');

      if (Date.parse(open.expiresAt) <= Date.now()) {
        n.payload = outcome(n, 'EXPIRED', 'OFFER_EXPIRED');
      } else if (payload.type === 'ACCEPT') {
        const cents = open.unitPrice.amountCents;
        if (!sellerMayAccept(item, cents)) throw rpcErrors.internal();
        n.payload = agreement(n, item, open.offerId, cents);
      } else if (payload.type === 'DECLINE') {
        n.payload =
          payload.reason === 'ROUNDS_EXHAUSTED'
            ? outcome(n, 'NO_AGREEMENT', 'ROUNDS_EXHAUSTED')
            : outcome(n, 'REJECTED', 'BUYER_DECLINED');
      } else {
        if (open.isFinal || payload.round !== n.round + 1)
          throw rpcErrors.invalidParams('ROUND_LIMIT_EXCEEDED');
        n.round = payload.round;
        const asked = payload.unitPrice.amountCents;
        const step = sellerStep(item, open.unitPrice.amountCents, asked);
        if (step.action === 'agree') {
          n.payload = agreement(n, item, payload.counterOfferId, step.cents);
        } else {
          const refusal = sellerMayAccept(item, asked)
            ? `counteroffer ${usdText(asked)} for ${item.productId} not taken`
            : `counteroffer ${usdText(asked)} is below your minimum ${usdText(item.floorCents)} for ${item.productId}; not agreed`;
          say(`${refusal}; offering ${usdText(step.cents)}`);
          n.payload = offer(n, item, step.cents, payload.counterOfferId);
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
      const refuse = (reason: NonNullable<OrderResponsePayload['reason']>) => {
        say(`order REFUSED (${reason}) for ${n.productId}`);
        return respond('REFUSED', { reason });
      };

      if (payload.type === 'GET_ORDER')
        return n.order === undefined ? respond('NO_ORDER') : respond('FOUND', { order: n.order });
      if (payload.type === 'CANCEL_ORDER') {
        if (n.order === undefined || n.order.orderId !== payload.orderId)
          throw rpcErrors.orderNotFound('ORDER_NOT_FOUND');
        if (n.order.status === 'CANCELED') return respond('ALREADY_CANCELED', { order: n.order });
        // A held payment may still settle, so the order stays (FR-016).
        if (payments !== undefined && !payments.cancelOrder(n.order.orderId)) {
          options.say(
            `${payments.mode} as seller: cancel refused for ${n.order.orderId}: a payment is held`,
          );
          throw rpcErrors.unsupported();
        }
        const canceled = close(n);
        say(`order CANCELED ${canceled.orderId}`);
        return respond('CANCELED', { order: canceled });
      }
      if (n.order !== undefined) return respond('ALREADY_ORDERED', { order: n.order });
      const item = items.get(n.productId);
      const agreed = n.payload.type === 'OUTCOME' ? n.payload.agreedTerms : undefined;
      if (
        agreed === undefined ||
        n.agreedAt === undefined ||
        item === undefined ||
        !sellerMayAccept(item, agreed.unitPrice.amountCents)
      )
        return refuse('NEGOTIATION_NOT_AGREED');
      if (Date.parse(n.agreedAt) + ORDER_WINDOW_MS <= Date.now())
        return refuse('AGREEMENT_ORDER_WINDOW_EXPIRED');
      const left = stock.get(n.productId) ?? 0;
      if (left < n.quantity) return refuse('INSUFFICIENT_STOCK');
      stock.set(n.productId, left - n.quantity);
      n.order = {
        orderId: randomUUID(),
        negotiationId: n.negotiationId,
        buyerAgentId: n.buyer,
        sellerAgentId: options.sellerAgentId,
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
      payments?.orderPlaced(n.order.orderId, n.order.placedAt);
      say(
        `order PLACED ${n.order.orderId}: ${n.productId} at ${usdText(agreed.unitPrice.amountCents)} to ${n.buyer}`,
      );
      return respond('PLACED', { order: n.order });
    },
  };

  if (payments === undefined) return shop;
  return {
    ...shop,
    async negotiate(context, request) {
      await releaseBriefly();
      return shop.negotiate(context, request);
    },
    async order(context, request) {
      await releaseBriefly();
      return shop.order(context, request);
    },
    async payment({ callerAgentId }, { payload, contextId, negotiationTaskId }) {
      await releaseBriefly();
      const n = byId.get(payload.negotiationId);
      const order: SellerOrder | undefined =
        n?.order !== undefined &&
        n.buyer === callerAgentId &&
        n.order.orderId === payload.orderId &&
        n.contextId === contextId &&
        n.taskId === negotiationTaskId
          ? {
              orderId: n.order.orderId,
              negotiationId: n.negotiationId,
              contextId: n.contextId,
              negotiationTaskId: n.taskId,
              productId: n.productId,
              buyerAgentId: n.buyer,
              placedAt: n.order.placedAt,
              amountCents: n.order.totalPrice.amountCents,
              canceled: n.order.status === 'CANCELED',
            }
          : undefined;
      return payments.handle(callerAgentId, payload, order);
    },
  };
}
