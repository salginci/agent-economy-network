// SPDX-License-Identifier: Apache-2.0
// Market Agent A2A JSON-RPC handler (Feature 002 T045, T051; FR-006–FR-008, FR-021, D-034;
// contracts/a2a-mapping.md). Called after authentication with the caller's AEN Agent ID.
// - Envelope (-32700 / -32600), then A2A-Version and A2A-Extensions (-32009 / -32008).
// - SendMessage: one A2A Message with exactly one JSON data Part, validated strictly against the
//   negotiation schema before any state change.
// - Idempotency (FR-021): (caller, messageId) with a SHA-256 digest of the canonical params. A repeat
//   with the same digest replays the stored result; a different digest is MESSAGE_ID_REUSED. Only
//   successful results are stored; refused messages change nothing and can be retried.
// - Each message is processed in one BEGIN IMMEDIATE transaction, serialized with other messages,
//   other processes and the expiry sweep.
// Feature 003 (T022; D-047, D-048, D-050, OD-10): SendMessage is classified first. An order request
// must activate the order extension through both mechanisms (header and Message.extensions), else
// -32602 ORDER_EXTENSION_NOT_ACTIVATED; then strict order-schema validation; then one transaction
// holds the duplicate-message check, the order engine and the stored response. GetTask/CancelTask
// fall back to order tasks. Authentication and the Registry ACTIVE check finish before this handler
// runs, so no transaction is ever held across a network call.
import { createHash } from 'node:crypto';
import type { Logger } from 'pino';
import {
  A2A_ERROR,
  RpcError,
  checkA2AHeaders,
  checkOrderActivation,
  errorResponse,
  extractNegotiationData,
  extractOrderData,
  isOrderRequest,
  parseJsonRpc,
  requestIdOf,
  rpcErrors,
  successResponse,
  validateA2A,
  type A2AMessage,
  type JsonRpcErrorResponse,
  type JsonRpcSuccessResponse,
} from '../../shared/a2a/index.js';
import {
  isOrderBuyerPayload,
  validateOrderPayload,
  type OrderBuyerPayload,
} from '../../shared/order/contract.js';
import { byTask } from '../negotiation/repository.js';
import { receiveOrderMessage } from '../order/engine.js';
import { getOrderTaskForCaller } from '../order/repository.js';
import { appendEvent } from '../../shared/events.js';
import { canonicalJson } from '../../shared/canonicalJson.js';
import {
  validateNegotiationPayload,
  type BuyerPayload,
} from '../../shared/negotiation/contract.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import {
  cancelTask,
  failTask,
  getTask,
  receiveBuyerMessage,
  receiveQuote,
} from '../negotiation/engine.js';

/** A2A v1.0 methods this server knows but does not offer (-32004); anything else is -32601. */
const KNOWN_UNSUPPORTED = new Set([
  'SendStreamingMessage',
  'ListTasks',
  'SubscribeToTask',
  'CreateTaskPushNotificationConfig',
  'GetTaskPushNotificationConfig',
  'ListTaskPushNotificationConfigs',
  'DeleteTaskPushNotificationConfig',
  'GetExtendedAgentCard',
]);

const BUYER_TYPES = new Set(['QUOTE_REQUEST', 'COUNTER_OFFER', 'ACCEPT', 'DECLINE']);

type Headers = Readonly<Record<string, string | string[] | undefined>>;
type Response = JsonRpcSuccessResponse<unknown> | JsonRpcErrorResponse;

export interface A2AHandler {
  handle(callerAgentId: string, rawBody: string, headers: Headers): Response;
}

function taskIdParam(
  params: Record<string, unknown>,
  definition: 'Get Task Request' | 'Cancel Task Request',
): string {
  if (
    validateA2A(definition, params).ok !== true ||
    typeof params['id'] !== 'string' ||
    params['id'] === ''
  ) {
    throw rpcErrors.invalidParams();
  }
  return params['id'];
}

