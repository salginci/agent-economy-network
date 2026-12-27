// SPDX-License-Identifier: Apache-2.0
// GET /v1/agents (T077; FR-007, FR-008, R-09, R-11, D-022; contracts/openapi.yaml `discoverAgents`).
// Public. The per-IP public-read limit (60 per 60 s and 20 per 10 s, shared with profile reads) is
// applied first, keyed on the socket peer address (forwarding headers are never trusted). Results
// use the US4 public-profile projection, so no owner, challenge, attempt or audit data is exposed.
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { directClientKey, type ClientKey } from '../clientAddress.js';
import { decodeCursor, encodeCursor, type DiscoveryFilters } from '../../domain/agents/cursor.js';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  discoverActiveAgents,
} from '../../domain/agents/discovery.js';
import { toPublicProfile } from '../projections/publicProfile.js';
import { ProblemError } from '../problems.js';
import type { RateLimiter } from '../rateLimit.js';

export interface DiscoveryDependencies {
  readonly clientKey?: ClientKey;
  readonly pool: pg.Pool;
  readonly rateLimiter: RateLimiter;
  /** HMAC key for cursors (AEN_CURSOR_SIGNING_KEY). */
  readonly cursorSigningKey: Buffer;
}

interface DiscoverQuery {
  skillId?: string;
  tag?: string;
  limit?: string;
  cursor?: string;
}

const querySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    skillId: { type: 'string', minLength: 1, maxLength: 128 },
    tag: { type: 'string', minLength: 1, maxLength: 64 },
    limit: { type: 'string', pattern: '^[0-9]{1,3}$' },
    cursor: { type: 'string', minLength: 1, maxLength: 512 },
  },
} as const;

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

export function registerDiscoverRoute(app: FastifyInstance, deps: DiscoveryDependencies): void {
  app.get<{ Querystring: DiscoverQuery }>(
    '/v1/agents',
    { config: { auth: 'public' }, schema: { querystring: querySchema } },
    async (request) => {
      await deps.rateLimiter.enforce(
        deps.pool,
        'public_read_ip',
        (deps.clientKey ?? directClientKey)(request),
      );
      const filters: DiscoveryFilters = {
        ...(request.query.skillId !== undefined ? { skillId: request.query.skillId } : {}),
        // C-004: tags are matched in lowercase; input is lowercased before matching.
        ...(request.query.tag !== undefined ? { tag: request.query.tag.toLowerCase() } : {}),
      };
      const limit = parseLimit(request.query.limit);
      const after =
        request.query.cursor === undefined
          ? null
          : decodeCursor(request.query.cursor, filters, deps.cursorSigningKey);
      const page = await discoverActiveAgents(deps.pool, filters, { limit, after });
      return {
        data: page.rows.map(toPublicProfile),
        nextCursor:
          page.nextAfter === null
            ? null
            : encodeCursor(page.nextAfter, filters, deps.cursorSigningKey),
      };
    },
  );
}
