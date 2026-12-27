// SPDX-License-Identifier: Apache-2.0
// Owner catalog interface (Feature 002 T041; FR-015a, I-3; contracts/market-agent-owner.openapi.yaml).
// Authority: the caller's Authorization is forwarded to the Registry's
// GET /v1/owners/me/agents/{marketAgentId}; a 200 means the caller owns this Market Agent. No
// caller-supplied owner identifier is accepted. Failures are uniform: 401 (authentication failed),
// 404 (not the owner, or no such product), 400 (validation), 503 (Registry unavailable).
// Feature 003 OD-9: 409 STOCK_CHANGED for a stale expected stock; the Registry ownership call always
// completes before the catalog write transaction starts (D-050).
import type { FastifyInstance, FastifyReply } from 'fastify';
import { Secret } from '../../shared/config.js';
import type { RegistryClient } from '../../shared/registryClient.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import {
  CatalogError,
  listProducts,
  removeProduct,
  upsertProduct,
  type CatalogErrorCode,
  type ProductInput,
} from './repository.js';

export const CATALOG_PREFIX = '/owner/v1/catalog/products';
const PRODUCT_ID = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_STOCK = Number.MAX_SAFE_INTEGER;

type Code =
  'VALIDATION_FAILED' | 'UNAUTHENTICATED' | 'NOT_FOUND' | 'REGISTRY_UNAVAILABLE' | CatalogErrorCode;
const PROBLEMS: Readonly<Record<Code, { status: number; title: string }>> = {
  VALIDATION_FAILED: { status: 400, title: 'Invalid request' },
  // Feature 003 OD-9 (D-050): stock edits on existing products are compare-and-set.
  STOCK_REQUIRED: { status: 400, title: 'A new product needs a stock quantity' },
  EXPECTED_STOCK_REQUIRED: {
    status: 400,
    title: 'Changing the stock of an existing product needs the expected stock',
  },
  EXPECTED_STOCK_NOT_ALLOWED: { status: 400, title: 'A new product takes no expected stock' },
  STOCK_CHANGED: { status: 409, title: 'Stock changed since it was read; nothing was applied' },
  UNAUTHENTICATED: { status: 401, title: 'Owner authentication failed' },
  NOT_FOUND: { status: 404, title: 'Not found' },
  REGISTRY_UNAVAILABLE: { status: 503, title: 'Registry unavailable' },
};

export function problem(
  reply: FastifyReply,
  code: Code,
  extra: Record<string, unknown> = {},
): FastifyReply {
  const p = PROBLEMS[code];
  if (code === 'UNAUTHENTICATED') reply.header('www-authenticate', 'Bearer');
  return reply
    .code(p.status)
    .type('application/problem+json')
    .send({ type: 'about:blank', title: p.title, status: p.status, code, ...extra });
}

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim().length >= 1 && v.length <= max;

function parseInput(raw: unknown): ProductInput | null {
  if (typeof raw !== 'string') return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const allowed = [
    'name',
    'unit',
    'currency',
    'listPriceCents',
    'floorPriceCents',
    'stockQuantity',
    'expectedStockQuantity',
  ];
  if (Object.keys(o).some((k) => !allowed.includes(k))) return null;
  if (!isText(o['name'], 200) || !isText(o['unit'], 32) || o['currency'] !== 'USD') return null;
  if (!isInt(o['listPriceCents'], 1, 100_000_000) || !isInt(o['floorPriceCents'], 1, 100_000_000))
    return null;
  if (o['floorPriceCents'] > o['listPriceCents']) return null;
  // Stock representation and validation are unchanged (integer >= 0); both are optional here and
  // the OD-9 rules for new and existing products are applied in the repository transaction.
  const stock = o['stockQuantity'];
  const expected = o['expectedStockQuantity'];
  if (stock !== undefined && !isInt(stock, 0, MAX_STOCK)) return null;
  if (expected !== undefined && !isInt(expected, 0, MAX_STOCK)) return null;
  return {
    name: o['name'],
    unit: o['unit'],
    currency: 'USD',
    listPriceCents: o['listPriceCents'],
    floorPriceCents: o['floorPriceCents'],
    ...(stock !== undefined ? { stockQuantity: stock } : {}),
    ...(expected !== undefined ? { expectedStockQuantity: expected } : {}),
  };
}

/**
 * Registry-verified ownership of this Market Agent; sends the failure itself when not authorized.
 * Shared by the owner catalog routes and (Feature 003 T057) the owner order listing.
 */
export async function authorizeOwner(
  deps: { registry: RegistryClient; marketAgentId: string },
  authorization: string | undefined,
  reply: FastifyReply,
): Promise<boolean> {
  if (typeof authorization !== 'string' || !/^bearer\s+\S+/i.test(authorization)) {
    problem(reply, 'UNAUTHENTICATED');
    return false;
  }
  const owned = await deps.registry.getOwnedAgent(deps.marketAgentId, new Secret(authorization));
  if (owned.ok) return true;
  problem(
    reply,
    owned.code === 'UNAUTHORIZED'
      ? 'UNAUTHENTICATED'
      : owned.code === 'NOT_FOUND'
        ? 'NOT_FOUND'
        : 'REGISTRY_UNAVAILABLE',
  );
  return false;
}

export function registerCatalogRoutes(
  app: FastifyInstance,
  deps: { store: AgentStore; registry: RegistryClient; marketAgentId: string },
): void {
  const authorize = (authorization: string | undefined, reply: FastifyReply) =>
    authorizeOwner(deps, authorization, reply);

  app.get<{ Querystring: { includeRemoved?: string } }>(CATALOG_PREFIX, async (request, reply) => {
    if (!(await authorize(request.headers.authorization, reply))) return reply;
    const includeRemoved = request.query.includeRemoved === 'true';
    return reply.type('application/json').send({ data: listProducts(deps.store, includeRemoved) });
  });

  app.put<{ Params: { productId: string } }>(
    `${CATALOG_PREFIX}/:productId`,
    async (request, reply) => {
      if (!(await authorize(request.headers.authorization, reply))) return reply;
      const input = parseInput(request.body);
      if (!PRODUCT_ID.test(request.params.productId) || input === null)
        return problem(reply, 'VALIDATION_FAILED');
      try {
        return reply
          .type('application/json')
          .send(upsertProduct(deps.store, request.params.productId, input));
      } catch (error) {
        if (!(error instanceof CatalogError)) throw error;
        return problem(
          reply,
          error.code,
          error.currentStockQuantity !== undefined
            ? { currentStockQuantity: error.currentStockQuantity }
            : {},
        );
      }
    },
  );

  app.delete<{ Params: { productId: string } }>(
    `${CATALOG_PREFIX}/:productId`,
    async (request, reply) => {
      if (!(await authorize(request.headers.authorization, reply))) return reply;
      if (!PRODUCT_ID.test(request.params.productId)) return problem(reply, 'NOT_FOUND');
      const removed = removeProduct(deps.store, request.params.productId);
      return removed === undefined
        ? problem(reply, 'NOT_FOUND')
        : reply.type('application/json').send(removed);
    },
  );
}
