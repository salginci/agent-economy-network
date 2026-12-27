// SPDX-License-Identifier: Apache-2.0
// POST /v1/agents (T044; contracts/openapi.yaml `registerAgent`).
// Owner-only: authentication runs in the server's onRequest hook before any parsing or lookup.
import type { FastifyInstance } from 'fastify';
import {
  registerAgent,
  type RegisterAgentInput,
  type RegistrationDependencies,
} from '../../domain/agents/register.js';
import { parseIdempotencyKey } from '../idempotency.js';
import { ProblemError } from '../problems.js';

const bodySchema = {
  type: 'object',
  additionalProperties: false,
  required: ['origin'],
  properties: {
    origin: { type: 'string', minLength: 1, maxLength: 2048 },
    publicKey: { type: 'object' },
    registrationChallengeId: { type: 'string', maxLength: 36 },
    challenge: { type: 'string', maxLength: 64 },
    proof: { type: 'string', maxLength: 128 },
  },
} as const;

export function registerRegisterAgentRoute(
  app: FastifyInstance,
  deps: RegistrationDependencies,
): void {
  app.post<{ Body: RegisterAgentInput['body'] }>(
    '/v1/agents',
    { config: { auth: 'owner' }, schema: { body: bodySchema } },
    async (request, reply) => {
      const principal = request.principal;
      if (principal === null) throw new ProblemError('UNAUTHENTICATED');
      const idempotencyKey = parseIdempotencyKey(request.headers['idempotency-key']);
      const result = await registerAgent(deps, { principal, idempotencyKey, body: request.body });
      return reply.code(result.status).send(result.body);
    },
  );
}
