// SPDX-License-Identifier: Apache-2.0
// GET /v1/agents/{agentId} (T071; FR-007, FR-009, R-11, D-022; contracts/openapi.yaml
// `getPublicAgentProfile`). Public and read-only. The per-IP public-read limit (two fixed windows:
// 60 per 60 s and 20 per 10 s) is applied first. Unknown, malformed, PENDING_VERIFICATION and
// DEACTIVATED IDs all return the same 404 body.
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { parseAgentId } from '../../domain/ids.js';
import { directClientKey, type ClientKey } from '../clientAddress.js';
import {
  PUBLIC_PROFILE_COLUMNS,
  toPublicProfile,
  type PublicProfileRow,
} from '../projections/publicProfile.js';
import { ProblemError } from '../problems.js';
import type { RateLimiter } from '../rateLimit.js';

export interface PublicProfileDependencies {
  readonly pool: pg.Pool;
  readonly rateLimiter: RateLimiter;
  readonly clientKey?: ClientKey;
}

export function registerPublicProfileRoute(
  app: FastifyInstance,
  deps: PublicProfileDependencies,
): void {
  app.get<{ Params: { agentId: string } }>(
    '/v1/agents/:agentId',
    { config: { auth: 'public' } },
    async (request) => {
      // Forwarding headers are read only from configured trusted proxies (D-068).
      await deps.rateLimiter.enforce(
        deps.pool,
        'public_read_ip',
        (deps.clientKey ?? directClientKey)(request),
      );
      const agentId = parseAgentId(request.params.agentId);
      if (agentId === null) throw new ProblemError('NOT_FOUND');
      const { rows } = await deps.pool.query<PublicProfileRow>(
        `SELECT ${PUBLIC_PROFILE_COLUMNS} FROM agent WHERE agent_id = $1 AND status = 'ACTIVE'`,
        [agentId],
      );
      const row = rows[0];
      if (row === undefined) throw new ProblemError('NOT_FOUND');
      return toPublicProfile(row);
    },
  );
}
