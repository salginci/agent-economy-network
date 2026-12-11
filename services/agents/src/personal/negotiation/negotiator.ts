// Personal Agent negotiation client (Feature 002 T046, T055; FR-002–FR-005, FR-016, FR-019, FR-021,
// FR-023, C-008, C-012). The Personal Agent is client-only: it starts every exchange.
// For each outgoing message, in order:
//   1. an ACTIVE check of the counterpart through the Registry (C-008); not ACTIVE → FAILED /
//      COUNTERPART_NOT_ACTIVE, observed by the buyer only;
//   2. an agent token from the issuer (reused until fewer than 30 s remain);
//   3. the message is recorded in outbound_message (its messageId is reused on a retry, so a retry is
//      byte-identical) and sent to the endpoint selected from the Registry's verified card copy, through
//      the pinned egress. URLs in payloads are never contacted (FR-005);
//   4. the response is validated (A2A v1.0.1 shapes, the negotiation schema, and consistency with this
//      negotiation) before anything is recorded.
// Decisions use the shared deterministic rules (rules.ts). Failures are FAILED with a bounded reason;
// there is no automatic re-negotiation.
import type { Logger } from 'pino';
import { buildUserMessage, sendMessageParams } from '../../shared/a2a/messages.js';
import { validateA2A } from '../../shared/a2a/schema.js';
import type { PersonalConfig } from '../../shared/config.js';
import { ConfigError } from '../../shared/config.js';
import { createEgress, jsonBody, type Egress } from '../../shared/egress.js';
import { appendEvent } from '../../shared/events.js';
import type { EventType } from '../../shared/eventTypes.js';
import { newId } from '../../shared/ids.js';
import {
  NEGOTIATION_EXTENSION_URI,
  OFFER_VALIDITY_MS,
  OUTCOME_NOTICE,
  usd,
  validateNegotiationPayload,
  type AgreedTerms,
  type BuyerPayload,
  type OfferPayload,
  type Outcome,
  type OutcomePayload,
} from '../../shared/negotiation/contract.js';
import { getOffer, insertOffer, type OfferRow } from '../../shared/negotiation/records.js';
import { buyerDecide } from '../../shared/negotiation/rules.js';
import { RegistryClient } from '../../shared/registryClient.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import { discoverCounterpart, type Counterpart } from '../discovery.js';
import { getLimit, type BuyerLimit } from '../limits.js';
import { TokenClient } from '../tokenClient.js';
import {
  getBuyerNegotiation,
  insertBuyerNegotiation,
  updateBuyerNegotiation,
  type BuyerNegotiation,
} from './repository.js';

export type FailureReason =
  | 'COUNTERPART_NOT_ACTIVE'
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

export interface NegotiationResult {
  readonly negotiationId: string;
  readonly outcome: Outcome;
  readonly reason: string | null;
  readonly observedBy: 'BOTH' | 'BUYER_ONLY';
  readonly agreedTerms?: AgreedTerms;
}

export type RunResult =
  | ({ readonly ok: true } & NegotiationResult)
  | {
      readonly ok: false;
      readonly negotiationId: string;
      readonly kind: 'NO_LIMITS' | 'NO_COUNTERPART';
      readonly reason: string;
    };

export type QuoteResult =
  | { readonly ok: true; readonly negotiationId: string; readonly offer: OfferPayload }
  | ({ readonly ok: false } & {
      readonly negotiationId: string;
      readonly reason: string;
      readonly outcome?: Outcome;
    });

/** Why a buyer cancellation was not completed. The negotiation's state is left unchanged. */
export type CancelFailure =
  | 'UNKNOWN_NEGOTIATION'
  | 'NEGOTIATION_FINAL'
  | 'NO_SELLER_TASK'
  | 'COUNTERPART_NOT_ACTIVE'
  | 'TOKEN_REFUSED'
  | 'ISSUER_UNAVAILABLE'
  | 'SELLER_UNREACHABLE'
  | 'SELLER_AUTH_REJECTED'
  | 'SELLER_UNAVAILABLE'
  | 'TASK_NOT_CANCELABLE'
  | 'TASK_NOT_FOUND'
  | 'SELLER_REFUSED_MESSAGE'
  | 'INVALID_SELLER_RESPONSE'
  | 'REGISTRY_RATE_LIMITED'
  | 'REGISTRY_UNAVAILABLE'
  | 'REGISTRY_INVALID_RESPONSE';

