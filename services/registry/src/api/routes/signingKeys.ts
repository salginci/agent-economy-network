// SPDX-License-Identifier: Apache-2.0
// POST /v1/agents/registration-challenges (owner) and GET /v1/agents/{agentId}/signing-key (public;
// contracts/openapi.yaml `createRegistrationChallenge`, `getAgentSigningKey`; D-064).
import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { parseAgentId } from '../../domain/ids.js';
import {
  findActiveSigningKey,
  issueRegistrationChallenge,
  type ChallengeDependencies,
} from '../../domain/keys/signingKeys.js';
import { directClientKey, type ClientKey } from '../clientAddress.js';
import { ProblemError } from '../problems.js';
import type { RateLimiter } from '../rateLimit.js';

const challengeBody = {
  type: 'object',
  additionalProperties: false,
  required: ['origin', 'publicKey'],
  properties: {
    origin: { type: 'string', minLength: 1, maxLength: 2048 },
    publicKey: { type: 'object' },
  },
} as const;

export function registerRegistrationChallengeRoute(
  app: FastifyInstance,
  deps: ChallengeDependencies,
): void {
  app.post<{ Body: { origin: string; publicKey: unknown } }>(
    '/v1/agents/registration-challenges',
    { config: { auth: 'owner' }, schema: { body: challengeBody } },
    async (request, reply) => {
      if (request.principal === null) throw new ProblemError('UNAUTHENTICATED');
      const view = await issueRegistrationChallenge(deps, request.principal, request.body);
      return reply.code(201).header('cache-control', 'no-store').send(view);
    },
  );
}

/**
 * The same opaque value for every agent of one owner, so a receiver can share one budget among them
 * (D-068). It is keyed with a Registry secret and reveals nothing about the owner except which agents
 * share it.
 */
export function ownerGroupOf(secret: Buffer, issuer: string, subject: string): string {
  return createHmac('sha256', secret)
    .update(`aen-owner-group\n${JSON.stringify([issuer, subject])}`)
    .digest('base64url')
    .slice(0, 22);
}

export function registerSigningKeyRoute(
  app: FastifyInstance,
  deps: {
    readonly pool: pg.Pool;
    readonly rateLimiter: RateLimiter;
    readonly cursorSigningKey: Buffer;
    readonly clientKey?: ClientKey;
  },
): void {
  app.get<{ Params: { agentId: string } }>(
    '/v1/agents/:agentId/signing-key',
    { config: { auth: 'public' } },
    async (request, reply) => {
      // Its own budget, never shared with discovery (H-07).
      await deps.rateLimiter.enforce(
        deps.pool,
        'key_resolution_ip',
        (deps.clientKey ?? directClientKey)(request),
      );
      const agentId = parseAgentId(request.params.agentId);
      const key = agentId === null ? null : await findActiveSigningKey(deps.pool, agentId);
      reply.header('cache-control', 'no-store');
      if (key === null) throw new ProblemError('NOT_FOUND');
      const { ownerIssuer, ownerSubject, ...view } = key;
      return {
        ...view,
        ownerGroup: ownerGroupOf(deps.cursorSigningKey, ownerIssuer, ownerSubject),
      };
    },
  );
}
