// SPDX-License-Identifier: Apache-2.0
// Market Agent order engine (Feature 003; D-048, D-049, D-050; data-model.md §4).
// Called by the A2A handler inside one BEGIN IMMEDIATE transaction that also performs the
// duplicate-message check and stores the response, so the order record, the stock change, the events
// and the duplicate-message response commit together or not at all. Every function is synchronous,
// deterministic (no model output, FR-010) and makes no network call. A thrown RpcError leaves the
// state unchanged (the transaction rolls back).
//
// Placement (T032, US1): the order's terms come only from this agent's persisted AGREED negotiation
// and its agreed offer (FR-006); the request carries none (FR-002). Check sequence (data-model §4):
//   1 the negotiation exists for the caller (uniform -32001 NEGOTIATION_NOT_FOUND)
//   2 correlation: contextId and referenceTaskIds belong to it (-32602 ORDER_CORRELATION_MISMATCH)
//   3 AGREED (REFUSED NEGOTIATION_NOT_AGREED)
//   4 the 24-hour window: allowed only while the Market store clock is strictly before agreedAt + 24 h
//     (REFUSED AGREEMENT_ORDER_WINDOW_EXPIRED; OD-5, D-049; T039)
//   5 no order exists yet, PLACED or CANCELED (ALREADY_ORDERED with the existing order; OD-3)
//   6 the product is active (REFUSED PRODUCT_REMOVED; OD-8)
//   7 enough stock (REFUSED INSUFFICIENT_STOCK), decided by the conditional decrement (OD-1)
// Refusals are TASK_STATE_REJECTED tasks (D-048) and never consume the one-order allowance.
//
// Status (T055, US5): GET_ORDER answers FOUND with the authoritative order, or NO_ORDER, both as
// TASK_STATE_COMPLETED. It is read-only on orders and stock; it records only its order_task, the
// ORDER_STATUS_REPORTED event and the message events.
//
// Cancellation (T065, US7; OD-2, OD-7, Q-R1; D-050, R-5): CANCEL_ORDER is a business request in its
// own new task. The order is resolved scoped to the caller and to the payload's negotiation (uniform
// -32001 ORDER_NOT_FOUND otherwise). The guarded PLACED → CANCELED update decides: only when it
// changed exactly one row is the quantity restored, to the product's existing record whatever its
// removal state, without touching removed_at (Q-R1). Otherwise the order is already CANCELED and the
// answer is ALREADY_CANCELED with no stock change. Everything, including the stored duplicate-message
// response, commits in the caller's single transaction, so a failure undoes both changes.
import {
  buildOrderAgentMessage,
  buildTask,
  rpcErrors,
  type A2AMessage,
  type A2ATask,
} from '../../shared/a2a/index.js';
import { appendEvent } from '../../shared/events.js';
import type { EventType } from '../../shared/eventTypes.js';
import { newId } from '../../shared/ids.js';
import {
  ORDER_NOTICE,
  ORDER_WINDOW_MS,
  type OrderBuyerPayload,
  type OrderRefusalReason,
  type OrderResponsePayload,
  type OrderResult,
  type CancelOrderPayload,
  type GetOrderPayload,
  type OrderView,
  type PlaceOrderPayload,
} from '../../shared/order/contract.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import { byId, type SellerNegotiation } from '../negotiation/repository.js';
import {
  agreedAtOf,
  agreedOrderTerms,
  decrementStock,
  getOrderForCaller,
  getOrderForNegotiation,
  insertOrder,
  insertOrderTask,
  markCanceled,
  restoreStock,
  type OrderRow,
} from './repository.js';

export interface OrderEngineContext {
  readonly store: AgentStore;
  /** The authenticated caller (the token's `sub`), never a payload field. */
  readonly callerAgentId: string;
}

export interface OrderMessage extends A2AMessage {
  readonly contextId: string;
  readonly referenceTaskIds: readonly [string];
}

/** The authoritative order as carried in ORDER_RESPONSE (order-v1.schema.json `Order`). */
export function orderView(o: OrderRow): OrderView {
  return {
    orderId: o.order_id,
    negotiationId: o.negotiation_id,
    buyerAgentId: o.buyer_agent_id,
    sellerAgentId: o.seller_agent_id,
    productId: o.product_id,
    productName: o.product_name,
    unit: o.unit,
    quantity: o.quantity,
    unitPrice: { currency: 'USD', amountCents: o.unit_price_cents },
    totalPrice: { currency: 'USD', amountCents: o.total_cents },
    status: o.status,
    agreedAt: o.agreed_at,
    placedAt: o.placed_at,
    ...(o.canceled_at !== null ? { canceledAt: o.canceled_at } : {}),
  };
}

