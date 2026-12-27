// SPDX-License-Identifier: Apache-2.0
// Buyer operations (Feature 006 SDK-05): negotiation and order requests to one seller, each preceded by
// the D-058 security bootstrap, signed, and with the answer checked against what was asked.
// The application decides what to offer, accept or order, and keeps the returned session: it is plain
// JSON. The SDK holds no business state.
import { randomUUID } from 'node:crypto';
import {
  buildOrderUserMessage,
  buildPaymentUserMessage,
  buildUserMessage,
  sendMessageParams,
} from './a2a/messages.js';
import { ORDER_A2A_EXTENSIONS_HEADER, PAYMENT_A2A_EXTENSIONS_HEADER } from './a2a/envelope.js';
import { validateA2A } from './a2a/schema.js';
import { checkLiveCard } from './card.js';
import { jsonBody, type Egress } from './egress.js';
import { selectEndpoint, type NetworkProfile } from './endpoint.js';
import {
  NEGOTIATION_EXTENSION_URI,
  OFFER_VALIDITY_MS,
  usd,
  validateNegotiationPayload,
  type BuyerPayload,
  type OfferPayload,
  type OutcomePayload,
} from './negotiation/contract.js';
import {
  ORDER_EXTENSION_URI,
  validateOrderPayload,
  type OrderBuyerPayload,
  type OrderResponsePayload,
} from './order/contract.js';
import {
  PAYMENT_EXTENSION_URI,
  validatePaymentPayload,
  type PaymentPayload,
  type PaymentResponsePayload,
  type PaymentTruthLabel,
} from './payment/contract.js';
import type { RegistryClient } from './registryClient.js';
import type { AgentSigner } from './keyStore.js';
import { signRequestWith } from './signature.js';

export interface BuyerDeps extends NetworkProfile {
  readonly agentId: string;
  readonly keyId: string;
  readonly signer: AgentSigner;
  readonly registry: RegistryClient;
  readonly egress: Egress;
}

/** One negotiation with one seller. Store it; every operation returns an updated copy. */
export interface Session {
  readonly sellerAgentId: string;
  readonly negotiationId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly taskId?: string;
  readonly contextId?: string;
  /** Counteroffers sent so far (at most 3 are allowed by the contract). */
  readonly round: number;
  readonly offer?: OfferPayload;
  /** The last counteroffer sent; a seller may agree to it. */
  readonly counterOffer?: { readonly offerId: string; readonly unitPriceCents: number };
  readonly outcome?: OutcomePayload;
}

export type BuyerFailure =
  | 'SELLER_NOT_AVAILABLE'
  | 'SELLER_UNREACHABLE'
  | 'SELLER_UNAVAILABLE'
  | 'SELLER_AUTH_REJECTED'
  | 'SELLER_REFUSED_MESSAGE'
  | 'INVALID_SELLER_RESPONSE'
  | 'OWN_KEY_NOT_ACTIVE'
  | 'SIGNING_FAILED'
  | 'REGISTRY_UNAVAILABLE'
  | 'INVALID_STATE';

export class BuyerError extends Error {
  public constructor(
    public readonly failure: BuyerFailure,
    /** The card check, Registry or JSON-RPC detail, when there is one. */
    public readonly detail?: string,
    /** True when the seller may have processed the request. Retry with `resend`, not a new call. */
    public readonly unconfirmed = false,
    /** Sends the identical message again (same messageId), so the seller cannot apply it twice. */
    public readonly resend?: () => Promise<unknown>,
  ) {
    super(`${failure}${detail === undefined ? '' : `: ${detail}`}`);
    this.name = 'BuyerError';
  }
}

interface SellerTask {
  readonly id: string;
  readonly contextId: string;
  readonly status: {
    readonly state: string;
    readonly message?: { role?: string; parts?: { data?: unknown; mediaType?: string }[] };
  };
}

/** The stored identifiers of one order's negotiation: enough to send payment messages after a restart. */
export interface PaymentRef {
  readonly sellerAgentId: string;
  readonly negotiationId: string;
  readonly contextId: string;
  readonly taskId: string;
  /** The mode this buyer pays in. An answer in the other mode is refused. */
  readonly truthLabel: PaymentTruthLabel;
}

export type PaymentRequest =
  | { readonly type: 'GET_PAYMENT_TERMS' | 'GET_PAYMENT'; readonly orderId: string }
  | {
      readonly type: 'SUBMIT_PAYMENT';
      readonly orderId: string;
      readonly paymentPayload: PaymentPayload;
    };

const invalid = (detail: string) => new BuyerError('INVALID_SELLER_RESPONSE', detail, true);

/** Which extension the seller's live card must declare beyond negotiation. */
type Needs = 'negotiation' | 'order' | 'payment';

