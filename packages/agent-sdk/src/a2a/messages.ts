// SPDX-License-Identifier: Apache-2.0
// A2A v1.0.1 Message and Task builders (Feature 002 T024; contracts/a2a-mapping.md §3–§4).
import { NEGOTIATION_EXTENSION_URI } from '../negotiation/contract.js';
import { ORDER_EXTENSION_URI } from '../order/contract.js';
import { PAYMENT_EXTENSION_URI } from '../payment/contract.js';

export type TaskState =
  | 'TASK_STATE_INPUT_REQUIRED'
  | 'TASK_STATE_COMPLETED'
  | 'TASK_STATE_REJECTED'
  | 'TASK_STATE_CANCELED'
  | 'TASK_STATE_FAILED';

export interface A2APart {
  readonly data: unknown;
  readonly mediaType: 'application/json';
}

export interface A2AMessage {
  readonly role: 'ROLE_USER' | 'ROLE_AGENT';
  readonly messageId: string;
  readonly taskId?: string;
  readonly contextId?: string;
  /** A2A v1.0.1 Message.reference_task_ids (field 8); used by Feature 003 order messages. */
  readonly referenceTaskIds?: readonly string[];
  readonly extensions: readonly string[];
  readonly parts: readonly A2APart[];
}

export interface A2ATask {
  readonly id: string;
  readonly contextId: string;
  readonly status: {
    readonly state: TaskState;
    readonly message?: A2AMessage;
    readonly timestamp: string;
  };
}

interface MessageIds {
  readonly messageId: string;
  readonly taskId?: string | undefined;
  readonly contextId?: string | undefined;
}

function message(role: A2AMessage['role'], data: unknown, ids: MessageIds): A2AMessage {
  return {
    role,
    messageId: ids.messageId,
    ...(ids.taskId !== undefined ? { taskId: ids.taskId } : {}),
    ...(ids.contextId !== undefined ? { contextId: ids.contextId } : {}),
    extensions: [NEGOTIATION_EXTENSION_URI],
    parts: [{ data, mediaType: 'application/json' }],
  };
}

/** Client (buyer) message carrying one negotiation payload. */
export const buildUserMessage = (data: unknown, ids: MessageIds): A2AMessage =>
  message('ROLE_USER', data, ids);

/** Server (seller) status message carrying one OFFER or OUTCOME payload. */
export const buildAgentMessage = (data: unknown, ids: MessageIds): A2AMessage =>
  message('ROLE_AGENT', data, ids);

interface OrderMessageIds {
  readonly messageId: string;
  readonly taskId?: string;
  readonly contextId: string;
  readonly referenceTaskIds: readonly string[];
}

function orderMessage(role: A2AMessage['role'], data: unknown, ids: OrderMessageIds): A2AMessage {
  return {
    role,
    messageId: ids.messageId,
    ...(ids.taskId !== undefined ? { taskId: ids.taskId } : {}),
    contextId: ids.contextId,
    referenceTaskIds: [...ids.referenceTaskIds],
    extensions: [ORDER_EXTENSION_URI],
    parts: [{ data, mediaType: 'application/json' }],
  };
}

/**
 * Feature 003 (D-047, D-048): a client order message. No taskId (a new task is created), the
 * negotiation's contextId, referenceTaskIds = [negotiation taskId], extensions = [order URI].
 */
export const buildOrderUserMessage = (
  data: unknown,
  ids: Omit<OrderMessageIds, 'taskId'>,
): A2AMessage => orderMessage('ROLE_USER', data, ids);

/** Feature 003: the seller's status message; `extensions` reports the order extension (field 7). */
export const buildOrderAgentMessage = (
  data: unknown,
  ids: OrderMessageIds & { readonly taskId: string },
): A2AMessage => orderMessage('ROLE_AGENT', data, ids);

function paymentMessage(role: A2AMessage['role'], data: unknown, ids: OrderMessageIds): A2AMessage {
  return { ...orderMessage(role, data, ids), extensions: [PAYMENT_EXTENSION_URI] };
}

/** Feature 009: a client payment message, correlated like an order message. */
export const buildPaymentUserMessage = (
  data: unknown,
  ids: Omit<OrderMessageIds, 'taskId'>,
): A2AMessage => paymentMessage('ROLE_USER', data, ids);

/** Feature 009: the seller's status message for a payment request. */
export const buildPaymentAgentMessage = (
  data: unknown,
  ids: OrderMessageIds & { readonly taskId: string },
): A2AMessage => paymentMessage('ROLE_AGENT', data, ids);

export function buildTask(input: {
  id: string;
  contextId: string;
  state: TaskState;
  timestamp: string;
  statusMessage?: A2AMessage;
}): A2ATask {
  return {
    id: input.id,
    contextId: input.contextId,
    status: {
      state: input.state,
      ...(input.statusMessage !== undefined ? { message: input.statusMessage } : {}),
      timestamp: input.timestamp,
    },
  };
}

export function sendMessageParams(msg: A2AMessage): Record<string, unknown> {
  return { message: msg, configuration: { acceptedOutputModes: ['application/json'] } };
}
