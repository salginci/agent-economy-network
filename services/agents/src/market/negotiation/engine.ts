// SPDX-License-Identifier: Apache-2.0
// Seller negotiation engine (Feature 002 T045, T048, T051, T053; FR-014–FR-019, FR-022, FR-027,
// FR-027a, FR-027b, I-1, I-2, D-034, D-040; data-model.md §4, contracts/a2a-mapping.md §4).
// Every function runs inside the caller's BEGIN IMMEDIATE transaction, so each message is applied
// atomically and serialized with other messages and the expiry sweep. Errors that leave the state
// unchanged are thrown as RpcError before anything is written.
// - Quote: round 0 at the current list price, valid 5 minutes; stock is never read (I-2).
// - Counteroffers: rounds 1–3; after round 3 exactly one final seller response (I-1).
// - Catalog changes affect only new seller offers; issued offers are immutable (FR-027a).
// - A removed product blocks new seller offers, but an unexpired issued offer can still be accepted.
// - Expiry is checked on every access and by the in-process sweep (D-040).
import { rpcErrors } from '../../shared/a2a/errors.js';
import {
  buildAgentMessage,
  buildTask,
  type A2AMessage,
  type A2ATask,
  type TaskState,
} from '../../shared/a2a/messages.js';
import { appendEvent } from '../../shared/events.js';
import type { EventType } from '../../shared/eventTypes.js';
import { newId } from '../../shared/ids.js';
import {
  OFFER_VALIDITY_MS,
  OUTCOME_NOTICE,
  type AcceptPayload,
  type CounterOfferPayload,
  type DeclinePayload,
  type Outcome,
  type OutcomeReason,
  type QuoteRequest,
  type SellerPayload,
} from '../../shared/negotiation/contract.js';
import {
  agreedTermsOf,
  getOffer,
  insertOffer,
  offerExists,
  offerPayload,
  outcomePayload,
  type OfferRow,
} from '../../shared/negotiation/records.js';
import {
  checkCounterAllowed,
  initialQuoteUnitPrice,
  sellerRespond,
} from '../../shared/negotiation/rules.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import { findForNegotiation } from '../catalog/repository.js';
import {
  byId,
  byTask,
  dueForExpiry,
  insertNegotiation,
  updateNegotiation,
  type SellerNegotiation,
} from './repository.js';

export interface EngineContext {
  readonly store: AgentStore;
  readonly callerAgentId: string;
}

/** D-034: the A2A task state for a final negotiation outcome. */
export function taskStateFor(outcome: Outcome, reason: OutcomeReason | null): TaskState {
  switch (outcome) {
    case 'AGREED':
    case 'NO_AGREEMENT':
    case 'EXPIRED':
      return 'TASK_STATE_COMPLETED';
    case 'REJECTED':
      // Commercial rejection (buyer declined) completes the task; the seller refusing to perform the
      // task (product not available or removed) rejects it.
      return reason === 'BUYER_DECLINED' ? 'TASK_STATE_COMPLETED' : 'TASK_STATE_REJECTED';
    case 'CANCELED':
      return 'TASK_STATE_CANCELED';
    case 'FAILED':
      return 'TASK_STATE_FAILED';
  }
}

function event(
  store: AgentStore,
  type: EventType,
  negotiationId: string,
  summary: Record<string, unknown>,
  messageId: string | null = null,
): void {
  appendEvent(store, { type, negotiationId, messageId, summary });
}

const amounts = (o: OfferRow) => ({
  offerId: o.offer_id,
  round: o.round,
  unitPriceCents: o.unit_price_cents,
  totalCents: o.total_cents,
  isFinal: o.is_final === 1,
});

function statusPayload(store: AgentStore, n: SellerNegotiation): SellerPayload {
  if (n.state === 'OFFERED') {
    return offerPayload(
      getOffer(store.db, n.negotiation_id, n.current_offer_id as string) as OfferRow,
    );
  }
  const agreed =
    n.state === 'AGREED'
      ? getOffer(store.db, n.negotiation_id, n.current_offer_id as string)
      : undefined;
  return outcomePayload({
    negotiationId: n.negotiation_id,
    outcome: n.state,
    reason: n.outcome_reason,
    decidedAt: n.updated_at,
    ...(agreed !== undefined ? { agreed } : {}),
  });
}

