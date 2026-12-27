// SPDX-License-Identifier: Apache-2.0
// Shared Fastify setup for the agent processes (Feature 002 T028).
import { REQUEST_LOG_RECORDS_PER_MINUTE, requestLogBudget } from '@aen/protocol/logBudget';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import type { Logger } from 'pino';

declare module 'fastify' {
  interface FastifyRequest {
    /** The exact request bytes, for the content digest. */
    rawBody?: Buffer;
  }
}

/** Request bodies above this size are refused before parsing (input validation, plan.md §8). */
export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_CONNECTIONS = 1024;

/**
 * A Fastify instance that keeps JSON bodies as raw strings, so JSON-RPC parse errors map to -32700
 * instead of a framework 400. The logger is the redacting agent logger.
 */
/** Observation only (contract audits, metrics): called with every response the server sends. */
export interface HttpResponseObservation {
  readonly method: string;
  readonly url: string;
  readonly requestBody: unknown;
  readonly statusCode: number;
  readonly contentType: string | undefined;
  readonly payload: unknown;
}
export type HttpObserver = (observation: HttpResponseObservation) => void;

export { REQUEST_LOG_RECORDS_PER_MINUTE };

export function createHttpServer(
  logger: Logger,
  observer?: HttpObserver,
  logRecordsPerMinute: number = REQUEST_LOG_RECORDS_PER_MINUTE,
): FastifyInstance {
  const app = Fastify({
    loggerInstance: logger,
    bodyLimit: MAX_BODY_BYTES,
    // One line per request would let anonymous traffic fill the log storage (D-065).
    logController: new LogController({
      disableRequestLogging: requestLogBudget(logger, logRecordsPerMinute),
    }),
    trustProxy: false,
    requestTimeout: 15_000,
  });
  app.server.maxConnections = MAX_CONNECTIONS;
  app.removeContentTypeParser(['application/json']);
  app.addContentTypeParser(
    ['application/json', 'application/problem+json'],
    { parseAs: 'buffer' },
    (req, body, done) => {
      req.rawBody = body as Buffer;
      done(null, (body as Buffer).toString('utf8'));
    },
  );
  if (observer !== undefined) {
    app.addHook('onSend', async (request, reply, payload) => {
      const type = reply.getHeader('content-type');
      observer({
        method: request.method,
        url: request.url,
        requestBody: request.body,
        statusCode: reply.statusCode,
        contentType: typeof type === 'string' ? type : undefined,
        payload,
      });
      return payload;
    });
  }
  return app as unknown as FastifyInstance;
}

/** Listens on the configured host and port; a port already in use fails at bind (D-043). */
export async function listen(app: FastifyInstance, host: string, port: number): Promise<string> {
  return app.listen({ host, port });
}
