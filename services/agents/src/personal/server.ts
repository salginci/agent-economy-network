// SPDX-License-Identifier: Apache-2.0
// Personal Agent HTTP server (Feature 002 T028; FR-009a, C-005; contracts/a2a-mapping.md §6).
// Client-only: it serves its Agent Card and an A2A endpoint that refuses every method with
// UnsupportedOperationError (-32004) without examining the payload. The endpoint exists only
// because Feature 001 registration requires a declared interface.
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { errorResponse, rpcErrors } from '../shared/a2a/errors.js';
import { A2A_JSONRPC_PATH, AGENT_CARD_PATH, buildPersonalCard } from '../shared/cards.js';
import type { PersonalConfig } from '../shared/config.js';
import { createHttpServer } from '../shared/http.js';

export interface PersonalServerDeps {
  readonly config: PersonalConfig;
  readonly logger: Logger;
}

export async function buildPersonalServer(deps: PersonalServerDeps): Promise<FastifyInstance> {
  const app = createHttpServer(deps.logger, undefined, deps.config.httpLogRecordsPerMinute);
  // Any body type is accepted as an opaque buffer and never parsed.
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, _body, done) =>
    done(null, undefined),
  );
  const card = JSON.stringify(buildPersonalCard(deps.config));
  app.get(AGENT_CARD_PATH, (_req, reply) => reply.type('application/json').send(card));
  app.post(A2A_JSONRPC_PATH, (_req, reply) =>
    reply.type('application/json').send(errorResponse(null, rpcErrors.unsupported())),
  );
  await app.ready();
  return app;
}