/** The task with a status message carrying the current OFFER or the OUTCOME. */
export function taskFor(
  store: AgentStore,
  n: SellerNegotiation,
  messageId: string = newId(),
): A2ATask {
  return buildTask({
    id: n.task_id,
    contextId: n.context_id,
    state: n.task_state,
    timestamp: n.updated_at,
    statusMessage: buildAgentMessage(statusPayload(store, n), {
      messageId,
      taskId: n.task_id,
      contextId: n.context_id,
    }),
  });
}

/** Builds the response task and records MESSAGE_SENT for its status message. */
function respond(store: AgentStore, n: SellerNegotiation): A2ATask {
  const messageId = newId();
  const task = taskFor(store, n, messageId);
  const payload = task.status.message?.parts[0]?.data as SellerPayload;
  event(
    store,
    'MESSAGE_SENT',
    n.negotiation_id,
    payload.type === 'OFFER'
      ? {
          payloadType: 'OFFER',
          offerId: payload.offerId,
          round: payload.round,
          unitPriceCents: payload.unitPrice.amountCents,
          totalCents: payload.totalPrice.amountCents,
          isFinal: payload.isFinal,
          taskState: n.task_state,
        }
      : {
          payloadType: 'OUTCOME',
          outcome: payload.outcome,
          reason: payload.reason ?? null,
          taskState: n.task_state,
        },
    messageId,
  );
  if (n.state !== 'OFFERED') finishedEvent(store, n);
  return task;
}

function finishedEvent(store: AgentStore, n: SellerNegotiation): void {
  const agreed =
    n.state === 'AGREED'
      ? getOffer(store.db, n.negotiation_id, n.current_offer_id as string)
      : undefined;
  event(store, 'NEGOTIATION_FINISHED', n.negotiation_id, {
    outcome: n.state,
    reason: n.outcome_reason,
    taskState: n.task_state,
    ...(agreed !== undefined ? { agreedTerms: agreedTermsOf(agreed) } : {}),
    inventoryChanged: false,
    notice: OUTCOME_NOTICE,
  });
}

function finalize(
  store: AgentStore,
  n: SellerNegotiation,
  outcome: Outcome,
  reason: OutcomeReason | null,
  extra: { agreed?: OfferRow; buyerRoundsUsed?: number } = {},
): SellerNegotiation {
  const taskState = taskStateFor(outcome, reason);
  const now = store.nowIso();
  updateNegotiation(store.db, n.negotiation_id, {
    state: outcome,
    task_state: taskState,
    outcome,
    outcome_reason: reason,
    ...(extra.buyerRoundsUsed !== undefined ? { buyer_rounds_used: extra.buyerRoundsUsed } : {}),
    ...(extra.agreed !== undefined
      ? {
          current_offer_id: extra.agreed.offer_id,
          agreed_unit_price_cents: extra.agreed.unit_price_cents,
          agreed_total_cents: extra.agreed.total_cents,
        }
      : {}),
    updated_at: now,
  });
  event(store, 'NEGOTIATION_STATE_CHANGED', n.negotiation_id, {
    from: n.state,
    to: outcome,
    taskState,
    round: extra.buyerRoundsUsed ?? n.buyer_rounds_used,
  });
  return byId(store.db, n.negotiation_id) as SellerNegotiation;
}

function isExpired(store: AgentStore, n: SellerNegotiation): boolean {
  if (n.state !== 'OFFERED' || n.current_offer_id === null) return false;
  const offer = getOffer(store.db, n.negotiation_id, n.current_offer_id) as OfferRow;
  return Date.parse(offer.expires_at) <= store.now().getTime();
}

/** D-040: expiry on access. Returns the negotiation, now EXPIRED if its current offer has expired. */
export function expireIfDue(store: AgentStore, n: SellerNegotiation): SellerNegotiation {
  if (!isExpired(store, n)) return n;
  const offer = getOffer(store.db, n.negotiation_id, n.current_offer_id as string) as OfferRow;
  event(store, 'OFFER_EXPIRED', n.negotiation_id, {
    offerId: offer.offer_id,
    expiresAt: offer.expires_at,
    round: offer.round,
  });
  const expired = finalize(store, n, 'EXPIRED', 'OFFER_EXPIRED');
  finishedEvent(store, expired);
  return expired;
}

/** D-040: the in-process sweep. Expires every outstanding offer due at the store's current time. */
export function expireDue(store: AgentStore): number {
  return store.transaction(() => {
    const due = dueForExpiry(store.db, store.nowIso());
    for (const n of due) expireIfDue(store, n);
    return due.length;
  });
}

