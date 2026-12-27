// SPDX-License-Identifier: Apache-2.0
// Verification attempt routes (T062; contracts/openapi.yaml `requestVerification`,
// `getVerificationAttempt`). Both are owner-only and resolve ownership before anything else; the
// attempt read stays available to the owner after deactivation (FR-025).
import type { FastifyInstance } from 'fastify';
import {
  getOwnedAttempt,
  requestVerification,
  type VerificationRequestDependencies,
} from '../../domain/verification/requestAttempt.js';
import { ProblemError } from '../problems.js';

export function registerVerificationRoutes(
  app: FastifyInstance,
  deps: VerificationRequestDependencies,
): void {
  app.post<{ Params: { agentId: string } }>(
    '/v1/agents/:agentId/verification-attempts',
    { config: { auth: 'owner' } },
    async (request, reply) => {
      if (request.principal === null) throw new ProblemError('UNAUTHENTICATED');
      const result = await requestVerification(deps, request.principal, request.params.agentId);
      return reply.code(result.status).send(result.attempt);
    },
  );

  app.get<{ Params: { agentId: string; attemptId: string } }>(
    '/v1/agents/:agentId/verification-attempts/:attemptId',
    { config: { auth: 'owner' } },
    async (request) => {
      if (request.principal === null) throw new ProblemError('UNAUTHENTICATED');
      return getOwnedAttempt(
        deps.pool,
        request.principal,
        request.params.agentId,
        request.params.attemptId,
      );
    },
  );
}
