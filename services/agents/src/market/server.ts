// SPDX-License-Identifier: Apache-2.0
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
import { errorResponse, requestIdOf, rpcErrors } from '../shared/a2a/index.js';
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
  const app = createHttpServer(deps.logger, deps.onResponse, deps.config.httpLogRecordsPerMinute);
  const card = JSON.stringify(buildMarketCard(deps.config));
  const a2a = createA2AHandler({ store: deps.store, logger: deps.logger });
  app.get(AGENT_CARD_PATH, (_req, reply) => reply.type('application/json').send(card));
  app.post(A2A_JSONRPC_PATH, async (request, reply) => {
    // Authentication happens before any JSON-RPC processing (contracts/a2a-mapping.md §5).
    const rawBody = request.rawBody ?? Buffer.alloc(0);
    const auth = await deps.authenticator.authenticate({
      method: request.method,
      target: request.raw.url ?? '',
      rawHeaders: request.raw.rawHeaders,
      body: rawBody,
      remoteAddress: request.raw.socket.remoteAddress,
    });
    if (!auth.ok) {
      if (auth.kind === 'REFUSED')
        return sendAuthFailure(reply, auth.status, auth.retryAfterSeconds);
      // D-056: the extension error comes first and carries no authentication headers.
      return reply
        .type('application/json')
        .send(
          errorResponse(requestIdOf(rawBody.toString('utf8')), rpcErrors.signedRequestRequired()),
        );
    }
    let body = '';
    try {
      body = new TextDecoder('utf-8', { fatal: true }).decode(rawBody);
    } catch {
      // Not UTF-8: the empty string gives the JSON-RPC parse error.
    }
    let late = false;
    const guard = (): void => {
      try {
        auth.assertFresh();
      } catch (error) {
        late = true;
        throw error;
      }
    };
    let response;
    try {
      response = deps.store.withCommitGuard(guard, () =>
        a2a.handle(auth.callerAgentId, body, auth.headers),
      );
    } catch (error) {
      if (!late) throw error;
    }
    if (late) return sendAuthFailure(reply, 503);
    return reply.type('application/json').send(response);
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