export type CancelResult =
  | {
      readonly ok: true;
      readonly negotiationId: string;
      readonly alreadyCanceled: boolean;
      readonly result: NegotiationResult;
    }
  | {
      readonly ok: false;
      readonly negotiationId: string;
      readonly reason: CancelFailure;
      readonly state: string | null;
    };

export interface NegotiatorOptions {
  readonly config: PersonalConfig;
  readonly store: AgentStore;
  readonly logger?: Logger;
  /** Observation only (logs, test spies) of every outbound request. */
  readonly onEgress?: (method: string, url: string) => void;
}

class Failed extends Error {
  public constructor(public readonly reason: FailureReason) {
    super(reason);
  }
}

class Finished extends Error {
  public constructor(public readonly result: NegotiationResult) {
    super('finished');
  }
}

const PAIRING: Readonly<Record<string, string>> = {
  OFFER: 'TASK_STATE_INPUT_REQUIRED',
};

export function createPersonalNegotiator(options: NegotiatorOptions) {
  const { config, store } = options;
  if (config.ownerCredential === undefined) {
    throw new ConfigError(
      'AEN_OWNER_CREDENTIAL is required to negotiate (set it in the personal --config file)',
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
  let rpcCounter = 0;

  const event = (
    type: EventType,
    negotiationId: string,
    summary: Record<string, unknown>,
    messageId: string | null = null,
  ): void =>
    void store.transaction(() => appendEvent(store, { type, negotiationId, messageId, summary }));

  const current = (negotiationId: string): BuyerNegotiation =>
    getBuyerNegotiation(store.db, negotiationId) as BuyerNegotiation;

  function finish(
    n: BuyerNegotiation,
    outcome: Outcome,
    reason: string | null,
    observedBy: 'BOTH' | 'BUYER_ONLY',
    agreed?: AgreedTerms,
    taskState?: string,
  ): NegotiationResult {
    store.transaction(() => {
      updateBuyerNegotiation(store.db, n.negotiation_id, {
        state: outcome,
        outcome,
        outcome_reason: reason,
        outcome_observed_by: observedBy,
        ...(taskState !== undefined ? { task_state: taskState } : {}),
        ...(agreed !== undefined
          ? {
              agreed_unit_price_cents: agreed.unitPrice.amountCents,
              agreed_total_cents: agreed.totalPrice.amountCents,
              current_offer_id: agreed.offerId,
            }
          : {}),
        updated_at: store.nowIso(),
      });
      appendEvent(store, {
        type: 'NEGOTIATION_STATE_CHANGED',
        negotiationId: n.negotiation_id,
        summary: {
          from: n.state,
          to: outcome,
          taskState: taskState ?? n.task_state,
          round: n.buyer_rounds_used,
        },
      });
      appendEvent(store, {
        type: 'NEGOTIATION_FINISHED',
        negotiationId: n.negotiation_id,
        summary: {
          outcome,
          reason,
          observedBy,
          ...(agreed !== undefined ? { agreedTerms: agreed } : {}),
          inventoryChanged: false,
          notice: OUTCOME_NOTICE,
        },
      });
    });
    return {
      negotiationId: n.negotiation_id,
      outcome,
      reason,
      observedBy,
      ...(agreed !== undefined ? { agreedTerms: agreed } : {}),
    };
  }

  /** Sends one message (with the pre-send ACTIVE check and token) and returns the validated response. */
  async function exchange(
    negotiationId: string,
    payload: BuyerPayload,
  ): Promise<{ state: string; payload: OfferPayload | OutcomePayload }> {
    const n = current(negotiationId);
    // 1. ACTIVE check immediately before every outgoing message (C-008).
    const active = await registry.isActive(n.seller_agent_id);
    if (!active.ok) {
      event('ACTIVE_CHECK_FAILED', negotiationId, {
        counterpartAgentId: n.seller_agent_id,
        reason: active.code,
      });
      throw new Failed(
        active.code === 'NOT_FOUND' || active.code === 'UNAUTHORIZED'
          ? 'REGISTRY_UNAVAILABLE'
          : active.code,
      );
    }
    if (!active.value) {
      event('ACTIVE_CHECK_FAILED', negotiationId, {
        counterpartAgentId: n.seller_agent_id,
        reason: 'NOT_ACTIVE',
      });
      throw new Failed('COUNTERPART_NOT_ACTIVE');
    }
    event('ACTIVE_CHECK_PASSED', negotiationId, { counterpartAgentId: n.seller_agent_id });

    // 2. Token (the token itself is never recorded).
    const token = await tokens.getToken(n.seller_agent_id);
    if (!token.ok) {
      event('TOKEN_REFUSED', negotiationId, {
        audienceAgentId: n.seller_agent_id,
        reason: token.reason,
      });
      throw new Failed(token.reason);
    }
    event('TOKEN_OBTAINED', negotiationId, {
      audienceAgentId: n.seller_agent_id,
      expiresAt: token.expiresAt.toISOString(),
    });

    // 3. Record, then send. A retry reuses the identical body (same messageId).
    const messageId = newId();
    const message = buildUserMessage(payload, {
      messageId,
      ...(n.task_id !== null ? { taskId: n.task_id } : {}),
      ...(n.context_id !== null ? { contextId: n.context_id } : {}),
    });
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: `${negotiationId}:${++rpcCounter}`,
      method: 'SendMessage',
      params: sendMessageParams(message),
    });
    store.transaction((db) => {
      db.prepare(
        'INSERT INTO outbound_message (message_id, negotiation_id, payload_json, created_at) VALUES (?, ?, ?, ?)',
      ).run(messageId, negotiationId, body, store.nowIso());
      appendEvent(store, {
        type: 'MESSAGE_SENT',
        negotiationId,
        messageId,
        summary: sentSummary(payload),
      });
    });
    const request = {
      method: 'POST' as const,
      url: n.endpoint_url, // from the Registry's verified card copy (FR-003, FR-004)
      headers: {
        authorization: `Bearer ${token.token.reveal()}`,
        'a2a-version': '1.0',
        'a2a-extensions': NEGOTIATION_EXTENSION_URI,
      },
      body,
    };
    let response;
    for (let attempt = 1; ; attempt++) {
      try {
        response = await egress.request(request);
        break;
      } catch {
        if (attempt >= 2) throw new Failed('SELLER_UNREACHABLE');
      }
    }
    if (response.statusCode === 401 || response.statusCode === 403)
      throw new Failed('SELLER_AUTH_REJECTED');
    if (response.statusCode === 503) throw new Failed('SELLER_UNAVAILABLE');
    if (response.statusCode !== 200) throw new Failed('INVALID_SELLER_RESPONSE');
    const json = jsonBody(response) as Record<string, unknown> | undefined;
    if (json === undefined) throw new Failed('INVALID_SELLER_RESPONSE');
    if (json['error'] !== undefined) {
      const code = (json['error'] as { code?: unknown }).code;
      event(
        'MESSAGE_RECEIVED',
        negotiationId,
        { payloadType: 'ERROR', code: typeof code === 'number' ? code : null },
        null,
      );
      throw new Failed('SELLER_REFUSED_MESSAGE');
    }

    // 4. Validate the response before recording it.
    const result = json['result'];
    if (validateA2A('Send Message Response', result).ok !== true)
      throw new Failed('INVALID_SELLER_RESPONSE');
    const task = (
      result as {
        task?: {
          id: string;
          contextId: string;
          status: {
            state: string;
            message?: {
              role: string;
              messageId: string;
              parts: { data?: unknown; mediaType?: string }[];
            };
          };
        };
      }
    ).task;
    const statusMessage = task?.status.message;
    if (
      task === undefined ||
      statusMessage === undefined ||
      statusMessage.role !== 'ROLE_AGENT' ||
      statusMessage.parts.length !== 1
    ) {
      throw new Failed('INVALID_SELLER_RESPONSE');
    }
    const part = statusMessage.parts[0] as { data?: unknown; mediaType?: string };
    const validation = validateNegotiationPayload(part.data);
    if (part.mediaType !== 'application/json' || !validation.ok)
      throw new Failed('INVALID_SELLER_RESPONSE');
    const sellerPayload = validation.payload;
    if (sellerPayload.type !== 'OFFER' && sellerPayload.type !== 'OUTCOME')
      throw new Failed('INVALID_SELLER_RESPONSE');
    if (sellerPayload.negotiationId !== negotiationId) throw new Failed('INVALID_SELLER_RESPONSE');
    if (n.task_id !== null && (task.id !== n.task_id || task.contextId !== n.context_id))
      throw new Failed('INVALID_SELLER_RESPONSE');
    const expectedState = PAIRING[sellerPayload.type];
    if (
      expectedState !== undefined
        ? task.status.state !== expectedState
        : task.status.state === 'TASK_STATE_INPUT_REQUIRED'
    ) {
      throw new Failed('INVALID_SELLER_RESPONSE');
    }
    store.transaction((db) => {
      db.prepare('UPDATE outbound_message SET response_json = ? WHERE message_id = ?').run(
        JSON.stringify(json),
        messageId,
      );
      if (n.task_id === null) {
        updateBuyerNegotiation(db, negotiationId, {
          task_id: task.id,
          context_id: task.contextId,
          updated_at: store.nowIso(),
        });
      }
      appendEvent(store, {
        type: 'MESSAGE_RECEIVED',
        negotiationId,
        messageId: statusMessage.messageId,
        summary: receivedSummary(sellerPayload, task.status.state),
      });
    });
    return { state: task.status.state, payload: sellerPayload };
  }

  /** Records a seller OFFER after checking it against this negotiation. */
  function recordOffer(negotiationId: string, offer: OfferPayload, taskState: string): void {
    const n = current(negotiationId);
    const expectedRound = n.buyer_rounds_used;
    const consistent =
      offer.productId === n.product_id &&
      offer.quantity === n.quantity &&
      offer.round === expectedRound &&
      offer.totalPrice.amountCents === offer.unitPrice.amountCents * offer.quantity &&
      offer.isFinal === (offer.round === 3) &&
      (offer.round === 0 ||
        // a seller counter-response answers the counteroffer this agent sent in the same round
        (offer.inResponseTo !== undefined &&
          getOffer(store.db, negotiationId, offer.inResponseTo)?.kind === 'COUNTER_OFFER' &&
          getOffer(store.db, negotiationId, offer.inResponseTo)?.round === offer.round));
    if (!consistent) throw new Failed('INVALID_SELLER_RESPONSE');
    store.transaction((db) => {
      insertOffer(db, {
        negotiation_id: negotiationId,
        offer_id: offer.offerId,
        kind: 'OFFER',
        round: offer.round,
        in_response_to: offer.inResponseTo ?? null,
        is_final: offer.isFinal ? 1 : 0,
        product_id: offer.productId,
        product_name: offer.productName,
        unit: offer.unit,
        quantity: offer.quantity,
        unit_price_cents: offer.unitPrice.amountCents,
        total_cents: offer.totalPrice.amountCents,
        issued_at: offer.issuedAt,
        expires_at: offer.expiresAt,
      });
      updateBuyerNegotiation(db, negotiationId, {
        state: 'OFFERED',
        task_state: taskState,
        current_offer_id: offer.offerId,
        final_response_sent: offer.isFinal ? 1 : 0,
        updated_at: store.nowIso(),
      });
      appendEvent(store, {
        type: 'NEGOTIATION_STATE_CHANGED',
        negotiationId,
        summary: {
          from: n.state,
          to: 'OFFERED',
          taskState,
          round: offer.round,
          finalOffer: offer.isFinal,
        },
      });
    });
  }

  /** Records the seller OUTCOME; agreed terms must match an offer or counteroffer this agent holds. */
  function recordOutcome(
    negotiationId: string,
    outcome: OutcomePayload,
    taskState: string,
  ): NegotiationResult {
    const n = current(negotiationId);
    if (outcome.agreedTerms !== undefined) {
      const known = getOffer(store.db, negotiationId, outcome.agreedTerms.offerId);
      if (
        known === undefined ||
        known.unit_price_cents !== outcome.agreedTerms.unitPrice.amountCents ||
        known.total_cents !== outcome.agreedTerms.totalPrice.amountCents ||
        known.quantity !== outcome.agreedTerms.quantity
      ) {
        throw new Failed('INVALID_SELLER_RESPONSE');
      }
    }
    return finish(
      n,
      outcome.outcome,
      outcome.reason ?? null,
      'BOTH',
      outcome.agreedTerms,
      taskState,
    );
  }

  async function handleResponse(
    negotiationId: string,
    r: { state: string; payload: OfferPayload | OutcomePayload },
  ): Promise<OfferPayload> {
    if (r.payload.type === 'OUTCOME')
      throw new Finished(recordOutcome(negotiationId, r.payload, r.state));
    recordOffer(negotiationId, r.payload, r.state);
    return r.payload;
  }

  function failNow(negotiationId: string, reason: FailureReason): NegotiationResult {
    const n = current(negotiationId);
    return finish(n, 'FAILED', reason, 'BUYER_ONLY');
  }

  async function start(
    productId: string,
    quantity: number,
    requireLimit: boolean,
  ): Promise<
    | { ok: true; negotiationId: string; counterpart: Counterpart; limit: BuyerLimit | undefined }
    | { ok: false; negotiationId: string; kind: 'NO_LIMITS' | 'NO_COUNTERPART'; reason: string }
  > {
    const negotiationId = newId();
    const limit = getLimit(store, productId);
    if (limit === undefined && requireLimit)
      return { ok: false, negotiationId, kind: 'NO_LIMITS', reason: 'NO_BUYER_LIMIT' };
    const discovered = await discoverCounterpart(
      {
        registry,
        store,
        selfAgentId: config.agentId,
        profile: config.profile,
        localDevelopmentEnabled: config.localDevelopmentEnabled,
      },
      { negotiationId },
    );
    if (!discovered.ok)
      return { ok: false, negotiationId, kind: 'NO_COUNTERPART', reason: discovered.reason };
    store.transaction((db) =>
      insertBuyerNegotiation(
        db,
        {
          negotiation_id: negotiationId,
          seller_agent_id: discovered.counterpart.agentId,
          endpoint_url: discovered.counterpart.endpointUrl,
          seller_ownership_truth_label: discovered.counterpart.ownershipTruthLabel,
          product_id: productId,
          quantity,
        },
        store.nowIso(),
      ),
    );
    return { ok: true, negotiationId, counterpart: discovered.counterpart, limit };
  }

  const quotePayload = (
    negotiationId: string,
    productId: string,
    quantity: number,
  ): BuyerPayload => ({
    contract: 'aen.negotiation',
    version: '1.0',
    type: 'QUOTE_REQUEST',
    negotiationId,
    truthLabel: 'LIVE',
    productId,
    quantity,
  });

  /**
   * Buyer-initiated cancellation (T067): the owner's explicit decision, never an automatic reaction
   * to an interrupted process. Sends the standard A2A CancelTask for this agent's own task. The
   * negotiation becomes CANCELED only when the Market Agent returns a validated CANCELED task; on any
   * failure the existing state is left unchanged.
   */
  async function cancel(negotiationId: string): Promise<CancelResult> {
    const n = getBuyerNegotiation(store.db, negotiationId);
    const refuse = (reason: CancelFailure): CancelResult => ({
      ok: false,
      negotiationId,
      reason,
      state: n?.state ?? null,
    });
    if (n === undefined) return refuse('UNKNOWN_NEGOTIATION');
    if (n.state === 'CANCELED') {
      return {
        ok: true,
        negotiationId,
        alreadyCanceled: true,
        result: {
          negotiationId,
          outcome: 'CANCELED',
          reason: n.outcome_reason,
          observedBy: n.outcome_observed_by ?? 'BOTH',
        },
      };
    }
    if (n.outcome !== null) return refuse('NEGOTIATION_FINAL');
    if (n.task_id === null) return refuse('NO_SELLER_TASK');

    // FR-002: ACTIVE check of the counterpart before the outgoing message.
    const active = await registry.isActive(n.seller_agent_id);
    if (!active.ok) {
      event('ACTIVE_CHECK_FAILED', negotiationId, {
        counterpartAgentId: n.seller_agent_id,
        reason: active.code,
      });
      return refuse(
        active.code === 'NOT_FOUND' || active.code === 'UNAUTHORIZED'
          ? 'REGISTRY_UNAVAILABLE'
          : active.code,
      );
    }
    if (!active.value) {
      event('ACTIVE_CHECK_FAILED', negotiationId, {
        counterpartAgentId: n.seller_agent_id,
        reason: 'NOT_ACTIVE',
      });
      return refuse('COUNTERPART_NOT_ACTIVE');
    }
    event('ACTIVE_CHECK_PASSED', negotiationId, { counterpartAgentId: n.seller_agent_id });
    const token = await tokens.getToken(n.seller_agent_id);
    if (!token.ok) {
      event('TOKEN_REFUSED', negotiationId, {
        audienceAgentId: n.seller_agent_id,
        reason: token.reason,
      });
      return refuse(token.reason);
    }
    event('TOKEN_OBTAINED', negotiationId, {
      audienceAgentId: n.seller_agent_id,
      expiresAt: token.expiresAt.toISOString(),
    });

    const requestId = newId(); // recorded so the attempt is traceable; a retry resends the same body
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: `${negotiationId}:cancel`,
      method: 'CancelTask',
      params: { id: n.task_id },
    });
    store.transaction((db) => {
      appendEvent(store, {
        type: 'DECISION',
        negotiationId,
        summary: { decision: 'CANCEL', rule: 'OWNER_REQUESTED_CANCEL' },
      });
      db.prepare(
        'INSERT INTO outbound_message (message_id, negotiation_id, payload_json, created_at) VALUES (?, ?, ?, ?)',
      ).run(requestId, negotiationId, body, store.nowIso());
      appendEvent(store, {
        type: 'MESSAGE_SENT',
        negotiationId,
        messageId: requestId,
        summary: { payloadType: 'CANCEL_TASK', taskId: n.task_id },
      });
    });
    let response;
    for (let attempt = 1; ; attempt++) {
      try {
        response = await egress.request({
          method: 'POST',
          url: n.endpoint_url,
          headers: {
            authorization: `Bearer ${token.token.reveal()}`,
            'a2a-version': '1.0',
            'a2a-extensions': NEGOTIATION_EXTENSION_URI,
          },
          body,
        });
        break;
      } catch {
        if (attempt >= 2) return refuse('SELLER_UNREACHABLE');
      }
    }
    if (response.statusCode === 401 || response.statusCode === 403)
      return refuse('SELLER_AUTH_REJECTED');
    if (response.statusCode === 503) return refuse('SELLER_UNAVAILABLE');
    const json =
      response.statusCode === 200
        ? (jsonBody(response) as Record<string, unknown> | undefined)
        : undefined;
    if (json === undefined) return refuse('INVALID_SELLER_RESPONSE');
    if (json['error'] !== undefined) {
      const code = (json['error'] as { code?: unknown }).code;
      event('MESSAGE_RECEIVED', negotiationId, {
        payloadType: 'ERROR',
        code: typeof code === 'number' ? code : null,
      });
      return refuse(
        code === -32002
          ? 'TASK_NOT_CANCELABLE'
          : code === -32001
            ? 'TASK_NOT_FOUND'
            : 'SELLER_REFUSED_MESSAGE',
      );
    }
    const task = json['result'] as {
      id?: string;
      contextId?: string;
      status?: {
        state?: string;
        message?: {
          role?: string;
          messageId?: string;
          parts?: { data?: unknown; mediaType?: string }[];
        };
      };
    };
    if (
      validateA2A('Task', task).ok !== true ||
      task.id !== n.task_id ||
      task.contextId !== n.context_id
    ) {
      return refuse('INVALID_SELLER_RESPONSE');
    }
    const part =
      task.status?.message?.parts?.length === 1 ? task.status.message.parts[0] : undefined;
    const outcome = validateNegotiationPayload(part?.data);
    if (
      task.status?.state !== 'TASK_STATE_CANCELED' ||
      task.status.message?.role !== 'ROLE_AGENT' ||
      part?.mediaType !== 'application/json' ||
      !outcome.ok ||
      outcome.payload.type !== 'OUTCOME' ||
      outcome.payload.outcome !== 'CANCELED' ||
      outcome.payload.negotiationId !== negotiationId
    ) {
      return refuse('INVALID_SELLER_RESPONSE');
    }
    store.transaction((db) => {
      db.prepare('UPDATE outbound_message SET response_json = ? WHERE message_id = ?').run(
        JSON.stringify(json),
        requestId,
      );
      appendEvent(store, {
        type: 'MESSAGE_RECEIVED',
        negotiationId,
        messageId: task.status?.message?.messageId ?? null,
        summary: receivedSummary(outcome.payload as OutcomePayload, 'TASK_STATE_CANCELED'),
      });
    });
    const result = finish(
      current(negotiationId),
      'CANCELED',
      outcome.payload.reason ?? 'BUYER_CANCELED',
      'BOTH',
      undefined,
      'TASK_STATE_CANCELED',
    );
    return { ok: true, negotiationId, alreadyCanceled: false, result };
  }

  return {
    cancel,
    /** Discovery, authentication and the quote request only (the MVP step). */
    async requestQuote(input: { productId: string; quantity: number }): Promise<QuoteResult> {
      const s = await start(input.productId, input.quantity, false);
      if (!s.ok) return { ok: false, negotiationId: s.negotiationId, reason: s.reason };
      try {
        const offer = await handleResponse(
          s.negotiationId,
          await exchange(
            s.negotiationId,
            quotePayload(s.negotiationId, input.productId, input.quantity),
          ),
        );
        return { ok: true, negotiationId: s.negotiationId, offer };
      } catch (error) {
        if (error instanceof Finished)
          return {
            ok: false,
            negotiationId: s.negotiationId,
            reason: error.result.reason ?? error.result.outcome,
            outcome: error.result.outcome,
          };
        if (error instanceof Failed) {
          const r = failNow(s.negotiationId, error.reason);
          return {
            ok: false,
            negotiationId: s.negotiationId,
            reason: r.reason ?? 'FAILED',
            outcome: 'FAILED',
          };
        }
        throw error;
      }
    },

    /** A whole negotiation under the approved rules, to a final outcome. */
    async negotiate(input: { productId: string; quantity: number }): Promise<RunResult> {
      const s = await start(input.productId, input.quantity, true);
      if (!s.ok) return s;
      const { negotiationId } = s;
      const limit = s.limit as BuyerLimit;
      try {
        let offer = await handleResponse(
          negotiationId,
          await exchange(
            negotiationId,
            quotePayload(negotiationId, input.productId, input.quantity),
          ),
        );
        let previousCounter: number | null = null;
        for (;;) {
          const n = current(negotiationId);
          const decision = buyerDecide({
            offerUnitCents: offer.unitPrice.amountCents,
            isFinal: offer.isFinal,
            roundsUsed: n.buyer_rounds_used,
            previousCounterCents: previousCounter,
            limits: { targetCents: limit.targetCents, maxCents: limit.maxCents },
          });
          if (decision.action === 'ACCEPT') {
            event('DECISION', negotiationId, {
              decision: 'ACCEPT',
              rule: decision.rule,
              offerId: offer.offerId,
              unitPriceCents: offer.unitPrice.amountCents,
            });
            await handleResponse(
              negotiationId,
              await exchange(negotiationId, {
                contract: 'aen.negotiation',
                version: '1.0',
                type: 'ACCEPT',
                negotiationId,
                truthLabel: 'LIVE',
                acceptsOfferId: offer.offerId,
              }),
            );
            throw new Failed('INVALID_SELLER_RESPONSE'); // an acceptance must end the negotiation
          }
          if (decision.action === 'DECLINE') {
            event('DECISION', negotiationId, {
              decision: 'DECLINE',
              rule: decision.rule,
              reason: decision.reason,
              offerId: offer.offerId,
            });
            await handleResponse(
              negotiationId,
              await exchange(negotiationId, {
                contract: 'aen.negotiation',
                version: '1.0',
                type: 'DECLINE',
                negotiationId,
                truthLabel: 'LIVE',
                inResponseTo: offer.offerId,
                reason: decision.reason,
              }),
            );
            throw new Failed('INVALID_SELLER_RESPONSE');
          }
          // COUNTER: record the counteroffer as sent (immutable), then send it.
          const issued = store.now();
          const counter: OfferRow = {
            negotiation_id: negotiationId,
            offer_id: newId(),
            kind: 'COUNTER_OFFER',
            round: decision.round,
            in_response_to: offer.offerId,
            is_final: 0,
            product_id: offer.productId,
            product_name: offer.productName,
            unit: offer.unit,
            quantity: offer.quantity,
            unit_price_cents: decision.unitPriceCents,
            total_cents: decision.unitPriceCents * offer.quantity,
            issued_at: issued.toISOString(),
            expires_at: new Date(issued.getTime() + OFFER_VALIDITY_MS).toISOString(),
          };
          store.transaction((db) => {
            appendEvent(store, {
              type: 'DECISION',
              negotiationId,
              summary: {
                decision: 'COUNTER',
                rule: decision.rule,
                round: decision.round,
                unitPriceCents: decision.unitPriceCents,
                inResponseTo: offer.offerId,
              },
            });
            insertOffer(db, counter);
            updateBuyerNegotiation(db, negotiationId, {
              state: 'COUNTERED',
              buyer_rounds_used: decision.round,
              updated_at: store.nowIso(),
            });
            appendEvent(store, {
              type: 'NEGOTIATION_STATE_CHANGED',
              negotiationId,
              summary: { from: 'OFFERED', to: 'COUNTERED', round: decision.round },
            });
          });
          previousCounter = decision.unitPriceCents;
          offer = await handleResponse(
            negotiationId,
            await exchange(negotiationId, {
              contract: 'aen.negotiation',
              version: '1.0',
              type: 'COUNTER_OFFER',
              negotiationId,
              truthLabel: 'LIVE',
              counterOfferId: counter.offer_id,
              inResponseTo: offer.offerId,
              round: decision.round,
              unitPrice: usd(counter.unit_price_cents),
              totalPrice: usd(counter.total_cents),
              issuedAt: counter.issued_at,
              expiresAt: counter.expires_at,
            }),
          );
        }
      } catch (error) {
        if (error instanceof Finished) return { ok: true, ...error.result };
        if (error instanceof Failed) return { ok: true, ...failNow(negotiationId, error.reason) };
        throw error;
      }
    },
  };
}

