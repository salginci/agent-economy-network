// SPDX-License-Identifier: Apache-2.0
// JSON-RPC 2.0 and A2A v1.0.1 errors (Feature 002 T024; contracts/a2a-mapping.md §5; A2A §5.4, §9.5).
// AEN-specific reasons are carried as google.rpc.ErrorInfo entries in `error.data`.

export const A2A_ERROR = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  TASK_NOT_FOUND: -32001,
  TASK_NOT_CANCELABLE: -32002,
  UNSUPPORTED_OPERATION: -32004,
  CONTENT_TYPE_NOT_SUPPORTED: -32005,
  INVALID_AGENT_RESPONSE: -32006,
  EXTENSION_SUPPORT_REQUIRED: -32008,
  VERSION_NOT_SUPPORTED: -32009,
} as const;

export type NegotiationErrorReason =
  | 'NEGOTIATION_CONTRACT_INVALID'
  | 'OFFER_SUPERSEDED'
  | 'ROUND_LIMIT_EXCEEDED'
  | 'MESSAGE_ID_REUSED';

/** Feature 003 order reasons (D-048, OD-10; contracts/a2a-order-mapping.md §5), domain aen.order. */
export type OrderErrorReason =
  | 'ORDER_EXTENSION_NOT_ACTIVATED'
  | 'ORDER_CONTRACT_INVALID'
  | 'ORDER_CORRELATION_MISMATCH'
  | 'NEGOTIATION_NOT_FOUND'
  | 'ORDER_NOT_FOUND';

export type AenErrorReason = NegotiationErrorReason | OrderErrorReason;

export const ERROR_INFO_TYPE = 'type.googleapis.com/google.rpc.ErrorInfo';
export const ERROR_DOMAIN = 'aen.negotiation';
export const ORDER_ERROR_DOMAIN = 'aen.order';
export type ErrorDomain = typeof ERROR_DOMAIN | typeof ORDER_ERROR_DOMAIN;

export type RpcId = string | number | null;

export interface ErrorInfo {
  readonly '@type': typeof ERROR_INFO_TYPE;
  readonly reason: string;
  readonly domain: ErrorDomain;
}

export interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: readonly ErrorInfo[];
}

export interface JsonRpcErrorResponse {
  readonly jsonrpc: '2.0';
  readonly id: RpcId;
  readonly error: JsonRpcError;
}

export interface JsonRpcSuccessResponse<T> {
  readonly jsonrpc: '2.0';
  readonly id: RpcId;
  readonly result: T;
}

export class RpcError extends Error {
  public readonly code: number;
  public readonly reason: AenErrorReason | undefined;
  public readonly domain: ErrorDomain;

  public constructor(
    code: number,
    message: string,
    reason?: AenErrorReason,
    domain: ErrorDomain = ERROR_DOMAIN,
  ) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.reason = reason;
    this.domain = domain;
  }

  public toJson(): JsonRpcError {
    return this.reason === undefined
      ? { code: this.code, message: this.message }
      : {
          code: this.code,
          message: this.message,
          data: [{ '@type': ERROR_INFO_TYPE, reason: this.reason, domain: this.domain }],
        };
  }
}

export const rpcErrors = {
  parse: () => new RpcError(A2A_ERROR.PARSE_ERROR, 'Parse error'),
  invalidRequest: () => new RpcError(A2A_ERROR.INVALID_REQUEST, 'Invalid Request'),
  methodNotFound: () => new RpcError(A2A_ERROR.METHOD_NOT_FOUND, 'Method not found'),
  invalidParams: (reason?: NegotiationErrorReason) =>
    new RpcError(A2A_ERROR.INVALID_PARAMS, 'Invalid params', reason),
  contractInvalid: () =>
    new RpcError(A2A_ERROR.INVALID_PARAMS, 'Invalid params', 'NEGOTIATION_CONTRACT_INVALID'),
  taskNotFound: () => new RpcError(A2A_ERROR.TASK_NOT_FOUND, 'Task not found'),
  taskNotCancelable: () => new RpcError(A2A_ERROR.TASK_NOT_CANCELABLE, 'Task cannot be canceled'),
  unsupported: () =>
    new RpcError(A2A_ERROR.UNSUPPORTED_OPERATION, 'This operation is not supported'),
  extensionRequired: () =>
    new RpcError(A2A_ERROR.EXTENSION_SUPPORT_REQUIRED, 'The AEN negotiation extension is required'),
  signedRequestRequired: () =>
    new RpcError(
      A2A_ERROR.EXTENSION_SUPPORT_REQUIRED,
      'The AEN signed-request extension is required',
    ),
  versionNotSupported: () =>
    new RpcError(A2A_ERROR.VERSION_NOT_SUPPORTED, 'A2A version not supported'),
  internal: () => new RpcError(A2A_ERROR.INTERNAL_ERROR, 'Internal error'),
  /** Feature 003: -32602 with an aen.order reason (never -32008 for the optional order extension). */
  orderInvalidParams: (
    reason: Extract<
      OrderErrorReason,
      'ORDER_EXTENSION_NOT_ACTIVATED' | 'ORDER_CONTRACT_INVALID' | 'ORDER_CORRELATION_MISMATCH'
    >,
  ) => new RpcError(A2A_ERROR.INVALID_PARAMS, 'Invalid params', reason, ORDER_ERROR_DOMAIN),
  /** Feature 003: uniform not-found (existence not revealed), -32001 with an aen.order reason. */
  orderNotFound: (reason: Extract<OrderErrorReason, 'NEGOTIATION_NOT_FOUND' | 'ORDER_NOT_FOUND'>) =>
    new RpcError(A2A_ERROR.TASK_NOT_FOUND, 'Task not found', reason, ORDER_ERROR_DOMAIN),
};

export function errorResponse(id: RpcId, error: RpcError): JsonRpcErrorResponse {
  return { jsonrpc: '2.0', id, error: error.toJson() };
}

export function successResponse<T>(id: RpcId, result: T): JsonRpcSuccessResponse<T> {
  return { jsonrpc: '2.0', id, result };
}
