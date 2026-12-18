// Personal Agent order client: the shared send pipeline (Feature 003 T028; D-047, D-048, D-051,
// D-052; contracts/a2a-order-mapping.md; plan §3). The Personal Agent stays client-only; every
// exchange is started by an owner command. For each outgoing order message, in order:
//   1. the seller's Registry public profile: the ACTIVE check, plus endpoint selection from the
//      verified card copy (Feature 002 selectEndpoint); the endpoint is re-selected every time;
//   2. the D-052 live card check (never cached);
//   3. an agent token from the issuer;
//   4. a committed transaction that records the exact body in outbound_message (and lets the
//      operation update its buyer_order copy) — nothing is recorded for a blocked message;
//   5. the send: at most 2 transport attempts of the identical body, each carrying the order
//      extension through both A2A v1.0.1 mechanisms (A2A-Extensions header and Message.extensions);
//   6. strict validation of the response before anything is recorded.
// No store transaction is ever open during a network call. A definitive seller answer (a result, a
// JSON-RPC error or an HTTP refusal) closes the stored message; otherwise it stays unconfirmed and
// can be reconciled with `resend` (same messageId). The user-story tasks build place, cancel and
// status on top of this pipeline (T033, T056, T066).
//
// Status (T056, US5; FR-017, FR-031, OD-6, D-051): `status` first resends the oldest unconfirmed
// PLACE_ORDER once (same messageId, byte-identical body, fresh token), then sends GET_ORDER with a
// new messageId. The copy changes only from validated answers; a contradiction with the agreement
// or with the copy is recorded as a dispute and never overwrites the copy. An unanswered GET_ORDER
// is read-only and is never reconciled or counted as pending.
//
// Cancellation (T066, US7; OD-2, OD-7, D-051): `cancel` sends CANCEL_ORDER, a business request in a
// new task, for the copy's confirmed order ID; never A2A CancelTask. It is refused locally without a
// confirmed order ID or while a cancellation is unconfirmed, and a confirmed CANCELED copy is reported
// again without contacting the seller. cancel_state: NONE → REQUESTED (recorded with the message,
// before sending) → CONFIRMED | REFUSED, only from a validated answer. A contradicting answer is a
// dispute. An unconfirmed cancellation is reconciled by `status`, like a placement.
import type { Logger } from 'pino';
import { isProductionLike } from '@aen/registry/config/config';
import { normalizeOrigin } from '@aen/registry/origin/normalize';
import {
  ORDER_A2A_EXTENSIONS_HEADER,
  buildOrderUserMessage,
  sendMessageParams,
  validateA2A,
} from '../../shared/a2a/index.js';
import type { PersonalConfig } from '../../shared/config.js';
import { ConfigError } from '../../shared/config.js';
import { createEgress, jsonBody, type Egress } from '../../shared/egress.js';
import { appendEvent } from '../../shared/events.js';
import type { EventType } from '../../shared/eventTypes.js';
import { newId } from '../../shared/ids.js';
import {
  ORDER_EXTENSION_URI,
  validateOrderPayload,
  type OrderBuyerPayload,
  type OrderResponsePayload,
  type OrderResult,
  type OrderView,
} from '../../shared/order/contract.js';
import { RegistryClient } from '../../shared/registryClient.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import { selectEndpoint } from '../discovery.js';
import { getBuyerNegotiation, type BuyerNegotiation } from '../negotiation/repository.js';
import { TokenClient } from '../tokenClient.js';
import { getOffer, type OfferRow } from '../../shared/negotiation/records.js';
import { checkLiveCard, type CardCheckFailure } from './cardCheck.js';
import {
  compareStatus,
  compareWithAgreement,
  getBuyerOrder,
  recordDispute,
  recordObservedOrder,
  recordFailed,
  recordRefused,
  recordRequested,
  setCancelState,
  type AgreedSnapshot,
  type BuyerOrderRow,
  type Mismatch,
} from './repository.js';

export type OrderFailureReason =
  | 'NEGOTIATION_UNKNOWN'
  | 'NO_SELLER_TASK'
  | 'MESSAGE_NOT_FOUND'
  | 'COUNTERPART_NOT_ACTIVE'
  | 'NO_QUALIFYING_INTERFACE'
  | CardCheckFailure
  | 'TOKEN_REFUSED'
  | 'ISSUER_UNAVAILABLE'
  | 'SELLER_UNREACHABLE'
  | 'SELLER_AUTH_REJECTED'
  | 'SELLER_UNAVAILABLE'
  | 'SELLER_REFUSED_MESSAGE'
  | 'INVALID_SELLER_RESPONSE'
  | 'REGISTRY_RATE_LIMITED'
  | 'REGISTRY_UNAVAILABLE'
  | 'REGISTRY_INVALID_RESPONSE';

export type SendResult =
  | {
      readonly ok: true;
      readonly messageId: string;
      readonly taskId: string;
      readonly taskState: 'TASK_STATE_COMPLETED' | 'TASK_STATE_REJECTED';
      readonly response: OrderResponsePayload;
    }
  | {
      readonly ok: false;
      readonly reason: OrderFailureReason;
      /** Set once a body was recorded (and possibly sent). */
      readonly messageId?: string;
      /** True when the message may have been processed but no definitive answer was received. */
      readonly unconfirmed: boolean;
      readonly rpcError?: { readonly code: number; readonly reason: string | null };
    };