function newOffer(
  store: AgentStore,
  n: { negotiation_id: string; product_id: string; quantity: number },
  product: { name: string; unit: string },
  input: { unitPriceCents: number; round: number; inResponseTo: string | null; isFinal: boolean },
): OfferRow {
  const issued = store.now();
  const row: OfferRow = {
    negotiation_id: n.negotiation_id,
    offer_id: newId(),
    kind: 'OFFER',
    round: input.round,
    in_response_to: input.inResponseTo,
    is_final: input.isFinal ? 1 : 0,
    product_id: n.product_id,
    product_name: product.name,
    unit: product.unit,
    quantity: n.quantity,
    unit_price_cents: input.unitPriceCents,
    total_cents: input.unitPriceCents * n.quantity,
    issued_at: issued.toISOString(),
    expires_at: new Date(issued.getTime() + OFFER_VALIDITY_MS).toISOString(),
  };
  insertOffer(store.db, row);
  return row;
}

/** QUOTE_REQUEST (data-model.md §4, rows 1–2). */
export function receiveQuote(ctx: EngineContext, message: A2AMessage, q: QuoteRequest): A2ATask {
  const { store } = ctx;
  if (message.taskId !== undefined) throw rpcErrors.contractInvalid();
  if (byId(store.db, q.negotiationId) !== undefined) throw rpcErrors.contractInvalid(); // the ID must be new
  const now = store.nowIso();
  event(
    store,
    'MESSAGE_RECEIVED',
    q.negotiationId,
    { payloadType: 'QUOTE_REQUEST', productId: q.productId, quantity: q.quantity },
    message.messageId,
  );
  const base: SellerNegotiation = {
    negotiation_id: q.negotiationId,
    task_id: newId(),
    context_id: newId(),
    buyer_agent_id: ctx.callerAgentId, // from the validated token, never from the payload
    product_id: q.productId,
    quantity: q.quantity,
    state: 'OFFERED',
    task_state: 'TASK_STATE_INPUT_REQUIRED',
    buyer_rounds_used: 0,
    final_response_sent: 0,
    current_offer_id: null,
    outcome: null,
    outcome_reason: null,
    agreed_unit_price_cents: null,
    agreed_total_cents: null,
    created_at: now,
    updated_at: now,
  };
  const product = findForNegotiation(store, q.productId);
  if (product === undefined) {
    insertNegotiation(store.db, {
      ...base,
      state: 'REJECTED',
      task_state: 'TASK_STATE_REJECTED',
      outcome: 'REJECTED',
      outcome_reason: 'PRODUCT_NOT_AVAILABLE',
    });
    event(store, 'DECISION', q.negotiationId, {
      decision: 'REFUSE_TASK',
      rule: 'PRODUCT_NOT_AVAILABLE',
    });
    event(store, 'NEGOTIATION_STATE_CHANGED', q.negotiationId, {
      from: null,
      to: 'REJECTED',
      taskState: 'TASK_STATE_REJECTED',
      round: 0,
    });
    return respond(store, byId(store.db, q.negotiationId) as SellerNegotiation);
  }
  const offerId = newId();
  insertNegotiation(store.db, { ...base, current_offer_id: offerId });
  const unitPriceCents = initialQuoteUnitPrice(product);
  const issued = store.now();
  insertOffer(store.db, {
    negotiation_id: q.negotiationId,
    offer_id: offerId,
    kind: 'OFFER',
    round: 0,
    in_response_to: null,
    is_final: 0,
    product_id: q.productId,
    product_name: product.name,
    unit: product.unit,
    quantity: q.quantity,
    unit_price_cents: unitPriceCents,
    total_cents: unitPriceCents * q.quantity,
    issued_at: issued.toISOString(),
    expires_at: new Date(issued.getTime() + OFFER_VALIDITY_MS).toISOString(),
  });
  event(store, 'DECISION', q.negotiationId, {
    decision: 'OFFER',
    rule: 'SELLER_QUOTE_AT_LIST_PRICE',
    unitPriceCents,
  });
  event(store, 'NEGOTIATION_STATE_CHANGED', q.negotiationId, {
    from: null,
    to: 'OFFERED',
    taskState: 'TASK_STATE_INPUT_REQUIRED',
    round: 0,
  });
  return respond(store, byId(store.db, q.negotiationId) as SellerNegotiation);
}