const windowEnd = (agreedAt: string): string =>
  new Date(Date.parse(agreedAt) + ORDER_WINDOW_MS).toISOString();

function event(
  ctx: OrderEngineContext,
  type: EventType,
  negotiationId: string,
  summary: Record<string, unknown>,
  ids: { orderId?: string | null; messageId?: string | null } = {},
): void {
  appendEvent(ctx.store, {
    type,
    negotiationId,
    orderId: ids.orderId ?? null,
    messageId: ids.messageId ?? null,
    summary,
  });
}

/** Checks 1–2: the caller's own negotiation, correlated by contextId and referenceTaskIds. */
function resolveNegotiation(
  ctx: OrderEngineContext,
  message: OrderMessage,
  negotiationId: string,
  notFound: 'NEGOTIATION_NOT_FOUND' | 'ORDER_NOT_FOUND' = 'NEGOTIATION_NOT_FOUND',
): SellerNegotiation {
  const n = byId(ctx.store.db, negotiationId);
  if (n === undefined || n.buyer_agent_id !== ctx.callerAgentId)
    throw rpcErrors.orderNotFound(notFound);
  if (message.contextId !== n.context_id || message.referenceTaskIds[0] !== n.task_id)
    throw rpcErrors.orderInvalidParams('ORDER_CORRELATION_MISMATCH');
  return n;
}

/**
 * Builds the terminal task for an order request, stores it in order_task and records MESSAGE_SENT.
 * The status message reports the order extension in `extensions` and keeps the correlation.
 */
function respond(
  ctx: OrderEngineContext,
  n: SellerNegotiation,
  requestType: OrderBuyerPayload['type'],
  outcome: {
    readonly result: OrderResult;
    readonly reason?: OrderRefusalReason;
    readonly order?: OrderRow;
  },
  taskId: string = newId(),
): A2ATask {
  const now = ctx.store.nowIso();
  const messageId = newId();
  const agreedAt = agreedAtOf(n);
  const payload: OrderResponsePayload = {
    contract: 'aen.order',
    version: '1.0',
    type: 'ORDER_RESPONSE',
    negotiationId: n.negotiation_id,
    truthLabel: 'LIVE',
    inResponseTo: requestType,
    result: outcome.result,
    ...(outcome.reason !== undefined ? { reason: outcome.reason } : {}),
    ...(outcome.order !== undefined ? { order: orderView(outcome.order) } : {}),
    ...(agreedAt !== undefined ? { orderWindowEndsAt: windowEnd(agreedAt) } : {}),
    respondedAt: now,
    notice: ORDER_NOTICE,
  };
  const state =
    outcome.result === 'REFUSED' || outcome.result === 'ALREADY_ORDERED'
      ? 'TASK_STATE_REJECTED'
      : 'TASK_STATE_COMPLETED';
  const task = buildTask({
    id: taskId,
    contextId: n.context_id,
    state,
    timestamp: now,
    statusMessage: buildOrderAgentMessage(payload, {
      messageId,
      taskId,
      contextId: n.context_id,
      referenceTaskIds: [n.task_id],
    }),
  });
  insertOrderTask(ctx.store.db, {
    task_id: taskId,
    context_id: n.context_id,
    buyer_agent_id: ctx.callerAgentId,
    negotiation_id: n.negotiation_id,
    order_id: outcome.order?.order_id ?? null,
    request_type: requestType,
    task_state: state,
    task_json: JSON.stringify(task),
    created_at: now,
  });
  event(
    ctx,
    'MESSAGE_SENT',
    n.negotiation_id,
    {
      payloadType: 'ORDER_RESPONSE',
      inResponseTo: requestType,
      result: outcome.result,
      reason: outcome.reason ?? null,
      taskState: state,
    },
    { orderId: outcome.order?.order_id ?? null, messageId },
  );
  return task;
}