/** T033: the outcome of the buyer owner's `order place`. */
export type PlaceResult =
  | {
      readonly status: 'PLACED' | 'ALREADY_ORDERED';
      readonly order: OrderView;
      readonly orderWindowEndsAt?: string;
    }
  | {
      readonly status: 'DISPUTED';
      readonly order: OrderView;
      readonly mismatches: readonly Mismatch[];
    }
  /** A confirmed seller refusal: a business reason, or -32001 NEGOTIATION_NOT_FOUND (T040). */
  | { readonly status: 'REFUSED'; readonly reason: string }
  /** A definitive seller error that is not a refusal (contract, correlation, HTTP 401/403/503). */
  | { readonly status: 'FAILED'; readonly reason: string }
  /** The request may have been processed; nothing is reported until reconciled (`order status`). */
  | {
      readonly status: 'UNCONFIRMED';
      readonly reason: OrderFailureReason;
      readonly messageId: string;
    }
  /** Refused locally or failed before anything was sent; the agreement is unchanged. */
  | {
      readonly status: 'NOT_SENT';
      readonly reason:
        | OrderFailureReason
        | 'NEGOTIATION_NOT_AGREED'
        | 'ALREADY_ORDERED'
        | 'ORDER_DISPUTED'
        | 'UNCONFIRMED_REQUEST_PENDING';
      readonly orderId?: string;
    };

/** T056: the outcome of the reconciliation resend made by `status` (D-051). */
/** T066: the outcome of the buyer owner's `order cancel`. */
export type CancelResult =
  /** The seller's validated answer: this request canceled the order, or it already was. */
  | { readonly status: 'CANCELED' | 'ALREADY_CANCELED'; readonly order: OrderView }
  /** A repeat after a confirmed cancellation: reported from the copy; the seller is not contacted. */
  | {
      readonly status: 'CANCELED_EARLIER';
      readonly orderId: string;
      readonly canceledAt: string | null;
    }
  | {
      readonly status: 'DISPUTED';
      readonly order: OrderView;
      readonly mismatches: readonly Mismatch[];
    }
  /** A confirmed seller refusal: -32001 ORDER_NOT_FOUND. */
  | { readonly status: 'REFUSED'; readonly reason: string }
  /** A definitive seller error that is not a refusal (contract, correlation, HTTP 401/403/503). */
  | { readonly status: 'FAILED'; readonly reason: string }
  /** The request may have been processed; nothing is reported until reconciled (`order status`). */
  | {
      readonly status: 'UNCONFIRMED';
      readonly reason: OrderFailureReason;
      readonly messageId: string;
    }
  /** Refused locally or failed before anything was sent. */
  | {
      readonly status: 'NOT_SENT';
      readonly reason: OrderFailureReason | 'NO_CONFIRMED_ORDER' | 'CANCEL_UNCONFIRMED_PENDING';
    };

/** T056/T066: the outcome of the reconciliation resend made by `status` (D-051). */
export type Reconciled =
  | {
      readonly messageId: string;
      readonly requestType: 'PLACE_ORDER';
      readonly result: PlaceResult;
    }
  | {
      readonly messageId: string;
      readonly requestType: 'CANCEL_ORDER';
      readonly result: CancelResult;
    };

/**
 * T056: the outcome of the buyer owner's `order status`. FOUND and NO_ORDER are the Market Agent's
 * authoritative answer; `disputed` is the copy's state after it; `pending` is true while an order
 * request of this agreement is still unconfirmed.
 */
export type StatusResult =
  | {
      readonly status: 'FOUND';
      readonly order: OrderView;
      readonly disputed: boolean;
      /** Contradictions observed in this answer (recorded as a dispute). */
      readonly mismatches: readonly Mismatch[];
      readonly pending: boolean;
      readonly reconciled?: Reconciled;
    }
  | {
      readonly status: 'NO_ORDER';
      readonly disputed: boolean;
      readonly mismatches: readonly Mismatch[];
      readonly pending: boolean;
      readonly reconciled?: Reconciled;
    }
  /** No definitive answer to GET_ORDER (unreachable seller or an invalid answer). */
  | {
      readonly status: 'UNCONFIRMED';
      readonly reason: OrderFailureReason;
      readonly pending: boolean;
      readonly reconciled?: Reconciled;
    }
  /** A definitive seller error (JSON-RPC error, HTTP 401/403/503). */
  | {
      readonly status: 'FAILED';
      readonly reason: string;
      readonly pending: boolean;
      readonly reconciled?: Reconciled;
    }
  /** Nothing was sent (unknown negotiation, Registry, card or token failure). */
  | {
      readonly status: 'NOT_SENT';
      readonly reason: OrderFailureReason;
      readonly pending: boolean;
      readonly reconciled?: Reconciled;
    };

export interface SendOptions {
  /** Runs inside the committed transaction that records the message (buyer_order updates). */
  readonly onRecorded?: (store: AgentStore) => void;
}

export interface OrderClientOptions {
  readonly config: PersonalConfig;
  readonly store: AgentStore;
  readonly logger?: Logger;
  /** Observation only (logs, test spies) of every outbound request. */
  readonly onEgress?: (method: string, url: string) => void;
}

