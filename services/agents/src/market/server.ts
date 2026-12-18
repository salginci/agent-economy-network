// Market Agent HTTP server (Feature 002 T028; FR-009, D-039, D-043). Serves:
// - its Agent Card at /.well-known/agent-card.json;
// - the A2A JSON-RPC endpoint at /a2a/jsonrpc (authenticated; see auth.ts and a2a/);
// - the owner catalog interface at /owner/v1/... (see catalog/);
// - the owner order listing at /owner/v1/orders (Feature 003; see order/routes.ts).
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { A2A_JSONRPC_PATH, AGENT_CARD_PATH, buildMarketCard } from '../shared/cards.js';
import type { MarketConfig } from '../shared/config.js';
import { createHttpServer, type HttpObserver } from '../shared/http.js';
import type { RegistryClient } from '../shared/registryClient.js';
import type { AgentStore } from '../shared/store/sqlite.js';
import { sendAuthFailure, type Authenticator } from './auth.js';
import { registerCatalogRoutes } from './catalog/routes.js';
import { createA2AHandler } from './a2a/handler.js';
import { registerOrderRoutes } from './order/routes.js';

export interface MarketServerDeps {
  /** Observation only (contract audits). */
  readonly onResponse?: HttpObserver;
  readonly config: MarketConfig;
  readonly store: AgentStore;
  readonly registry: RegistryClient;
  readonly logger: Logger;
  readonly authenticator: Authenticator;
}

export async function buildMarketServer(deps: MarketServerDeps): Promise<FastifyInstance> {
  const app = createHttpServer(deps.logger, deps.onResponse);
  const card = JSON.stringify(buildMarketCard(deps.config));
  const a2a = createA2AHandler({ store: deps.store, logger: deps.logger });
  app.get(AGENT_CARD_PATH, (_req, reply) => reply.type('application/json').send(card));
  app.post(A2A_JSONRPC_PATH, async (request, reply) => {
    // Authentication happens before any JSON-RPC processing (contracts/a2a-mapping.md §5).
    const auth = await deps.authenticator.authenticate(request.headers.authorization);
    if (!auth.ok) return sendAuthFailure(reply, auth.status);
    const body = typeof request.body === 'string' ? request.body : '';
    return reply
      .type('application/json')
      .send(a2a.handle(auth.callerAgentId, body, request.headers));
  });
  const owner = {
    store: deps.store,
    registry: deps.registry,
    marketAgentId: deps.config.agentId,
  };
  registerCatalogRoutes(app, owner);
  registerOrderRoutes(app, owner);
  await app.ready();
  return app;
}