function refuse(
  ctx: OrderEngineContext,
  n: SellerNegotiation,
  reason: OrderRefusalReason,
  stock: Record<string, unknown> = {},
): A2ATask {
  event(ctx, 'ORDER_REFUSED', n.negotiation_id, {
    requestType: 'PLACE_ORDER',
    reason,
    ...stock,
    inventoryChanged: false,
  });
  return respond(ctx, n, 'PLACE_ORDER', { result: 'REFUSED', reason });
}

/** T032: PLACE_ORDER — one order per agreement, terms from the agreement, stock decremented once. */
export function placeOrder(
  ctx: OrderEngineContext,
  message: OrderMessage,
  payload: PlaceOrderPayload,
): A2ATask {
  const n = resolveNegotiation(ctx, message, payload.negotiationId);
  event(
    ctx,
    'MESSAGE_RECEIVED',
    n.negotiation_id,
    { payloadType: 'PLACE_ORDER' },
    {
      messageId: message.messageId,
    },
  );

  // 3: only an AGREED negotiation has terms (its row is frozen by the Feature 002 trigger).
  const agreedAt = agreedAtOf(n);
  if (agreedAt === undefined) return refuse(ctx, n, 'NEGOTIATION_NOT_AGREED');

  // 4: the window is decided only by this agent's store clock against its own persisted agreedAt;
  // the buyer's clock plays no part. Nothing here can extend it (the AGREED row is frozen).
  if (ctx.store.now().getTime() >= Date.parse(agreedAt) + ORDER_WINDOW_MS)
    return refuse(ctx, n, 'AGREEMENT_ORDER_WINDOW_EXPIRED');

  // 5: one order per agreement, ever (OD-3); a CANCELED order is never replaced.
  const existing = getOrderForNegotiation(ctx.store.db, n.negotiation_id);
  if (existing !== undefined) {
    event(
      ctx,
      'ORDER_REFUSED',
      n.negotiation_id,
      { requestType: 'PLACE_ORDER', reason: 'ALREADY_ORDERED', inventoryChanged: false },
      { orderId: existing.order_id },
    );
    return respond(ctx, n, 'PLACE_ORDER', { result: 'ALREADY_ORDERED', order: existing });
  }

  const terms = agreedOrderTerms(ctx.store.db, n);
  const product = ctx.store.db
    .prepare('SELECT stock_quantity, removed_at FROM catalog_product WHERE product_id = ?')
    .get(terms.productId) as { stock_quantity: number; removed_at: string | null } | undefined;
  const stock = {
    productId: terms.productId,
    available: product?.stock_quantity ?? 0,
    required: terms.quantity,
    productActive: product !== undefined && product.removed_at === null,
  };
  event(ctx, 'STOCK_CHECKED', n.negotiation_id, stock);

  // 6: a removed product is refused even with stock left; no substitution (OD-8).
  if (!stock.productActive) return refuse(ctx, n, 'PRODUCT_REMOVED', stock);

  // 7 + OD-1: the conditional decrement decides; the order is created in the same transaction.
  const decrement = decrementStock(ctx.store, terms.productId, terms.quantity);
  if (!decrement.changed) return refuse(ctx, n, 'INSUFFICIENT_STOCK', stock);

  const order: OrderRow = {
    order_id: newId(),
    negotiation_id: n.negotiation_id,
    buyer_agent_id: ctx.callerAgentId,
    seller_agent_id: ctx.store.agentId,
    product_id: terms.productId,
    product_name: terms.productName,
    unit: terms.unit,
    quantity: terms.quantity,
    currency: 'USD',
    unit_price_cents: terms.unitPriceCents,
    total_cents: terms.totalCents,
    agreed_at: agreedAt,
    status: 'PLACED',
    placed_at: ctx.store.nowIso(),
    canceled_at: null,
    creation_task_id: newId(), // the order-creation task, built below with this ID
    cancel_task_id: null,
  };
  // The order row first (order_task references it), then its task, in the same transaction.
  insertOrder(ctx.store.db, order);
  const placed = respond(
    ctx,
    n,
    'PLACE_ORDER',
    { result: 'PLACED', order },
    order.creation_task_id,
  );
  event(
    ctx,
    'ORDER_PLACED',
    n.negotiation_id,
    {
      productId: order.product_id,
      quantity: order.quantity,
      unitPriceCents: order.unit_price_cents,
      totalCents: order.total_cents,
      agreedAt,
      orderWindowEndsAt: windowEnd(agreedAt),
      notice: ORDER_NOTICE,
    },
    { orderId: order.order_id },
  );
  event(
    ctx,
    'STOCK_DECREMENTED',
    n.negotiation_id,
    {
      productId: order.product_id,
      quantity: order.quantity,
      before: decrement.before,
      after: decrement.after,
    },
    { orderId: order.order_id },
  );
  return placed;
}