/** D-048 / a2a-order-mapping.md §4: which results each task state may carry. */
const COMPLETED_RESULTS: ReadonlySet<OrderResult> = new Set([
  'PLACED',
  'CANCELED',
  'ALREADY_CANCELED',
  'FOUND',
  'NO_ORDER',
]);
const REJECTED_RESULTS: ReadonlySet<OrderResult> = new Set(['REFUSED', 'ALREADY_ORDERED']);
/** a2a-order-mapping.md §4: the results each request type may receive. */
const RESULTS_BY_REQUEST: Readonly<Record<OrderBuyerPayload['type'], ReadonlySet<OrderResult>>> = {
  PLACE_ORDER: new Set(['PLACED', 'ALREADY_ORDERED', 'REFUSED']),
  CANCEL_ORDER: new Set(['CANCELED', 'ALREADY_CANCELED']),
  GET_ORDER: new Set(['FOUND', 'NO_ORDER']),
};
/** Order messages whose effect must be reconciled; GET_ORDER is read-only. */
const STATE_CHANGING = `('PLACE_ORDER', 'CANCEL_ORDER')`;

class Stop extends Error {
  public constructor(public readonly result: Extract<SendResult, { ok: false }>) {
    super(result.reason);
  }
}
const stop = (
  reason: OrderFailureReason,
  extra: {
    messageId?: string;
    unconfirmed?: boolean;
    rpcError?: { code: number; reason: string | null };
  } = {},
): never => {
  throw new Stop({
    ok: false,
    reason,
    unconfirmed: extra.unconfirmed ?? false,
    ...(extra.messageId !== undefined ? { messageId: extra.messageId } : {}),
    ...(extra.rpcError !== undefined ? { rpcError: extra.rpcError } : {}),
  });
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

/** The buyer's own agreed terms: its negotiation row and its agreed offer (FR-016). */
function agreedSnapshotOf(db: AgentStore['db'], n: BuyerNegotiation): AgreedSnapshot {
  const offer =
    n.current_offer_id === null
      ? undefined
      : (getOffer(db, n.negotiation_id, n.current_offer_id) as OfferRow | undefined);
  return {
    productId: n.product_id,
    productName: offer?.product_name ?? '',
    unit: offer?.unit ?? '',
    quantity: n.quantity,
    unitPriceCents: n.agreed_unit_price_cents ?? 0,
    totalCents: n.agreed_total_cents ?? 0,
  };
}

export function createOrderClient(options: OrderClientOptions) {
  const { config, store } = options;
  if (config.ownerCredential === undefined) {
    throw new ConfigError(
      'AEN_OWNER_CREDENTIAL is required to order (set it in the personal --config file)',
    );
  }
  const egress: Egress = createEgress({
    profile: config.profile,
    localDevelopmentEnabled: config.localDevelopmentEnabled,
    ...(options.onEgress !== undefined ? { onRequest: options.onEgress } : {}),
  });
  const registry = new RegistryClient({ baseUrl: config.registryUrl, egress });
  const tokens = new TokenClient({
    issuerUrl: config.issuerUrl,
    egress,
    agentId: config.agentId,
    ownerCredential: config.ownerCredential,
    now: () => store.now(),
  });
  const localAllowed = config.localDevelopmentEnabled && !isProductionLike(config.profile);
  const agreedSnapshot = (n: BuyerNegotiation) => agreedSnapshotOf(store.db, n);
  let rpcCounter = 0;

  /** Appends one event in its own short transaction (never across a network call). */
  const event = (
    type: EventType,
    negotiationId: string,
    summary: Record<string, unknown>,
    messageId: string | null = null,
  ): void =>
    void store.transaction(() => appendEvent(store, { type, negotiationId, messageId, summary }));

  /** Steps 1–3: ACTIVE check and endpoint, live card check, token. */
  async function prepare(n: BuyerNegotiation): Promise<{ endpoint: string; token: string }> {
    const profile = await registry.getActiveProfile(n.seller_agent_id);
    if (!profile.ok) {
      const notActive = profile.code === 'NOT_FOUND';
      event('ACTIVE_CHECK_FAILED', n.negotiation_id, {
        counterpartAgentId: n.seller_agent_id,
        reason: notActive ? 'NOT_ACTIVE' : profile.code,
      });
      return stop(
        notActive
          ? 'COUNTERPART_NOT_ACTIVE'
          : profile.code === 'UNAUTHORIZED'
            ? 'REGISTRY_UNAVAILABLE'
            : profile.code,
      );
    }
    event('ACTIVE_CHECK_PASSED', n.negotiation_id, { counterpartAgentId: n.seller_agent_id });
    const endpoint = selectEndpoint(profile.value, {
      profile: config.profile,
      localDevelopmentEnabled: config.localDevelopmentEnabled,
    });
    const origin = normalizeOrigin(profile.value.origin, { localDevelopmentEnabled: localAllowed });
    if (endpoint === null || !origin.ok) return stop('NO_QUALIFYING_INTERFACE');
    const card = await checkLiveCard(
      { egress, store },
      {
        negotiationId: n.negotiation_id,
        sellerAgentId: n.seller_agent_id,
        origin: origin.origin.canonicalOrigin,
        endpointUrl: endpoint,
      },
    );
    if (!card.ok) return stop(card.reason);
    const token = await tokens.getToken(n.seller_agent_id);
    if (!token.ok) {
      event('TOKEN_REFUSED', n.negotiation_id, {
        audienceAgentId: n.seller_agent_id,
        reason: token.reason,
      });
      return stop(token.reason);
    }
    event('TOKEN_OBTAINED', n.negotiation_id, {
      audienceAgentId: n.seller_agent_id,
      expiresAt: token.expiresAt.toISOString(),
    });
    return { endpoint, token: token.token.reveal() };
  }

  function agreement(negotiationId: string): BuyerNegotiation {
    const n = getBuyerNegotiation(store.db, negotiationId);
    if (n === undefined) return stop('NEGOTIATION_UNKNOWN');
    if (n.task_id === null || n.context_id === null) return stop('NO_SELLER_TASK');
    return n;
  }

  /** Steps 5–6: transmit the recorded body and validate the answer. */
  async function transmit(
    n: BuyerNegotiation,
    target: { endpoint: string; token: string },
    messageId: string,
    body: string,
    requestType: OrderBuyerPayload['type'],
  ): Promise<SendResult> {
    const request = {
      method: 'POST' as const,
      url: target.endpoint, // from the Registry's verified card copy, never from a payload or card
      headers: {
        authorization: `Bearer ${target.token}`,
        'a2a-version': '1.0',
        'a2a-extensions': ORDER_A2A_EXTENSIONS_HEADER,
      },
      body,
    };
    let response;
    for (let attempt = 1; ; attempt++) {
      try {
        response = await egress.request(request);
        break;
      } catch {
        if (attempt >= 2) {
          event(
            'ORDER_REQUEST_UNCONFIRMED',
            n.negotiation_id,
            { requestType, failure: 'SELLER_UNREACHABLE' },
            messageId,
          );
          return stop('SELLER_UNREACHABLE', { messageId, unconfirmed: true });
        }
      }
    }
    const close = (recorded: unknown, summary: Record<string, unknown>) =>
      store.transaction((db) => {
        db.prepare('UPDATE outbound_message SET response_json = ? WHERE message_id = ?').run(
          JSON.stringify(recorded),
          messageId,
        );
        appendEvent(store, {
          type: 'MESSAGE_RECEIVED',
          negotiationId: n.negotiation_id,
          messageId,
          summary,
        });
      });
    if ([401, 403, 503].includes(response.statusCode)) {
      // Refused before any processing (Feature 002 auth / fail-closed ACTIVE check): definitive.
      close(
        { httpStatus: response.statusCode },
        { payloadType: 'HTTP_REFUSAL', status: response.statusCode },
      );
      return stop(response.statusCode === 503 ? 'SELLER_UNAVAILABLE' : 'SELLER_AUTH_REJECTED', {
        messageId,
      });
    }
    const invalid = (): never => {
      event(
        'ORDER_REQUEST_UNCONFIRMED',
        n.negotiation_id,
        { requestType, failure: 'INVALID_SELLER_RESPONSE' },
        messageId,
      );
      return stop('INVALID_SELLER_RESPONSE', { messageId, unconfirmed: true });
    };
    if (response.statusCode !== 200) return invalid();
    const json = jsonBody(response);
    if (!isObject(json)) return invalid();
    if (json['error'] !== undefined) {
      const e = json['error'] as { code?: unknown; data?: { reason?: unknown }[] };
      const rpcError = {
        code: typeof e.code === 'number' ? e.code : 0,
        reason: typeof e.data?.[0]?.reason === 'string' ? e.data[0].reason : null,
      };
      // JSON-RPC errors are never stored by the seller: the request was not processed. Definitive.
      close(json, { payloadType: 'ERROR', code: rpcError.code, reason: rpcError.reason });
      return stop('SELLER_REFUSED_MESSAGE', { messageId, rpcError });
    }
    const result = json['result'];
    if (validateA2A('Send Message Response', result).ok !== true) return invalid();
    const task = (result as { task?: unknown }).task;
    if (!isObject(task) || !isObject(task['status'])) return invalid();
    const status = task['status'];
    const message = status['message'];
    if (!isObject(message) || message['role'] !== 'ROLE_AGENT') return invalid();
    const ext = message['extensions'];
    if (!Array.isArray(ext) || ext.length !== 1 || ext[0] !== ORDER_EXTENSION_URI) return invalid();
    const parts = message['parts'];
    if (!Array.isArray(parts) || parts.length !== 1 || !isObject(parts[0])) return invalid();
    const part = parts[0];
    if (part['mediaType'] !== 'application/json') return invalid();
    const validation = validateOrderPayload(part['data']);
    if (!validation.ok || validation.payload.type !== 'ORDER_RESPONSE') return invalid();
    const payload = validation.payload;
    const state = status['state'];
    const pairs =
      (state === 'TASK_STATE_COMPLETED' && COMPLETED_RESULTS.has(payload.result)) ||
      (state === 'TASK_STATE_REJECTED' && REJECTED_RESULTS.has(payload.result));
    if (
      !pairs ||
      !RESULTS_BY_REQUEST[requestType].has(payload.result) ||
      payload.negotiationId !== n.negotiation_id ||
      payload.inResponseTo !== requestType ||
      (payload.order !== undefined && payload.order.negotiationId !== n.negotiation_id) ||
      task['contextId'] !== n.context_id ||
      typeof task['id'] !== 'string' ||
      task['id'] === n.task_id
    ) {
      return invalid();
    }
    close(json, {
      payloadType: 'ORDER_RESPONSE',
      inResponseTo: payload.inResponseTo,
      result: payload.result,
      reason: payload.reason ?? null,
      taskState: state,
    });
    return {
      ok: true,
      messageId,
      taskId: task['id'],
      taskState: state as 'TASK_STATE_COMPLETED' | 'TASK_STATE_REJECTED',
      response: payload,
    };
  }

  /**
   * Records the seller's answer to a PLACE_ORDER (a first send or a reconciliation resend) in the
   * copy, and returns what the owner is told (T033; T056 reuses it for `status`).
   */
  function applyPlaceAnswer(n: BuyerNegotiation, sent: SendResult): PlaceResult {
    const negotiationId = n.negotiation_id;
    if (!sent.ok) {
      if (sent.messageId === undefined) return { status: 'NOT_SENT', reason: sent.reason };
      if (sent.unconfirmed)
        return { status: 'UNCONFIRMED', reason: sent.reason, messageId: sent.messageId };
      // A definitive answer without processing: nothing was recorded by the seller. -32001 is the
      // uniform NEGOTIATION_NOT_FOUND refusal (T040) → REFUSED; any other received error (HTTP
      // 401/403/503, other JSON-RPC errors) is a technical FAILED observation. Either way the copy
      // stays orderable (a later attempt uses a new messageId); neither is resent automatically.
      const reason = sent.rpcError?.reason ?? sent.reason;
      const refusal = sent.rpcError?.code === -32001 && reason === 'NEGOTIATION_NOT_FOUND';
      store.transaction(() => {
        if (refusal) recordRefused(store, negotiationId, reason);
        else recordFailed(store, negotiationId);
        appendEvent(store, {
          type: refusal ? 'ORDER_REFUSED' : 'ORDER_REQUEST_FAILED',
          negotiationId,
          messageId: sent.messageId ?? null,
          summary: {
            requestType: 'PLACE_ORDER',
            reason,
            code: sent.rpcError?.code ?? null,
            ...(refusal ? { refusal } : {}),
          },
        });
      });
      return refusal ? { status: 'REFUSED', reason } : { status: 'FAILED', reason };
    }
    const response = sent.response;
    if (response.result === 'REFUSED') {
      const reason = response.reason ?? 'REFUSED';
      store.transaction(() => {
        recordRefused(store, negotiationId, reason);
        appendEvent(store, {
          type: 'ORDER_REFUSED',
          negotiationId,
          messageId: sent.messageId,
          summary: { requestType: 'PLACE_ORDER', reason },
        });
      });
      return { status: 'REFUSED', reason };
    }
    const order = response.order as OrderView; // PLACED and ALREADY_ORDERED always carry it
    const mismatches: Mismatch[] = [...compareWithAgreement(agreedSnapshot(n), order)];
    // OD-6: an answer naming another order than the one the buyer already holds, or one that
    // contradicts a confirmed cancellation, is a dispute; the existing copy is not overwritten.
    const held = getBuyerOrder(store.db, negotiationId);
    const otherOrder =
      held?.order_id !== null && held?.order_id !== undefined && held.order_id !== order.orderId;
    if (otherOrder)
      mismatches.push({
        field: 'orderId',
        agreed: held.order_id as string,
        reported: order.orderId,
      });
    const staleStatus = compareStatus(
      {
        observed: held?.observed_status ?? null,
        cancelConfirmed: held?.cancel_state === 'CONFIRMED',
      },
      order.status,
    );
    if (staleStatus !== undefined) mismatches.push(staleStatus);
    store.transaction(() => {
      // A contradiction never overwrites an order the buyer already holds (OD-6); a first answer
      // that is itself inconsistent is recorded as the seller's reported values, then disputed.
      const holdsOrder = held?.order_id !== null && held?.order_id !== undefined;
      if (!(holdsOrder && mismatches.length > 0))
        recordObservedOrder(store, negotiationId, order, {
          ...(response.result === 'PLACED' ? { creationTaskId: sent.taskId } : {}),
          ...(response.orderWindowEndsAt !== undefined
            ? { orderWindowEndsAt: response.orderWindowEndsAt }
            : {}),
        });
      if (mismatches.length > 0) {
        recordDispute(store, negotiationId, mismatches);
        appendEvent(store, {
          type: 'ORDER_DISPUTED',
          negotiationId,
          orderId: order.orderId,
          summary: { reason: 'ORDER_TERMS_MISMATCH', mismatches },
        });
      } else {
        appendEvent(store, {
          type: 'ORDER_CONFIRMED',
          negotiationId,
          orderId: order.orderId,
          summary: {
            result: response.result,
            status: order.status,
            productId: order.productId,
            quantity: order.quantity,
            unitPriceCents: order.unitPrice.amountCents,
            totalCents: order.totalPrice.amountCents,
            placedAt: order.placedAt,
          },
        });
      }
    });
    if (mismatches.length > 0) return { status: 'DISPUTED', order, mismatches };
    return {
      status: response.result === 'PLACED' ? 'PLACED' : 'ALREADY_ORDERED',
      order,
      ...(response.orderWindowEndsAt !== undefined
        ? { orderWindowEndsAt: response.orderWindowEndsAt }
        : {}),
    };
  }

  /**
   * T066: records the seller's answer to a CANCEL_ORDER (a first send or a reconciliation resend).
   * The copy follows only a consistent, validated answer; a contradiction (another order ID, terms
   * that differ from the agreement, or an order not reported CANCELED) is a dispute and the copy
   * keeps its values (OD-6, FR-016).
   */
  function applyCancelAnswer(n: BuyerNegotiation, sent: SendResult): CancelResult {
    const negotiationId = n.negotiation_id;
    if (!sent.ok) {
      if (sent.messageId === undefined) return { status: 'NOT_SENT', reason: sent.reason };
      if (sent.unconfirmed)
        return { status: 'UNCONFIRMED', reason: sent.reason, messageId: sent.messageId };
      // A definitive answer without processing (JSON-RPC errors and HTTP refusals are not stored).
      const reason = sent.rpcError?.reason ?? sent.reason;
      // Only the seller's own -32001 ORDER_NOT_FOUND is a refusal; every other received definitive
      // error (HTTP 401/403/503, other JSON-RPC errors) is a buyer-side FAILED observation (OD-6).
      // Neither is auto-resent; the owner may retry with a new messageId.
      const refusal = sent.rpcError?.code === -32001 && reason === 'ORDER_NOT_FOUND';
      store.transaction(() => {
        setCancelState(store, negotiationId, refusal ? 'REFUSED' : 'FAILED');
        appendEvent(store, {
          type: refusal ? 'ORDER_REFUSED' : 'ORDER_REQUEST_FAILED',
          negotiationId,
          orderId: getBuyerOrder(store.db, negotiationId)?.order_id ?? null,
          messageId: sent.messageId ?? null,
          summary: {
            requestType: 'CANCEL_ORDER',
            reason,
            code: sent.rpcError?.code ?? null,
            ...(refusal ? { refusal } : {}),
          },
        });
      });
      return refusal ? { status: 'REFUSED', reason } : { status: 'FAILED', reason };
    }
    const response = sent.response;
    const order = response.order as OrderView; // CANCELED and ALREADY_CANCELED always carry it
    const copy = getBuyerOrder(store.db, negotiationId);
    const mismatches: Mismatch[] = [...compareWithAgreement(agreedSnapshot(n), order)];
    if (copy?.order_id !== null && copy?.order_id !== undefined && copy.order_id !== order.orderId)
      mismatches.push({ field: 'orderId', agreed: copy.order_id, reported: order.orderId });
    if (order.status !== 'CANCELED')
      mismatches.push({ field: 'status', agreed: 'CANCELED', reported: order.status });
    if (mismatches.length > 0) {
      store.transaction(() => {
        if (sameDispute(getBuyerOrder(store.db, negotiationId), mismatches)) return;
        recordDispute(store, negotiationId, mismatches);
        appendEvent(store, {
          type: 'ORDER_DISPUTED',
          negotiationId,
          orderId: copy?.order_id ?? order.orderId,
          messageId: sent.messageId,
          summary: {
            ...(mismatches.some((m) => m.field !== 'status' && m.field !== 'orderId')
              ? { reason: 'ORDER_TERMS_MISMATCH' }
              : {}),
            requestType: 'CANCEL_ORDER',
            mismatches,
          },
        });
      });
      return { status: 'DISPUTED', order, mismatches };
    }
    store.transaction(() => {
      recordObservedOrder(store, negotiationId, order, {});
      setCancelState(
        store,
        negotiationId,
        'CONFIRMED',
        response.result === 'CANCELED' ? sent.taskId : undefined,
      );
      appendEvent(store, {
        type: 'ORDER_CANCELED',
        negotiationId,
        orderId: order.orderId,
        messageId: sent.messageId,
        summary: { result: response.result, canceledAt: order.canceledAt ?? null },
      });
    });
    return {
      status: response.result === 'CANCELED' ? 'CANCELED' : 'ALREADY_CANCELED',
      order,
    };
  }

  async function guarded(run: () => Promise<SendResult>): Promise<SendResult> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof Stop) return error.result;
      throw error;
    }
  }

  return {
    /** Sends one new order message (a new messageId) through the full pipeline. */
    send(
      negotiationId: string,
      payload: OrderBuyerPayload,
      opts: SendOptions = {},
    ): Promise<SendResult> {
      return guarded(async () => {
        const n = agreement(negotiationId);
        const target = await prepare(n);
        const messageId = newId();
        const message = buildOrderUserMessage(payload, {
          messageId,
          contextId: n.context_id as string,
          referenceTaskIds: [n.task_id as string],
        });
        const body = JSON.stringify({
          jsonrpc: '2.0',
          id: `${negotiationId}:order:${++rpcCounter}`,
          method: 'SendMessage',
          params: sendMessageParams(message),
        });
        const endpointChanged = target.endpoint !== n.endpoint_url;
        store.transaction((db) => {
          db.prepare(
            'INSERT INTO outbound_message (message_id, negotiation_id, payload_json, created_at) VALUES (?, ?, ?, ?)',
          ).run(messageId, negotiationId, body, store.nowIso());
          appendEvent(store, {
            type: 'ORDER_REQUESTED',
            negotiationId,
            messageId,
            summary: { requestType: payload.type, endpointChanged },
          });
          appendEvent(store, {
            type: 'MESSAGE_SENT',
            negotiationId,
            messageId,
            summary: { payloadType: payload.type },
          });
          opts.onRecorded?.(store);
        });
        return transmit(n, target, messageId, body, payload.type);
      });
    },

    /**
     * D-051 reconciliation: resends a stored, unconfirmed order message byte-for-byte (same
     * messageId) after a fresh ACTIVE, card and token check. The seller replays or processes it.
     */
    resend(negotiationId: string, messageId: string): Promise<SendResult> {
      return guarded(async () => {
        const n = agreement(negotiationId);
        const row = store.db
          .prepare(
            'SELECT payload_json, response_json FROM outbound_message WHERE message_id = ? AND negotiation_id = ?',
          )
          .get(messageId, negotiationId) as
          { payload_json: string; response_json: string | null } | undefined;
        if (row === undefined || row.response_json !== null) return stop('MESSAGE_NOT_FOUND');
        const stored = JSON.parse(row.payload_json) as {
          params?: { message?: { parts?: { data?: { type?: unknown } }[] } };
        };
        const type = stored.params?.message?.parts?.[0]?.data?.type;
        if (type !== 'PLACE_ORDER' && type !== 'CANCEL_ORDER' && type !== 'GET_ORDER')
          return stop('MESSAGE_NOT_FOUND');
        const target = await prepare(n);
        event('ORDER_REQUESTED', negotiationId, { requestType: type, resend: true }, messageId);
        return transmit(n, target, messageId, row.payload_json, type);
      });
    },

    /**
     * T033 (US1): the buyer owner's explicit order request for one AGREED agreement (FR-001). The
     * request names only the agreement (FR-002). The copy is written only from the seller's answer;
     * the reported terms are compared with the buyer's own agreement (FR-016).
     */
    async place(negotiationId: string): Promise<PlaceResult> {
      const n = getBuyerNegotiation(store.db, negotiationId);
      if (n === undefined) return { status: 'NOT_SENT', reason: 'NEGOTIATION_UNKNOWN' };
      if (n.state !== 'AGREED') return { status: 'NOT_SENT', reason: 'NEGOTIATION_NOT_AGREED' };
      const copy = getBuyerOrder(store.db, negotiationId);
      if (copy?.request_state === 'DISPUTED')
        return {
          status: 'NOT_SENT',
          reason: 'ORDER_DISPUTED',
          ...(copy.order_id !== null ? { orderId: copy.order_id } : {}),
        };
      if (copy?.order_id !== null && copy?.order_id !== undefined)
        return { status: 'NOT_SENT', reason: 'ALREADY_ORDERED', orderId: copy.order_id };
      if (this.unconfirmed(negotiationId).length > 0)
        return { status: 'NOT_SENT', reason: 'UNCONFIRMED_REQUEST_PENDING' };

      const sent = await this.send(
        negotiationId,
        {
          contract: 'aen.order',
          version: '1.0',
          type: 'PLACE_ORDER',
          negotiationId,
          truthLabel: 'LIVE',
        },
        { onRecorded: (s) => recordRequested(s, negotiationId) },
      );
      return applyPlaceAnswer(n, sent);
    },

    /**
     * Stored state-changing order messages (PLACE_ORDER, CANCEL_ORDER) of an agreement that have no
     * definitive answer yet, oldest first. An unanswered GET_ORDER is read-only: it is not pending.
     */
    unconfirmed(negotiationId: string): string[] {
      return (
        store.db
          .prepare(
            `SELECT message_id FROM outbound_message WHERE negotiation_id = ? AND response_json IS NULL
               AND json_extract(payload_json, '$.params.message.parts[0].data.contract') = 'aen.order'
               AND json_extract(payload_json, '$.params.message.parts[0].data.type') IN ${STATE_CHANGING}
             ORDER BY created_at, rowid`,
          )
          .all(negotiationId) as { message_id: string }[]
      ).map((r) => r.message_id);
    },

    /**
     * T066 (US7): the buyer owner's cancellation of the agreement's confirmed order (OD-2, FR-020).
     * A CANCEL_ORDER business request in a new task, carrying only the negotiation and order IDs.
     */
    async cancel(negotiationId: string): Promise<CancelResult> {
      const n = getBuyerNegotiation(store.db, negotiationId);
      if (n === undefined) return { status: 'NOT_SENT', reason: 'NEGOTIATION_UNKNOWN' };
      const copy = getBuyerOrder(store.db, negotiationId);
      const orderId = copy?.order_id ?? null;
      if (copy === undefined || orderId === null)
        return { status: 'NOT_SENT', reason: 'NO_CONFIRMED_ORDER' };
      if (copy.cancel_state === 'CONFIRMED' && copy.observed_status === 'CANCELED')
        return { status: 'CANCELED_EARLIER', orderId, canceledAt: copy.canceled_at };
      if (unconfirmedOf(negotiationId, 'CANCEL_ORDER').length > 0)
        return { status: 'NOT_SENT', reason: 'CANCEL_UNCONFIRMED_PENDING' };

      const sent = await this.send(
        negotiationId,
        {
          contract: 'aen.order',
          version: '1.0',
          type: 'CANCEL_ORDER',
          negotiationId,
          truthLabel: 'LIVE',
          orderId,
        },
        { onRecorded: (s) => setCancelState(s, negotiationId, 'REQUESTED') },
      );
      return applyCancelAnswer(n, sent);
    },

    /**
     * T056 (US5): `order status` — reconciliation, then the authoritative status (FR-017, FR-031).
     * 1. At most one stored-message resend: the oldest unconfirmed PLACE_ORDER, byte-identical with
     *    its messageId (D-051). Its answer is recorded exactly as for `place`.
     * 2. GET_ORDER with a new messageId. A FOUND or NO_ORDER answer updates the copy only where it
     *    agrees with what the buyer already knows; any contradiction (terms against the agreement,
     *    another order ID, a status the buyer could not have caused, or NO_ORDER for a confirmed
     *    order) is recorded as a dispute and the copy keeps its values (OD-6, FR-016).
     */
    async status(negotiationId: string): Promise<StatusResult> {
      const n = getBuyerNegotiation(store.db, negotiationId);
      if (n === undefined)
        return { status: 'NOT_SENT', reason: 'NEGOTIATION_UNKNOWN', pending: false };

      let reconciled: Reconciled | undefined;
      const [stored] = this.unconfirmed(negotiationId);
      const storedType = stored !== undefined ? storedRequestType(stored) : undefined;
      if (stored !== undefined && storedType === 'PLACE_ORDER') {
        const resent = await this.resend(negotiationId, stored);
        reconciled = {
          messageId: stored,
          requestType: 'PLACE_ORDER',
          result: applyPlaceAnswer(n, resent),
        };
      } else if (stored !== undefined && storedType === 'CANCEL_ORDER') {
        const resent = await this.resend(negotiationId, stored);
        reconciled = {
          messageId: stored,
          requestType: 'CANCEL_ORDER',
          result: applyCancelAnswer(n, resent),
        };
      }
      const extra = reconciled !== undefined ? { reconciled } : {};

      const sent = await this.send(negotiationId, {
        contract: 'aen.order',
        version: '1.0',
        type: 'GET_ORDER',
        negotiationId,
        truthLabel: 'LIVE',
      });
      const pending = this.unconfirmed(negotiationId).length > 0;
      if (!sent.ok) {
        if (sent.messageId === undefined)
          return { status: 'NOT_SENT', reason: sent.reason, pending, ...extra };
        if (sent.unconfirmed)
          return { status: 'UNCONFIRMED', reason: sent.reason, pending, ...extra };
        return {
          status: 'FAILED',
          reason: sent.rpcError?.reason ?? sent.reason,
          pending,
          ...extra,
        };
      }

      const response = sent.response;
      const copy = getBuyerOrder(store.db, negotiationId);
      const hasOrder = copy?.order_id !== null && copy?.order_id !== undefined;
      const order = response.result === 'FOUND' ? (response.order as OrderView) : undefined;
      const mismatches: Mismatch[] = [];
      if (order !== undefined) {
        mismatches.push(...compareWithAgreement(agreedSnapshot(n), order));
        if (hasOrder && copy?.order_id !== order.orderId)
          mismatches.push({
            field: 'orderId',
            agreed: copy?.order_id as string,
            reported: order.orderId,
          });
        const status = compareStatus(
          {
            observed: copy?.observed_status ?? null,
            cancelConfirmed: copy?.cancel_state === 'CONFIRMED',
          },
          order.status,
        );
        if (status !== undefined) mismatches.push(status);
      } else if (hasOrder) {
        mismatches.push({
          field: 'status',
          agreed: copy?.observed_status ?? 'PLACED',
          reported: 'NO_ORDER',
        });
      }

      store.transaction(() => {
        appendEvent(store, {
          type: 'ORDER_STATUS_OBSERVED',
          negotiationId,
          orderId: order?.orderId ?? null,
          messageId: sent.messageId,
          summary: { status: order?.status ?? 'NO_ORDER' },
        });
        // A consistent answer, or the first knowledge of the order, updates the copy. A copy that
        // already holds an order is never changed by a contradicting answer.
        if (order !== undefined && (!hasOrder || mismatches.length === 0)) {
          recordObservedOrder(store, negotiationId, order, {
            ...(response.orderWindowEndsAt !== undefined
              ? { orderWindowEndsAt: response.orderWindowEndsAt }
              : {}),
          });
        }
        if (
          mismatches.length > 0 &&
          !sameDispute(getBuyerOrder(store.db, negotiationId), mismatches)
        ) {
          recordDispute(store, negotiationId, mismatches);
          appendEvent(store, {
            type: 'ORDER_DISPUTED',
            negotiationId,
            orderId: copy?.order_id ?? order?.orderId ?? null,
            // FR-016's reason code covers term differences; every difference is listed either way.
            summary: {
              ...(mismatches.some((m) => m.field !== 'status' && m.field !== 'orderId')
                ? { reason: 'ORDER_TERMS_MISMATCH' }
                : {}),
              mismatches,
            },
          });
        }
      });

      const disputed = getBuyerOrder(store.db, negotiationId)?.request_state === 'DISPUTED';
      return order !== undefined
        ? { status: 'FOUND', order, disputed, mismatches, pending, ...extra }
        : { status: 'NO_ORDER', disputed, mismatches, pending, ...extra };
    },
  };

  /** Unconfirmed stored order messages of one request type, oldest first. */
  function unconfirmedOf(negotiationId: string, type: 'PLACE_ORDER' | 'CANCEL_ORDER'): string[] {
    return (
      store.db
        .prepare(
          `SELECT message_id FROM outbound_message WHERE negotiation_id = ? AND response_json IS NULL
             AND json_extract(payload_json, '$.params.message.parts[0].data.contract') = 'aen.order'
             AND json_extract(payload_json, '$.params.message.parts[0].data.type') = ?
           ORDER BY created_at, rowid`,
        )
        .all(negotiationId, type) as { message_id: string }[]
    ).map((r) => r.message_id);
  }

  /** The request type of a stored order message. */
  function storedRequestType(messageId: string): string | undefined {
    const row = store.db
      .prepare('SELECT payload_json FROM outbound_message WHERE message_id = ?')
      .get(messageId) as { payload_json: string } | undefined;
    if (row === undefined) return undefined;
    const body = JSON.parse(row.payload_json) as {
      params?: { message?: { parts?: { data?: { type?: unknown } }[] } };
    };
    const type = body.params?.message?.parts?.[0]?.data?.type;
    return typeof type === 'string' ? type : undefined;
  }
}

/** True when the copy already records exactly these differences (no repeated dispute event). */
function sameDispute(copy: BuyerOrderRow | undefined, mismatches: readonly Mismatch[]): boolean {
  return copy?.request_state === 'DISPUTED' && copy.mismatch_json === JSON.stringify(mismatches);
}

export type OrderClient = ReturnType<typeof createOrderClient>;
