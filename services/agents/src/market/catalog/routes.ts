// Owner catalog interface (Feature 002 T041; FR-015a, I-3; contracts/market-agent-owner.openapi.yaml).
// Authority: the caller's Authorization is forwarded to the Registry's
// GET /v1/owners/me/agents/{marketAgentId}; a 200 means the caller owns this Market Agent. No
// caller-supplied owner identifier is accepted. Failures are uniform: 401 (authentication failed),
// 404 (not the owner, or no such product), 400 (validation), 503 (Registry unavailable).
import type { FastifyInstance, FastifyReply } from 'fastify';
import { Secret } from '../../shared/config.js';
import type { RegistryClient } from '../../shared/registryClient.js';
import type { AgentStore } from '../../shared/store/sqlite.js';
import { listProducts, removeProduct, upsertProduct, type ProductInput } from './repository.js';

export const CATALOG_PREFIX = '/owner/v1/catalog/products';
const PRODUCT_ID = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_STOCK = Number.MAX_SAFE_INTEGER;

type Code = 'VALIDATION_FAILED' | 'UNAUTHENTICATED' | 'NOT_FOUND' | 'REGISTRY_UNAVAILABLE';
const PROBLEMS: Readonly<Record<Code, { status: number; title: string }>> = {
  VALIDATION_FAILED: { status: 400, title: 'Invalid request' },
  UNAUTHENTICATED: { status: 401, title: 'Owner authentication failed' },
  NOT_FOUND: { status: 404, title: 'Not found' },
  REGISTRY_UNAVAILABLE: { status: 503, title: 'Registry unavailable' },
};

function problem(reply: FastifyReply, code: Code): FastifyReply {
  const p = PROBLEMS[code];
  if (code === 'UNAUTHENTICATED') reply.header('www-authenticate', 'Bearer');
  return reply
    .code(p.status)
    .type('application/problem+json')
    .send({ type: 'about:blank', title: p.title, status: p.status, code });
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
  ];
  if (Object.keys(o).some((k) => !allowed.includes(k))) return null;
  if (!isText(o['name'], 200) || !isText(o['unit'], 32) || o['currency'] !== 'USD') return null;
  if (!isInt(o['listPriceCents'], 1, 100_000_000) || !isInt(o['floorPriceCents'], 1, 100_000_000))
    return null;
  if (o['floorPriceCents'] > o['listPriceCents'] || !isInt(o['stockQuantity'], 0, MAX_STOCK))
    return null;
  return {
    name: o['name'],
    unit: o['unit'],
    currency: 'USD',
    listPriceCents: o['listPriceCents'],
    floorPriceCents: o['floorPriceCents'],
    stockQuantity: o['stockQuantity'],
  };
}

export function registerCatalogRoutes(
  app: FastifyInstance,
  deps: { store: AgentStore; registry: RegistryClient; marketAgentId: string },
): void {
  /** Registry-verified ownership of this Market Agent; sends the failure itself when not authorized. */
  async function authorize(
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
      return reply
        .type('application/json')
        .send(upsertProduct(deps.store, request.params.productId, input));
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