function sentSummary(p: BuyerPayload): Record<string, unknown> {
  switch (p.type) {
    case 'QUOTE_REQUEST':
      return { payloadType: p.type, productId: p.productId, quantity: p.quantity };
    case 'COUNTER_OFFER':
      return {
        payloadType: p.type,
        counterOfferId: p.counterOfferId,
        inResponseTo: p.inResponseTo,
        round: p.round,
        unitPriceCents: p.unitPrice.amountCents,
        totalCents: p.totalPrice.amountCents,
      };
    case 'ACCEPT':
      return { payloadType: p.type, acceptsOfferId: p.acceptsOfferId };
    case 'DECLINE':
      return { payloadType: p.type, inResponseTo: p.inResponseTo, reason: p.reason };
  }
}

function receivedSummary(
  p: OfferPayload | OutcomePayload,
  taskState: string,
): Record<string, unknown> {
  return p.type === 'OFFER'
    ? {
        payloadType: 'OFFER',
        offerId: p.offerId,
        round: p.round,
        unitPriceCents: p.unitPrice.amountCents,
        totalCents: p.totalPrice.amountCents,
        isFinal: p.isFinal,
        taskState,
      }
    : { payloadType: 'OUTCOME', outcome: p.outcome, reason: p.reason ?? null, taskState };
}
