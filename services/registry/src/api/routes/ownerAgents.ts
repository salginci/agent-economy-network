// SPDX-License-Identifier: Apache-2.0
// Owner management routes (T086, T087, T088, T089; contracts/openapi.yaml listOwnedAgents,
// getOwnedAgent, changeAgentOrigin, renewChallenge, deactivateAgent). All are owner-only: the server
// authenticates in onRequest, and every agent operation resolves ownership before anything else.
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  changeAgentOrigin,
  type OwnerOperationDependencies,
} from '../../domain/agents/changeOrigin.js';
import { decodeCursor, encodeCursor } from '../../domain/agents/cursor.js';
import { deactivateAgent } from '../../domain/agents/deactivate.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../../domain/agents/discovery.js';
import { findOwnedAgent } from '../../domain/agents/ownedAgent.js';
import { renewChallenge } from '../../domain/challenges/renew.js';
import { observeOwnerOperation } from '../../observability/ownerOperations.js';
import { parseIdempotencyKey } from '../idempotency.js';
import {
  OWNER_AGENT_COLUMNS,
  buildOwnerView,
  loadOwnerAgent,
  type OwnerAgentRow,
} from '../projections/ownerView.js';
import { ProblemError } from '../problems.js';

export type OwnerRouteDependencies = OwnerOperationDependencies & {
  readonly cursorSigningKey: Buffer;
};

function principalOf(request: { principal: { issuer: string; subject: string } | null }) {
  if (request.principal === null) throw new ProblemError('UNAUTHENTICATED');
  return request.principal;
}

/** Owner-list cursors are bound to the owner, so they cannot be used for discovery or by others. */
function ownerScope(issuer: string, subject: string): string {
  return `owner:${createHash('sha256')
    .update(JSON.stringify([issuer, subject]))
    .digest('base64url')}`;
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PAGE_SIZE;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_SIZE) {
    throw new ProblemError('VALIDATION_FAILED', {
      errors: [{ field: '/limit', message: `must be an integer from 1 to ${MAX_PAGE_SIZE}` }],
    });
  }
  return limit;
}

const originBody = {
  type: 'object',
  additionalProperties: false,
  required: ['origin'],
  properties: { origin: { type: 'string', minLength: 1, maxLength: 2048 } },
} as const;

export function registerOwnerRoutes(app: FastifyInstance, deps: OwnerRouteDependencies): void {
  app.get<{ Querystring: { limit?: string; cursor?: string } }>(
    '/v1/owners/me/agents',
    {
      config: { auth: 'owner' },
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            limit: { type: 'string', pattern: '^[0-9]{1,3}$' },
            cursor: { type: 'string', minLength: 1, maxLength: 512 },
          },
        },
      },
    },
    async (request) => {
      const p = principalOf(request);
      const scope = ownerScope(p.issuer, p.subject);
      const limit = parseLimit(request.query.limit);
      const after =
        request.query.cursor === undefined
          ? null
          : decodeCursor(request.query.cursor, {}, deps.cursorSigningKey, scope);
      const { rows } = await deps.pool.query<OwnerAgentRow>(
        `SELECT ${OWNER_AGENT_COLUMNS} FROM agent
          WHERE owner_issuer = $1 AND owner_subject = $2 AND ($3::uuid IS NULL OR agent_id > $3::uuid)
          ORDER BY agent_id LIMIT $4`,
        [p.issuer, p.subject, after, limit + 1],
      );
      const page = rows.slice(0, limit);
      const data = [];
      for (const row of page) data.push(await buildOwnerView(deps.pool, row));
      const last = page.at(-1);
      return {
        data,
        nextCursor:
          rows.length > limit && last
            ? encodeCursor(last.agent_id, {}, deps.cursorSigningKey, scope)
            : null,
      };
    },
  );

  app.get<{ Params: { agentId: string } }>(
    '/v1/owners/me/agents/:agentId',
    { config: { auth: 'owner' } },
    async (request) => {
      const owned = await findOwnedAgent(deps.pool, request.params.agentId, principalOf(request));
      if (owned === null) throw new ProblemError('NOT_FOUND');
      const agent = await loadOwnerAgent(deps.pool, owned.agent_id);
      if (agent === null) throw new ProblemError('NOT_FOUND');
      return buildOwnerView(deps.pool, agent);
    },
  );

  app.patch<{ Params: { agentId: string }; Body: { origin: string } }>(
    '/v1/agents/:agentId',
    { config: { auth: 'owner' }, schema: { body: originBody } },
    async (request) =>
      observeOwnerOperation(
        { metrics: deps.metrics, log: request.log },
        'change_origin',
        async (observation) => {
          const p = principalOf(request);
          // Ownership is resolved before the Idempotency-Key is validated, so non-owners always get 404.
          if ((await findOwnedAgent(deps.pool, request.params.agentId, p)) === null)
            throw new ProblemError('NOT_FOUND');
          const idempotencyKey = parseIdempotencyKey(request.headers['idempotency-key']);
          return changeAgentOrigin(
            deps,
            p,
            request.params.agentId,
            { idempotencyKey, body: request.body },
            observation,
          );
        },
      ),
  );

  app.post<{ Params: { agentId: string } }>(
    '/v1/agents/:agentId/challenges',
    { config: { auth: 'owner' } },
    async (request, reply) => {
      const body = await observeOwnerOperation(
        { metrics: deps.metrics, log: request.log },
        'renew_challenge',
        async (observation) => {
          const p = principalOf(request);
          if ((await findOwnedAgent(deps.pool, request.params.agentId, p)) === null)
            throw new ProblemError('NOT_FOUND');
          const idempotencyKey = parseIdempotencyKey(request.headers['idempotency-key']);
          return renewChallenge(deps, p, request.params.agentId, { idempotencyKey }, observation);
        },
      );
      return reply.code(201).send(body);
    },
  );

  app.delete<{ Params: { agentId: string } }>(
    '/v1/agents/:agentId',
    { config: { auth: 'owner' } },
    async (request) =>
      observeOwnerOperation(
        { metrics: deps.metrics, log: request.log },
        'deactivate',
        async (observation) =>
          deactivateAgent(deps, principalOf(request), request.params.agentId, observation),
      ),
  );
}