function receivedSummary(
  p: CounterOfferPayload | AcceptPayload | DeclinePayload,
): Record<string, unknown> {
  if (p.type === 'COUNTER_OFFER') {
    return {
      payloadType: p.type,
      counterOfferId: p.counterOfferId,
      inResponseTo: p.inResponseTo,
      round: p.round,
      unitPriceCents: p.unitPrice.amountCents,
      totalCents: p.totalPrice.amountCents,
    };
  }
  if (p.type === 'ACCEPT') return { payloadType: p.type, acceptsOfferId: p.acceptsOfferId };
  return { payloadType: p.type, inResponseTo: p.inResponseTo, reason: p.reason };
}

/** The negotiation for a buyer message: task owned by the caller, matching context and negotiation. */
function negotiationFor(
  ctx: EngineContext,
  message: A2AMessage,
  negotiationId: string,
): SellerNegotiation {
  if (message.taskId === undefined) throw rpcErrors.contractInvalid();
  const n = byTask(ctx.store.db, message.taskId, ctx.callerAgentId);
  if (n === undefined) throw rpcErrors.taskNotFound(); // existence is not revealed to other callers
  if (message.contextId !== undefined && message.contextId !== n.context_id)
    throw rpcErrors.invalidParams();
  if (negotiationId !== n.negotiation_id) throw rpcErrors.contractInvalid();
  return n;
}

/** COUNTER_OFFER, ACCEPT and DECLINE (data-model.md §4). */
export function receiveBuyerMessage(
  ctx: EngineContext,
  message: A2AMessage,
  p: CounterOfferPayload | AcceptPayload | DeclinePayload,
): A2ATask {
  const { store } = ctx;
  let n = negotiationFor(ctx, message, p.negotiationId);
  if (n.state !== 'OFFERED') throw rpcErrors.unsupported(); // a message to a terminal task

  // Validate before any write, so refused messages leave no trace in the negotiation.
  if (p.type === 'COUNTER_OFFER') {
    const allowed = checkCounterAllowed({
      roundsUsed: n.buyer_rounds_used,
      finalResponseSent: n.final_response_sent === 1,
      counterRound: p.round,
    });
    if (!allowed.ok) {
      throw allowed.reason === 'ROUND_LIMIT_EXCEEDED'
        ? rpcErrors.invalidParams('ROUND_LIMIT_EXCEEDED')
        : rpcErrors.contractInvalid();
    }
  }
  const referenced = p.type === 'ACCEPT' ? p.acceptsOfferId : p.inResponseTo;
  if (referenced !== n.current_offer_id) throw rpcErrors.invalidParams('OFFER_SUPERSEDED');
  if (p.type === 'COUNTER_OFFER') {
    if (p.totalPrice.amountCents !== p.unitPrice.amountCents * n.quantity)
      throw rpcErrors.contractInvalid();
    if (offerExists(store.db, p.counterOfferId)) throw rpcErrors.contractInvalid();
  }
  if (p.type === 'DECLINE' && p.reason === 'ROUNDS_EXHAUSTED' && n.final_response_sent !== 1)
    throw rpcErrors.contractInvalid();

  event(store, 'MESSAGE_RECEIVED', n.negotiation_id, receivedSummary(p), message.messageId);

  // D-040: expiry is checked on every access and state change.
  const before = n;
  n = expireIfDue(store, n);
  if (n.state === 'EXPIRED' && before.state === 'OFFERED') return respond(store, n);

  const current = getOffer(store.db, n.negotiation_id, n.current_offer_id as string) as OfferRow;

  if (p.type === 'ACCEPT') {
    // I-2: an unexpired issued offer stays acceptable after price changes or product removal.
    event(store, 'DECISION', n.negotiation_id, {
      decision: 'AGREE',
      rule: 'BUYER_ACCEPTED_CURRENT_OFFER',
      ...amounts(current),
    });
    return respond(store, finalize(store, n, 'AGREED', null, { agreed: current }));
  }

  if (p.type === 'DECLINE') {
    if (n.final_response_sent === 1) {
      event(store, 'DECISION', n.negotiation_id, {
        decision: 'NO_AGREEMENT',
        rule: 'BUYER_DECLINED_FINAL_OFFER',
      });
      return respond(store, finalize(store, n, 'NO_AGREEMENT', 'ROUNDS_EXHAUSTED'));
    }
    event(store, 'DECISION', n.negotiation_id, { decision: 'REJECTED', rule: 'BUYER_DECLINED' });
    return respond(store, finalize(store, n, 'REJECTED', 'BUYER_DECLINED'));
  }

  // COUNTER_OFFER: store the buyer's counteroffer as received (immutable).
  const counter: OfferRow = {
    negotiation_id: n.negotiation_id,
    offer_id: p.counterOfferId,
    kind: 'COUNTER_OFFER',
    round: p.round,
    in_response_to: p.inResponseTo,
    is_final: 0,
    product_id: current.product_id,
    product_name: current.product_name,
    unit: current.unit,
    quantity: n.quantity,
    unit_price_cents: p.unitPrice.amountCents,
    total_cents: p.totalPrice.amountCents,
    issued_at: p.issuedAt,
    expires_at: p.expiresAt,
  };
  insertOffer(store.db, counter);

  const product = findForNegotiation(store, n.product_id);
  if (product === undefined) {
    // The seller cannot produce a new offer for a removed product: it refuses the task (D-034).
    event(store, 'DECISION', n.negotiation_id, {
      decision: 'REFUSE_TASK',
      rule: 'PRODUCT_REMOVED',
    });
    return respond(
      store,
      finalize(store, n, 'REJECTED', 'PRODUCT_REMOVED', { buyerRoundsUsed: p.round }),
    );
  }

  const decision = sellerRespond({
    counterUnitCents: p.unitPrice.amountCents,
    counterRound: p.round,
    previousOfferCents: current.unit_price_cents,
    floorPriceCents: product.floorPriceCents, // the current floor (I-2)
  });
  if (decision.action === 'ACCEPT') {
    event(store, 'DECISION', n.negotiation_id, {
      decision: 'AGREE',
      rule: decision.rule,
      counterOfferId: counter.offer_id,
      unitPriceCents: counter.unit_price_cents,
    });
    return respond(
      store,
      finalize(store, n, 'AGREED', null, { agreed: counter, buyerRoundsUsed: p.round }),
    );
  }
  const offer = newOffer(store, n, product, {
    unitPriceCents: decision.unitPriceCents,
    round: p.round,
    inResponseTo: counter.offer_id,
    isFinal: decision.isFinal,
  });
  event(store, 'DECISION', n.negotiation_id, {
    decision: 'COUNTER',
    rule: decision.rule,
    ...amounts(offer),
  });
  updateNegotiation(store.db, n.negotiation_id, {
    current_offer_id: offer.offer_id,
    buyer_rounds_used: p.round,
    final_response_sent: decision.isFinal ? 1 : 0,
    updated_at: store.nowIso(),
  });
  event(store, 'NEGOTIATION_STATE_CHANGED', n.negotiation_id, {
    from: 'OFFERED',
    to: 'OFFERED',
    taskState: 'TASK_STATE_INPUT_REQUIRED',
    round: p.round,
    finalOffer: decision.isFinal,
  });
  return respond(store, byId(store.db, n.negotiation_id) as SellerNegotiation);
}

