// A2A v1.0.1 Message and Task builders (Feature 002 T024; contracts/a2a-mapping.md §3–§4).
import { NEGOTIATION_EXTENSION_URI } from '../negotiation/contract.js';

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
