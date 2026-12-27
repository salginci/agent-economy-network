// SPDX-License-Identifier: Apache-2.0
// Market Agent request authentication: the SDK receiver (D-054, D-064, D-065) with this agent's store
// for replay nonces and events. Events record reason codes and the verified caller only.
import type { FastifyReply } from 'fastify';
import {
  authFailureResponse,
  createAuthenticator as createReceiver,
  type Authenticator,
  type AuthenticatorDependencies as ReceiverDependencies,
} from '@aen/agent-sdk/receiver/authenticator';
import { nonceStatements } from '@aen/agent-sdk/receiver/nonces';
import { appendEvent } from '../shared/events.js';
import type { AgentStore } from '../shared/store/sqlite.js';

export {
  REVOCATION_WINDOW_MS,
  RevocationWindowError,
  type AuthOutcome,
  type AuthRejectReason,
  type Authenticator,
  type SignedRequest,
} from '@aen/agent-sdk/receiver/authenticator';

export type AuthenticatorDependencies = Omit<ReceiverDependencies, 'nonces' | 'events'> & {
  readonly store: AgentStore;
};

export function createAuthenticator({ store, ...deps }: AuthenticatorDependencies): Authenticator {
  const record = (
    type: 'AUTH_ACCEPTED' | 'AUTH_REJECTED' | 'ACTIVE_CHECK_PASSED' | 'ACTIVE_CHECK_FAILED',
    summary: Record<string, unknown>,
  ) => store.transaction(() => appendEvent(store, { type, summary }));

  return createReceiver({
    ...deps,
    nonces: {
      has: (nonce) => nonceStatements(store.db).has(nonce),
      consume: (nonce, expiredBefore) =>
        store.transaction((db) => nonceStatements(db).consume(nonce, expiredBefore)),
    },
    events: {
      accepted: (callerAgentId) => {
        record('AUTH_ACCEPTED', { callerAgentId });
        record('ACTIVE_CHECK_PASSED', { callerAgentId });
      },
      rejected: (reason) => record('AUTH_REJECTED', { reason }),
      unavailable: (reason) => record('ACTIVE_CHECK_FAILED', { reason }),
      suppressed: (summary) => record('AUTH_REJECTED', { reason: 'SUPPRESSED', ...summary }),
    },
  });
}

export function sendAuthFailure(
  reply: FastifyReply,
  status: 401 | 429 | 503,
  retryAfterSeconds?: number,
): FastifyReply {
  const failure = authFailureResponse(status, retryAfterSeconds);
  return reply.code(failure.status).headers(failure.headers).send(failure.body);
}