function ownTask(ctx: EngineContext, taskId: string): SellerNegotiation {
  const n = byTask(ctx.store.db, taskId, ctx.callerAgentId);
  if (n === undefined) throw rpcErrors.taskNotFound();
  return n;
}

/** GetTask (read-only apart from expiry on access). */
export function getTask(ctx: EngineContext, taskId: string): A2ATask {
  return taskFor(ctx.store, expireIfDue(ctx.store, ownTask(ctx, taskId)));
}

/** CancelTask: CANCELED / BUYER_CANCELED; a repeat is idempotent; other terminal tasks: -32002. */
export function cancelTask(ctx: EngineContext, taskId: string): A2ATask {
  const n = expireIfDue(ctx.store, ownTask(ctx, taskId));
  if (n.state === 'CANCELED') return taskFor(ctx.store, n);
  if (n.state !== 'OFFERED') throw rpcErrors.taskNotCancelable();
  event(ctx.store, 'DECISION', n.negotiation_id, { decision: 'CANCEL', rule: 'BUYER_CANCELED' });
  return respond(ctx.store, finalize(ctx.store, n, 'CANCELED', 'BUYER_CANCELED'));
}

/** Seller processing error (data-model.md §4, last row): FAILED / SELLER_ERROR, task FAILED. */
export function failTask(ctx: EngineContext, taskId: string): A2ATask | undefined {
  const n = byTask(ctx.store.db, taskId, ctx.callerAgentId);
  if (n === undefined || n.state !== 'OFFERED') return undefined;
  return respond(ctx.store, finalize(ctx.store, n, 'FAILED', 'SELLER_ERROR'));
}