/**
 * T055: GET_ORDER — the current authoritative status of the caller's order for one of its own
 * negotiations (FR-017, OD-6). Another buyer's negotiation is the uniform -32001 (checks 1–2 are the
 * same as for placement). Read-only on market_order and catalog_product.
 */
export function getOrder(
  ctx: OrderEngineContext,
  message: OrderMessage,
  payload: GetOrderPayload,
): A2ATask {
  const n = resolveNegotiation(ctx, message, payload.negotiationId);
  event(
    ctx,
    'MESSAGE_RECEIVED',
    n.negotiation_id,
    { payloadType: 'GET_ORDER' },
    { messageId: message.messageId },
  );
  // The negotiation is the caller's (checked above), so its order, if any, is the caller's.
  const order = getOrderForNegotiation(ctx.store.db, n.negotiation_id);
  event(
    ctx,
    'ORDER_STATUS_REPORTED',
    n.negotiation_id,
    { status: order?.status ?? 'NO_ORDER' },
    { orderId: order?.order_id ?? null },
  );
  return respond(
    ctx,
    n,
    'GET_ORDER',
    order !== undefined ? { result: 'FOUND', order } : { result: 'NO_ORDER' },
  );
}

/**
 * T065: CANCEL_ORDER — the buyer owner's cancellation of its own PLACED order (OD-2, FR-020–FR-020e).
 * Checks (data-model.md §4): the caller's negotiation (else -32001 ORDER_NOT_FOUND), correlation
 * (-32602), the order of that negotiation and caller with the payload's orderId (else -32001
 * ORDER_NOT_FOUND). Then PLACED → CANCELED with stock + quantity exactly once, or ALREADY_CANCELED.
 */
export function cancelOrder(
  ctx: OrderEngineContext,
  message: OrderMessage,
  payload: CancelOrderPayload,
): A2ATask {
  const n = resolveNegotiation(ctx, message, payload.negotiationId, 'ORDER_NOT_FOUND');
  const found = getOrderForCaller(ctx.store.db, payload.orderId, ctx.callerAgentId);
  if (found === undefined || found.negotiation_id !== n.negotiation_id)
    throw rpcErrors.orderNotFound('ORDER_NOT_FOUND');
  event(
    ctx,
    'MESSAGE_RECEIVED',
    n.negotiation_id,
    { payloadType: 'CANCEL_ORDER' },
    { orderId: found.order_id, messageId: message.messageId },
  );

  const taskId = newId();
  const canceledAt = ctx.store.nowIso();
  // The status guard makes the transition single-use; restoration follows only a real transition.
  const changed = markCanceled(ctx.store.db, found.order_id, ctx.callerAgentId, canceledAt, taskId);
  const order = getOrderForCaller(ctx.store.db, found.order_id, ctx.callerAgentId) as OrderRow;
  if (changed !== 1) return respond(ctx, n, 'CANCEL_ORDER', { result: 'ALREADY_CANCELED', order });

  // Q-R1: back to the existing record, whatever its removal state; removed_at is never touched.
  const restored = restoreStock(ctx.store, order.product_id, order.quantity);
  event(ctx, 'ORDER_CANCELED', n.negotiation_id, { canceledAt }, { orderId: order.order_id });
  event(
    ctx,
    'STOCK_RESTORED',
    n.negotiation_id,
    {
      productId: order.product_id,
      quantity: order.quantity,
      before: restored.before,
      after: restored.after,
      productRemoved: restored.productRemoved,
    },
    { orderId: order.order_id },
  );
  return respond(ctx, n, 'CANCEL_ORDER', { result: 'CANCELED', order }, taskId);
}

/** Dispatches one validated order request; returns the terminal task to send and to store. */
export function receiveOrderMessage(
  ctx: OrderEngineContext,
  message: OrderMessage,
  payload: OrderBuyerPayload,
): A2ATask {
  switch (payload.type) {
    case 'PLACE_ORDER':
      return placeOrder(ctx, message, payload);
    case 'GET_ORDER':
      return getOrder(ctx, message, payload);
    case 'CANCEL_ORDER':
      return cancelOrder(ctx, message, payload);
  }
}
