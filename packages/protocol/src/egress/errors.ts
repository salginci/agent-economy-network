// SPDX-License-Identifier: Apache-2.0
// Bounded egress failure codes (data-model.md §3). Messages are never sent to clients; attempts
// record only the code.
export type EgressResultCode =
  | 'DESTINATION_FORBIDDEN'
  | 'LOCALHOST_NOT_LOOPBACK'
  | 'CONNECT_FAILED'
  | 'TLS_FAILED'
  | 'TIMEOUT'
  | 'REDIRECT_NOT_ALLOWED'
  | 'HTTP_STATUS_NOT_OK'
  | 'RESPONSE_TOO_LARGE'
  | 'CONTENT_TYPE_INVALID';

export class EgressError extends Error {
  public readonly code: EgressResultCode;

  public constructor(code: EgressResultCode) {
    super(code);
    this.name = 'EgressError';
    this.code = code;
  }
}