export function createA2AHandler(deps: { store: AgentStore; logger: Logger }): A2AHandler {
  const { store } = deps;

  /**
   * Shared duplicate-message rule (FR-021 / Feature 003 FR-011): the same (caller, messageId) with
   * the same canonical-params digest replays the stored result; a different digest is
   * MESSAGE_ID_REUSED. Runs inside the caller's transaction; returns undefined when new.
   */
  function replayIfDuplicate(
    callerAgentId: string,
    messageId: string,
    digest: string,
    replayed: { negotiationId: string; payloadType: string },
  ): unknown {
    const prior = store.db
      .prepare(
        'SELECT request_digest, response_json FROM processed_message WHERE caller_agent_id = ? AND message_id = ?',
      )
      .get(callerAgentId, messageId) as
      { request_digest: string; response_json: string } | undefined;
    if (prior === undefined) return undefined;
    if (prior.request_digest !== digest) throw rpcErrors.invalidParams('MESSAGE_ID_REUSED');
    appendEvent(store, {
      type: 'DUPLICATE_MESSAGE_REPLAYED',
      negotiationId: replayed.negotiationId,
      messageId,
      summary: { payloadType: replayed.payloadType },
    });
    return JSON.parse(prior.response_json) as unknown;
  }

  function storeResponse(
    callerAgentId: string,
    messageId: string,
    digest: string,
    result: unknown,
  ) {
    store.db
      .prepare(
        'INSERT INTO processed_message (caller_agent_id, message_id, request_digest, response_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(callerAgentId, messageId, digest, JSON.stringify(result), store.nowIso());
  }

  /** Feature 003 order path. Everything before the transaction is read-only. */
  function sendOrderMessage(
    callerAgentId: string,
    params: Record<string, unknown>,
    headers: Headers,
  ): unknown {
    checkOrderActivation(headers, params);
    const { message, data } = extractOrderData(params);
    const validation = validateOrderPayload(data);
    if (!validation.ok || !isOrderBuyerPayload(validation.payload))
      throw rpcErrors.orderInvalidParams('ORDER_CONTRACT_INVALID');
    const payload: OrderBuyerPayload = validation.payload;
    const digest = createHash('sha256').update(canonicalJson(params)).digest('hex');
    try {
      return store.transaction(() => {
        const replay = replayIfDuplicate(callerAgentId, message.messageId, digest, {
          negotiationId: payload.negotiationId,
          payloadType: payload.type,
        });
        if (replay !== undefined) return replay;
        const task = receiveOrderMessage({ store, callerAgentId }, message, payload);
        const result = { task };
        storeResponse(callerAgentId, message.messageId, digest, result);
        return result;
      });
    } catch (error) {
      if (error instanceof RpcError) throw error;
      // Unexpected: the transaction rolled back; nothing (no order, stock, event or duplicate record)
      // was written, so the same messageId can be retried.
      deps.logger.error(
        { err: error instanceof Error ? { name: error.name, message: error.message } : 'unknown' },
        'order processing error',
      );
      throw rpcErrors.internal();
    }
  }

  function sendMessage(callerAgentId: string, params: Record<string, unknown>): unknown {
    const { message, data } = extractNegotiationData(params);
    const validation = validateNegotiationPayload(data);
    if (!validation.ok || !BUYER_TYPES.has(validation.payload.type))
      throw rpcErrors.contractInvalid();
    const payload = validation.payload as BuyerPayload;
    const digest = createHash('sha256').update(canonicalJson(params)).digest('hex');
    const ctx = { store, callerAgentId };
    try {
      return store.transaction(() => {
        const replay = replayIfDuplicate(callerAgentId, message.messageId, digest, {
          negotiationId: payload.negotiationId,
          payloadType: payload.type,
        });
        if (replay !== undefined) return replay;
        const task =
          payload.type === 'QUOTE_REQUEST'
            ? receiveQuote(ctx, message, payload)
            : receiveBuyerMessage(ctx, message, payload);
        const result = { task };
        storeResponse(callerAgentId, message.messageId, digest, result);
        return result;
      });
    } catch (error) {
      if (error instanceof RpcError) throw error;
      return sellerError(ctx, message, error);
    }
  }

  /** Unexpected processing error: rolled back; the negotiation (if any) is marked FAILED. */
  function sellerError(
    ctx: { store: AgentStore; callerAgentId: string },
    message: A2AMessage,
    error: unknown,
  ): unknown {
    deps.logger.error(
      { err: error instanceof Error ? { name: error.name, message: error.message } : 'unknown' },
      'seller processing error',
    );
    if (message.taskId === undefined) throw rpcErrors.internal();
    const failed = store.transaction(() => failTask(ctx, message.taskId as string));
    if (failed === undefined) throw rpcErrors.internal();
    return { task: failed };
  }

  /** The caller's own order task, unless the ID is one of the caller's negotiation tasks. */
  function orderTaskOf(callerAgentId: string, taskId: string): unknown {
    if (byTask(store.db, taskId, callerAgentId) !== undefined) return undefined;
    const row = getOrderTaskForCaller(store.db, taskId, callerAgentId);
    return row === undefined ? undefined : (JSON.parse(row.task_json) as unknown);
  }

  return {
    handle(callerAgentId, rawBody, headers) {
      const id = requestIdOf(rawBody);
      try {
        const request = parseJsonRpc(rawBody);
        checkA2AHeaders(headers);
        const ctx = { store, callerAgentId };
        switch (request.method) {
          case 'SendMessage':
            return successResponse(
              request.id,
              isOrderRequest(request.params)
                ? sendOrderMessage(callerAgentId, request.params, headers)
                : sendMessage(callerAgentId, request.params),
            );
          case 'GetTask': {
            const taskId = taskIdParam(request.params, 'Get Task Request');
            // Feature 003: an order task (terminal on creation) is returned exactly as stored.
            const orderTask = orderTaskOf(callerAgentId, taskId);
            if (orderTask !== undefined) return successResponse(request.id, orderTask);
            return successResponse(
              request.id,
              store.transaction(() => getTask(ctx, taskId)),
            );
          }
          case 'CancelTask': {
            const taskId = taskIdParam(request.params, 'Cancel Task Request');
            // Feature 003 (OD-7): order tasks are terminal; CancelTask never cancels an order.
            if (orderTaskOf(callerAgentId, taskId) !== undefined)
              throw rpcErrors.taskNotCancelable();
            // D-040: expiry found on this access is persisted in its own transaction (it also checks
            // the task belongs to the caller), so a refusal of the cancellation cannot roll it back.
            store.transaction(() => getTask(ctx, taskId));
            return successResponse(
              request.id,
              store.transaction(() => cancelTask(ctx, taskId)),
            );
          }
          default:
            throw KNOWN_UNSUPPORTED.has(request.method)
              ? rpcErrors.unsupported()
              : rpcErrors.methodNotFound();
        }
      } catch (error) {
        if (error instanceof RpcError) return errorResponse(id, error);
        deps.logger.error(
          {
            err: error instanceof Error ? { name: error.name, message: error.message } : 'unknown',
          },
          'a2a handler error',
        );
        return errorResponse(id, new RpcError(A2A_ERROR.INTERNAL_ERROR, 'Internal error'));
      }
    },
  };
}