export function createBuyer(deps: BuyerDeps) {
  /** D-058: immediately before every outgoing message. Any failure sends nothing. */
  async function bootstrap(sellerAgentId: string, needs: Needs): Promise<string> {
    const own = await deps.registry.getSigningKey(deps.agentId);
    if (!own.ok || own.value.keyId !== deps.keyId)
      throw new BuyerError(
        own.ok || own.code === 'NOT_FOUND' ? 'OWN_KEY_NOT_ACTIVE' : 'REGISTRY_UNAVAILABLE',
      );
    const seller = await deps.registry.getActiveProfile(sellerAgentId);
    if (!seller.ok)
      throw new BuyerError(
        seller.code === 'NOT_FOUND' ? 'SELLER_NOT_AVAILABLE' : 'REGISTRY_UNAVAILABLE',
        seller.code,
      );
    const endpoint = selectEndpoint(seller.value, deps);
    if (endpoint === null) throw new BuyerError('SELLER_NOT_AVAILABLE', 'NO_QUALIFYING_INTERFACE');
    const failure = await checkLiveCard(
      deps.egress,
      new URL(endpoint).origin,
      endpoint,
      needs === 'order',
      needs === 'payment',
    );
    if (failure !== null) throw new BuyerError('SELLER_NOT_AVAILABLE', failure);
    return endpoint;
  }

  /** Signs and sends one JSON-RPC body; `apply` checks the result. */
  async function exchange<T>(
    session: Pick<Session, 'sellerAgentId'>,
    body: string,
    extensions: string,
    needs: Needs,
    apply: (result: unknown) => T,
  ): Promise<T> {
    const endpoint = await bootstrap(session.sellerAgentId, needs);
    const again = () => exchange(session, body, extensions, needs, apply);
    let response;
    for (let attempt = 1; ; attempt++) {
      let headers;
      try {
        headers = await signRequestWith({
          method: 'POST',
          url: endpoint,
          body,
          a2aExtensions: extensions,
          agentId: deps.agentId,
          targetAgentId: session.sellerAgentId,
          keyId: deps.keyId,
          signer: deps.signer,
          now: Math.floor(Date.now() / 1000),
        });
      } catch {
        // Nothing was sent by this attempt. An earlier one may have arrived. The signer's error is
        // not passed on: a provider may put request details in it.
        const sent = attempt > 1;
        throw new BuyerError('SIGNING_FAILED', undefined, sent, sent ? again : undefined);
      }
      try {
        response = await deps.egress.request({ method: 'POST', url: endpoint, headers, body });
        break;
      } catch {
        if (attempt >= 2) throw new BuyerError('SELLER_UNREACHABLE', undefined, true, again);
      }
    }
    const status = response.statusCode;
    if (status === 401 || status === 403) throw new BuyerError('SELLER_AUTH_REJECTED');
    if (status === 429 || status === 503)
      throw new BuyerError('SELLER_UNAVAILABLE', `HTTP ${status}`, false, again);
    const json = status === 200 ? (jsonBody(response) as Record<string, unknown>) : undefined;
    if (json === undefined) throw invalid(`HTTP ${status}`);
    if (json['error'] !== undefined) {
      const e = json['error'] as { code?: number; data?: { reason?: string }[] };
      throw new BuyerError('SELLER_REFUSED_MESSAGE', e.data?.[0]?.reason ?? String(e.code));
    }
    return apply(json['result']);
  }

  const taskData = (task: SellerTask): unknown => {
    const message = task.status.message;
    const part = message?.parts?.length === 1 ? message.parts[0] : undefined;
    if (message?.role !== 'ROLE_AGENT' || part?.mediaType !== 'application/json')
      throw invalid('status message');
    return part.data;
  };

  /** Applies a seller task to the session, refusing anything that does not belong to it. */
  function applyNegotiation(session: Session, task: SellerTask): Session {
    const validation = validateNegotiationPayload(taskData(task));
    if (!validation.ok) throw invalid('negotiation payload');
    const payload = validation.payload;
    if (payload.negotiationId !== session.negotiationId) throw invalid('negotiationId');
    if (
      session.taskId !== undefined &&
      (task.id !== session.taskId || task.contextId !== session.contextId)
    )
      throw invalid('task correlation');
    const base = { ...session, taskId: task.id, contextId: task.contextId };
    if (payload.type === 'OFFER') {
      if (
        task.status.state !== 'TASK_STATE_INPUT_REQUIRED' ||
        payload.productId !== session.productId ||
        payload.quantity !== session.quantity ||
        payload.round !== session.round ||
        payload.totalPrice.amountCents !== payload.unitPrice.amountCents * payload.quantity
      )
        throw invalid('offer');
      return { ...base, offer: payload };
    }
    if (payload.type !== 'OUTCOME' || task.status.state === 'TASK_STATE_INPUT_REQUIRED')
      throw invalid('outcome');
    const agreed = payload.agreedTerms;
    if (agreed !== undefined) {
      // Agreed terms must be terms this buyer holds: the seller's offer or its own counteroffer.
      const price =
        agreed.offerId === session.offer?.offerId
          ? session.offer.unitPrice.amountCents
          : agreed.offerId === session.counterOffer?.offerId
            ? session.counterOffer.unitPriceCents
            : undefined;
      if (
        agreed.unitPrice.amountCents !== price ||
        agreed.quantity !== session.quantity ||
        agreed.productId !== session.productId ||
        agreed.totalPrice.amountCents !== agreed.unitPrice.amountCents * agreed.quantity
      )
        throw invalid('agreed terms');
    }
    return { ...base, outcome: payload };
  }

  function send(session: Session, payload: BuyerPayload, next: Session = session) {
    const message = buildUserMessage(payload, {
      messageId: randomUUID(),
      ...(session.taskId !== undefined ? { taskId: session.taskId } : {}),
      ...(session.contextId !== undefined ? { contextId: session.contextId } : {}),
    });
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'SendMessage',
      params: sendMessageParams(message),
    });
    return exchange(session, body, NEGOTIATION_EXTENSION_URI, 'negotiation', (result) => {
      if (validateA2A('Send Message Response', result).ok !== true) throw invalid('A2A response');
      return applyNegotiation(next, (result as { task: SellerTask }).task);
    });
  }

  function taskRequest(session: Session, method: 'GetTask' | 'CancelTask') {
    if (session.taskId === undefined) throw new BuyerError('INVALID_STATE', 'no seller task');
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: randomUUID(),
      method,
      params: { id: session.taskId },
    });
    return exchange(session, body, NEGOTIATION_EXTENSION_URI, 'negotiation', (result) => {
      if (validateA2A('Task', result).ok !== true) throw invalid('A2A task');
      return applyNegotiation(session, result as SellerTask);
    });
  }

  function open(session: Session): OfferPayload {
    if (session.offer === undefined || session.outcome !== undefined)
      throw new BuyerError('INVALID_STATE', 'there is no open offer');
    return session.offer;
  }

  const envelope = (session: Session) =>
    ({
      contract: 'aen.negotiation',
      version: '1.0',
      negotiationId: session.negotiationId,
      truthLabel: 'LIVE',
    }) as const;

  function order(
    session: Session,
    request: { type: 'PLACE_ORDER' | 'GET_ORDER' } | { type: 'CANCEL_ORDER'; orderId: string },
  ): Promise<OrderResponsePayload> {
    const { taskId, contextId, outcome } = session;
    if (taskId === undefined || contextId === undefined || outcome?.outcome !== 'AGREED')
      throw new BuyerError('INVALID_STATE', 'orders need an AGREED negotiation');
    const payload: OrderBuyerPayload = {
      contract: 'aen.order',
      version: '1.0',
      negotiationId: session.negotiationId,
      truthLabel: 'LIVE',
      ...request,
    };
    const message = buildOrderUserMessage(payload, {
      messageId: randomUUID(),
      contextId,
      referenceTaskIds: [taskId],
    });
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'SendMessage',
      params: sendMessageParams(message),
    });
    return exchange(session, body, ORDER_A2A_EXTENSIONS_HEADER, 'order', (result) => {
      if (validateA2A('Send Message Response', result).ok !== true) throw invalid('A2A response');
      const task = (result as { task: SellerTask }).task;
      const extensions = (task.status.message as { extensions?: unknown } | undefined)?.extensions;
      if (!Array.isArray(extensions) || extensions[0] !== ORDER_EXTENSION_URI)
        throw invalid('order extension');
      const validation = validateOrderPayload(taskData(task));
      if (!validation.ok || validation.payload.type !== 'ORDER_RESPONSE')
        throw invalid('order payload');
      const response = validation.payload;
      const placed = response.order;
      if (
        response.negotiationId !== session.negotiationId ||
        response.inResponseTo !== request.type ||
        task.contextId !== contextId ||
        (placed !== undefined &&
          (placed.buyerAgentId !== deps.agentId ||
            placed.sellerAgentId !== session.sellerAgentId ||
            placed.negotiationId !== session.negotiationId ||
            placed.productId !== session.productId ||
            placed.quantity !== session.quantity ||
            placed.unitPrice.amountCents !== outcome.agreedTerms?.unitPrice.amountCents ||
            placed.totalPrice.amountCents !== outcome.agreedTerms.totalPrice.amountCents))
      )
        throw invalid('order does not match the agreement');
      return response;
    });
  }

  /** A new A2A message every time: a repeated messageId would only replay the seller's stored answer. */
  function payment(ref: PaymentRef, request: PaymentRequest): Promise<PaymentResponsePayload> {
    const message = buildPaymentUserMessage(
      {
        contract: 'aen.payment',
        version: '1.0',
        negotiationId: ref.negotiationId,
        truthLabel: ref.truthLabel,
        ...request,
      },
      { messageId: randomUUID(), contextId: ref.contextId, referenceTaskIds: [ref.taskId] },
    );
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: randomUUID(),
      method: 'SendMessage',
      params: sendMessageParams(message),
    });
    return exchange(ref, body, PAYMENT_A2A_EXTENSIONS_HEADER, 'payment', (result) => {
      if (validateA2A('Send Message Response', result).ok !== true) throw invalid('A2A response');
      const task = (result as { task: SellerTask }).task;
      const extensions = (task.status.message as { extensions?: unknown } | undefined)?.extensions;
      if (!Array.isArray(extensions) || extensions[0] !== PAYMENT_EXTENSION_URI)
        throw invalid('payment extension');
      const validation = validatePaymentPayload(taskData(task));
      if (!validation.ok || validation.payload.type !== 'PAYMENT_RESPONSE')
        throw invalid('payment payload');
      const response = validation.payload;
      if (
        response.negotiationId !== ref.negotiationId ||
        response.orderId !== request.orderId ||
        response.inResponseTo !== request.type ||
        response.truthLabel !== ref.truthLabel ||
        task.contextId !== ref.contextId
      )
        throw invalid('payment answer does not match the request');
      return response;
    });
  }

  return {
    payment,

    /** Whether the seller's live card offers payment. Sends nothing to its endpoint. */
    async takesPayment(sellerAgentId: string): Promise<boolean> {
      try {
        await bootstrap(sellerAgentId, 'payment');
        return true;
      } catch (error) {
        if (error instanceof BuyerError && error.detail === 'PAYMENT_EXTENSION_NOT_ADVERTISED')
          return false;
        throw error;
      }
    },

    /** Asks a seller for a price. */
    quote(input: { sellerAgentId: string; productId: string; quantity: number }): Promise<Session> {
      const session: Session = { ...input, negotiationId: randomUUID(), round: 0 };
      return send(session, {
        ...envelope(session),
        type: 'QUOTE_REQUEST',
        productId: input.productId,
        quantity: input.quantity,
      });
    },

    counter(session: Session, unitPriceCents: number): Promise<Session> {
      const offer = open(session);
      if (offer.isFinal) throw new BuyerError('INVALID_STATE', 'the offer is final');
      const issued = Date.now();
      const counterOfferId = randomUUID();
      const next = {
        ...session,
        round: session.round + 1,
        counterOffer: { offerId: counterOfferId, unitPriceCents },
      };
      return send(
        session,
        {
          ...envelope(session),
          type: 'COUNTER_OFFER',
          counterOfferId,
          inResponseTo: offer.offerId,
          round: next.round,
          unitPrice: usd(unitPriceCents),
          totalPrice: usd(unitPriceCents * session.quantity),
          issuedAt: new Date(issued).toISOString(),
          expiresAt: new Date(issued + OFFER_VALIDITY_MS).toISOString(),
        },
        next,
      );
    },

    async accept(session: Session): Promise<Session> {
      const offer = open(session);
      const done = await send(session, {
        ...envelope(session),
        type: 'ACCEPT',
        acceptsOfferId: offer.offerId,
      });
      // An acceptance must end the negotiation.
      if (done.outcome?.outcome === 'AGREED' && done.outcome.agreedTerms?.offerId !== offer.offerId)
        throw invalid('agreed offer differs from the accepted offer');
      if (done.outcome === undefined) throw invalid('acceptance did not end the negotiation');
      return done;
    },

    /** Declines the current offer, ending the negotiation. */
    reject(session: Session): Promise<Session> {
      return send(session, {
        ...envelope(session),
        type: 'DECLINE',
        inResponseTo: open(session).offerId,
        reason: 'BUYER_DECLINED',
      });
    },

    /** Cancels the negotiation (A2A CancelTask). */
    cancel: (session: Session) => taskRequest(session, 'CancelTask'),
    getTask: (session: Session) => taskRequest(session, 'GetTask'),

    placeOrder: (session: Session) => order(session, { type: 'PLACE_ORDER' }),
    orderStatus: (session: Session) => order(session, { type: 'GET_ORDER' }),
    cancelOrder: (session: Session, orderId: string) =>
      order(session, { type: 'CANCEL_ORDER', orderId }),
  };
}

export type Buyer = ReturnType<typeof createBuyer>;
