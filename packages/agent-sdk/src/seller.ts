// SPDX-License-Identifier: Apache-2.0
// The receiving side (Feature 006 SDK-06): authenticates each request, parses JSON-RPC and A2A, validates
// payloads, and calls the application's handlers. Prices, stock, round limits, expiry and order rules are
// the application's; so is the stored state, through MessageStore.
import { createHash, randomUUID } from 'node:crypto';
import {
  checkA2AHeaders,
  checkOrderActivation,
  extractNegotiationData,
  extractOrderData,
  extractPaymentData,
  isOrderRequest,
  isPaymentRequest,
  parseJsonRpc,
  requestIdOf,
} from './a2a/envelope.js';
import { RpcError, errorResponse, rpcErrors, successResponse } from './a2a/errors.js';
import {
  buildAgentMessage,
  buildOrderAgentMessage,
  buildPaymentAgentMessage,
  buildTask,
  type A2ATask,
  type TaskState,
} from './a2a/messages.js';
import {
  validateNegotiationPayload,
  type BuyerPayload,
  type SellerPayload,
} from './negotiation/contract.js';
import {
  isOrderBuyerPayload,
  validateOrderPayload,
  type OrderBuyerPayload,
  type OrderResponsePayload,
} from './order/contract.js';
import {
  isPaymentBuyerPayload,
  validatePaymentPayload,
  type PaymentBuyerPayload,
  type PaymentResponsePayload,
} from './payment/contract.js';
import {
  authFailureResponse,
  createAuthenticator,
  type AuthenticatorDependencies,
  type SignedRequest,
} from './receiver/authenticator.js';

export interface SellerContext {
  /** The verified caller. The only identity to authorize against. */
  readonly callerAgentId: string;
  /** Throws once the revocation window has passed; call it just before committing a change. */
  readonly assertFresh: () => void;
}

export interface NegotiationReply {
  readonly taskId: string;
  readonly contextId: string;
  readonly payload: SellerPayload;
}

export interface SellerHandlers {
  /** A quote, counteroffer, acceptance or decline. `taskId` is absent only for a quote. */
  negotiate(
    context: SellerContext,
    request: { payload: BuyerPayload; taskId?: string },
  ): NegotiationReply | Promise<NegotiationReply>;
  /** The caller's own negotiation task, or undefined: never another caller's. */
  getTask(
    context: SellerContext,
    taskId: string,
  ): NegotiationReply | undefined | Promise<NegotiationReply | undefined>;
  cancel(context: SellerContext, taskId: string): NegotiationReply | Promise<NegotiationReply>;
  /** PLACE_ORDER, GET_ORDER or CANCEL_ORDER for the caller's own negotiation. */
  order(
    context: SellerContext,
    request: { payload: OrderBuyerPayload; contextId: string; negotiationTaskId: string },
  ): OrderResponsePayload | Promise<OrderResponsePayload>;
  /**
   * Feature 009, optional: a payment request for the caller's own order. Without it, payment requests are
   * answered "unsupported operation". Answer at once: callers time out within seconds, so settlement must not
   * be awaited here.
   */
  payment?(
    context: SellerContext,
    request: { payload: PaymentBuyerPayload; contextId: string; negotiationTaskId: string },
  ): PaymentResponsePayload | Promise<PaymentResponsePayload>;
}

/** The duplicate-message rule (FR-021): an identical retry gets the stored answer. */
export interface MessageStore {
  get(caller: string, messageId: string): { digest: string; result: unknown } | undefined;
  put(caller: string, messageId: string, entry: { digest: string; result: unknown }): void;
}

export interface SellerDependencies extends AuthenticatorDependencies {
  readonly handlers: SellerHandlers;
  readonly messages: MessageStore;
  readonly onError?: (error: unknown) => void;
}

export interface SellerResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v !== null && typeof v === 'object'
      ? `{${Object.entries(v)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
          .join(',')}}`
      : JSON.stringify(v);

