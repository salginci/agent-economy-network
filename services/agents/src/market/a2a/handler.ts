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
import { createHash } from 'node:crypto';
import type { Logger } from 'pino';
import {
  A2A_ERROR,
  RpcError,
  checkA2AHeaders,
  errorResponse,
  extractNegotiationData,
  parseJsonRpc,
  requestIdOf,
  rpcErrors,
  successResponse,
  validateA2A,
  type A2AMessage,
  type JsonRpcErrorResponse,
  type JsonRpcSuccessResponse,
} from '../../shared/a2a/index.js';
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

  function sendMessage(callerAgentId: string, params: Record<string, unknown>): unknown {
    const { message, data } = extractNegotiationData(params);
    const validation = validateNegotiationPayload(data);
    if (!validation.ok || !BUYER_TYPES.has(validation.payload.type))
      throw rpcErrors.contractInvalid();
    const payload = validation.payload as BuyerPayload;
    const digest = createHash('sha256').update(canonicalJson(params)).digest('hex');
    const ctx = { store, callerAgentId };
    try {
      return store.transaction((db) => {
        const prior = db
          .prepare(
            'SELECT request_digest, response_json FROM processed_message WHERE caller_agent_id = ? AND message_id = ?',
          )
          .get(callerAgentId, message.messageId) as
          { request_digest: string; response_json: string } | undefined;
        if (prior !== undefined) {
          if (prior.request_digest !== digest) throw rpcErrors.invalidParams('MESSAGE_ID_REUSED');
          appendEvent(store, {
            type: 'DUPLICATE_MESSAGE_REPLAYED',
            negotiationId: payload.negotiationId,
            messageId: message.messageId,
            summary: { payloadType: payload.type },
          });
          return JSON.parse(prior.response_json) as unknown;
        }
        const task =
          payload.type === 'QUOTE_REQUEST'
            ? receiveQuote(ctx, message, payload)
            : receiveBuyerMessage(ctx, message, payload);
        const result = { task };
        db.prepare(
          'INSERT INTO processed_message (caller_agent_id, message_id, request_digest, response_json, created_at) VALUES (?, ?, ?, ?, ?)',
        ).run(callerAgentId, message.messageId, digest, JSON.stringify(result), store.nowIso());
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

  return {
    handle(callerAgentId, rawBody, headers) {
      const id = requestIdOf(rawBody);
      try {
        const request = parseJsonRpc(rawBody);
        checkA2AHeaders(headers);
        const ctx = { store, callerAgentId };
        switch (request.method) {
          case 'SendMessage':
            return successResponse(request.id, sendMessage(callerAgentId, request.params));
          case 'GetTask': {
            const taskId = taskIdParam(request.params, 'Get Task Request');
            return successResponse(
              request.id,
              store.transaction(() => getTask(ctx, taskId)),
            );
          }
          case 'CancelTask': {
            const taskId = taskIdParam(request.params, 'Cancel Task Request');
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