const TASK_STATES: Readonly<Record<string, TaskState>> = {
  AGREED: 'TASK_STATE_COMPLETED',
  NO_AGREEMENT: 'TASK_STATE_COMPLETED',
  EXPIRED: 'TASK_STATE_COMPLETED',
  REJECTED: 'TASK_STATE_REJECTED',
  CANCELED: 'TASK_STATE_CANCELED',
  FAILED: 'TASK_STATE_FAILED',
};

/** D-034: the task state that goes with a seller payload. */
function negotiationTask({ taskId, contextId, payload }: NegotiationReply): A2ATask {
  if (!validateNegotiationPayload(payload).ok)
    throw new Error('the handler returned an invalid negotiation payload');
  const state =
    payload.type === 'OFFER'
      ? 'TASK_STATE_INPUT_REQUIRED'
      : payload.outcome === 'REJECTED' && payload.reason === 'BUYER_DECLINED'
        ? 'TASK_STATE_COMPLETED'
        : (TASK_STATES[payload.outcome] as TaskState);
  return buildTask({
    id: taskId,
    contextId,
    state,
    timestamp: new Date().toISOString(),
    statusMessage: buildAgentMessage(payload, { messageId: randomUUID(), taskId, contextId }),
  });
}

export function createSeller(deps: SellerDependencies) {
  const authenticator = createAuthenticator(deps);
  /** Identical messages arriving together: the later one waits, then reads the stored answer. */
  const running = new Map<string, Promise<unknown>>();

  async function once(
    caller: string,
    messageId: string,
    params: unknown,
    run: () => Promise<unknown>,
  ): Promise<unknown> {
    const key = `${caller} ${messageId}`;
    while (running.has(key)) await running.get(key)?.catch(() => undefined);
    const digest = createHash('sha256').update(canonical(params)).digest('hex');
    const prior = deps.messages.get(caller, messageId);
    if (prior !== undefined) {
      if (prior.digest !== digest) throw rpcErrors.invalidParams('MESSAGE_ID_REUSED');
      return prior.result;
    }
    const work = run().then((result) => {
      deps.messages.put(caller, messageId, { digest, result });
      return result;
    });
    running.set(key, work);
    try {
      return await work;
    } finally {
      running.delete(key);
    }
  }

  async function sendMessage(
    context: SellerContext,
    params: Record<string, unknown>,
    headers: Readonly<Record<string, string>>,
  ): Promise<unknown> {
    if (isPaymentRequest(params)) {
      const handle = deps.handlers.payment?.bind(deps.handlers);
      if (handle === undefined) throw rpcErrors.unsupported();
      const { message, data } = extractPaymentData(headers, params);
      const validation = validatePaymentPayload(data);
      if (!validation.ok || !isPaymentBuyerPayload(validation.payload))
        throw rpcErrors.invalidParams();
      const payload = validation.payload;
      return once(context.callerAgentId, message.messageId, params, async () => {
        context.assertFresh();
        const reply = await handle(context, {
          payload,
          contextId: message.contextId,
          negotiationTaskId: message.referenceTaskIds[0],
        });
        if (!validatePaymentPayload(reply).ok)
          throw new Error('the handler returned an invalid payment payload');
        const taskId = randomUUID();
        return {
          task: buildTask({
            id: taskId,
            contextId: message.contextId,
            state: reply.result === 'REFUSED' ? 'TASK_STATE_REJECTED' : 'TASK_STATE_COMPLETED',
            timestamp: new Date().toISOString(),
            statusMessage: buildPaymentAgentMessage(reply, {
              messageId: randomUUID(),
              taskId,
              contextId: message.contextId,
              referenceTaskIds: message.referenceTaskIds,
            }),
          }),
        };
      });
    }
    if (isOrderRequest(params)) {
      checkOrderActivation(headers, params);
      const { message, data } = extractOrderData(params);
      const validation = validateOrderPayload(data);
      if (!validation.ok || !isOrderBuyerPayload(validation.payload))
        throw rpcErrors.orderInvalidParams('ORDER_CONTRACT_INVALID');
      const payload = validation.payload;
      return once(context.callerAgentId, message.messageId, params, async () => {
        context.assertFresh();
        const reply = await deps.handlers.order(context, {
          payload,
          contextId: message.contextId,
          negotiationTaskId: message.referenceTaskIds[0],
        });
        if (!validateOrderPayload(reply).ok)
          throw new Error('the handler returned an invalid order payload');
        const taskId = randomUUID();
        return {
          task: buildTask({
            id: taskId,
            contextId: message.contextId,
            state:
              reply.result === 'REFUSED' || reply.result === 'ALREADY_ORDERED'
                ? 'TASK_STATE_REJECTED'
                : 'TASK_STATE_COMPLETED',
            timestamp: new Date().toISOString(),
            statusMessage: buildOrderAgentMessage(reply, {
              messageId: randomUUID(),
              taskId,
              contextId: message.contextId,
              referenceTaskIds: message.referenceTaskIds,
            }),
          }),
        };
      });
    }
    const { message, data } = extractNegotiationData(params);
    const validation = validateNegotiationPayload(data);
    const payload = validation.ok ? validation.payload : undefined;
    if (payload === undefined || payload.type === 'OFFER' || payload.type === 'OUTCOME')
      throw rpcErrors.contractInvalid();
    if ((payload.type === 'QUOTE_REQUEST') !== (message.taskId === undefined))
      throw rpcErrors.contractInvalid();
    return once(context.callerAgentId, message.messageId, params, async () => {
      context.assertFresh();
      const reply = await deps.handlers.negotiate(context, {
        payload,
        ...(message.taskId !== undefined ? { taskId: message.taskId } : {}),
      });
      return { task: negotiationTask(reply) };
    });
  }

  async function dispatch(
    context: SellerContext,
    body: string,
    headers: Readonly<Record<string, string>>,
  ) {
    const id = requestIdOf(body);
    try {
      const request = parseJsonRpc(body);
      checkA2AHeaders(headers);
      if (request.method === 'SendMessage')
        return successResponse(request.id, await sendMessage(context, request.params, headers));
      if (request.method !== 'GetTask' && request.method !== 'CancelTask')
        throw rpcErrors.methodNotFound();
      const taskId = request.params['id'];
      if (typeof taskId !== 'string' || taskId === '') throw rpcErrors.invalidParams();
      const current = await deps.handlers.getTask(context, taskId);
      if (current === undefined) throw rpcErrors.taskNotFound();
      if (request.method === 'GetTask')
        return successResponse(request.id, negotiationTask(current));
      context.assertFresh();
      return successResponse(
        request.id,
        negotiationTask(await deps.handlers.cancel(context, taskId)),
      );
    } catch (error) {
      if (error instanceof RpcError) return errorResponse(id, error);
      deps.onError?.(error);
      return errorResponse(id, rpcErrors.internal());
    }
  }

  return {
    async handle(request: SignedRequest): Promise<SellerResponse> {
      const json = { 'content-type': 'application/json' };
      const auth = await authenticator.authenticate(request);
      if (!auth.ok) {
        if (auth.kind === 'REFUSED')
          return authFailureResponse(auth.status, auth.retryAfterSeconds);
        const id = requestIdOf(request.body.toString('utf8'));
        return {
          status: 200,
          headers: json,
          body: JSON.stringify(errorResponse(id, rpcErrors.signedRequestRequired())),
        };
      }
      let body = '';
      try {
        body = new TextDecoder('utf-8', { fatal: true }).decode(request.body);
      } catch {
        // Not UTF-8: the empty string gives the JSON-RPC parse error.
      }
      const response = await dispatch(
        { callerAgentId: auth.callerAgentId, assertFresh: auth.assertFresh },
        body,
        auth.headers,
      );
      return { status: 200, headers: json, body: JSON.stringify(response) };
    },
    close: () => authenticator.close?.(),
  };
}
