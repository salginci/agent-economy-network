// SPDX-License-Identifier: Apache-2.0
// Fastify v5 server bootstrap (T031; FR-002, FR-013, D-016, D-017).
// - Owner routes (route config `auth: 'owner'`) authenticate in `onRequest`, before body parsing,
//   validation or any lookup. Every failure returns one identical 401 UNAUTHENTICATED body (G3c).
// - Request bodies are validated with `additionalProperties: false`; unknown fields → 400
//   UNKNOWN_FIELD, other validation failures → 400 VALIDATION_FAILED.
// - ProblemError keeps its contract code. Every other error → generic 500 INTERNAL_ERROR with no
//   stack, SQL, constraint names, internal messages or upstream details (G3a). Diagnostics go only
//   to the redacted server log.
import { requestLogBudget } from '@aen/protocol/logBudget';
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import type { Logger } from 'pino';
import type { Principal, PrincipalVerifier } from '../auth/principal.js';
import {
  INTERNAL_ERROR_BODY,
  NOT_FOUND_BODY,
  PROBLEM_CONTENT_TYPE,
  ProblemError,
  UNAUTHENTICATED_BODY,
  buildProblem,
  type ProblemBody,
  type ProblemFieldError,
} from './problems.js';

declare module 'fastify' {
  interface FastifyRequest {
    principal: Principal | null;
  }
  interface FastifyContextConfig {
    /** `owner` requires a valid bearer token; `public` (default) does not. */
    auth?: 'owner' | 'public';
  }
}

export interface ServerDependencies {
  readonly logger: Logger;
  readonly principalVerifier: PrincipalVerifier;
  /** Registers feature routes. Phase 2 registers none. */
  readonly registerRoutes?: (app: FastifyInstance) => void | Promise<void>;
  readonly bodyLimitBytes?: number;
  /** Request log records per minute; unset logs every request (tests). */
  readonly logRecordsPerMinute?: number;
}

export const MAX_CONNECTIONS = 1024;

function sendProblem(
  reply: FastifyReply,
  body: ProblemBody,
  retryAfterSeconds?: number,
): FastifyReply {
  if (retryAfterSeconds !== undefined) reply.header('Retry-After', String(retryAfterSeconds));
  return reply.code(body.status).type(PROBLEM_CONTENT_TYPE).send(body);
}

function validationProblem(error: FastifyError): ProblemBody {
  const issues = error.validation ?? [];
  const unknown = issues.filter((v) => v.keyword === 'additionalProperties');
  if (unknown.length > 0) {
    const errors: ProblemFieldError[] = unknown.map((v) => ({
      field: `${v.instancePath}/${String((v.params as { additionalProperty?: unknown }).additionalProperty ?? '')}`,
      message: 'unknown field',
    }));
    return buildProblem('UNKNOWN_FIELD', { errors });
  }
  const errors: ProblemFieldError[] = issues.map((v) => ({
    field: v.instancePath === '' ? '/' : v.instancePath,
    message: v.message ?? 'is invalid',
  }));
  return buildProblem('VALIDATION_FAILED', { errors });
}

function isClientRequestError(error: FastifyError): boolean {
  const status = error.statusCode ?? 500;
  return (
    status >= 400 &&
    status < 500 &&
    (error.code?.startsWith('FST_ERR_CTP_') === true || error instanceof SyntaxError)
  );
}

export async function buildServer(deps: ServerDependencies): Promise<FastifyInstance> {
  const app: FastifyInstance = Fastify({
    // A pino logger satisfies Fastify's logger interface; the cast only bridges the generic types.
    loggerInstance: deps.logger as unknown as FastifyBaseLogger,
    ...(deps.logRecordsPerMinute === undefined
      ? {}
      : {
          logController: new LogController({
            disableRequestLogging: requestLogBudget(deps.logger, deps.logRecordsPerMinute),
          }),
        }),
    requestTimeout: 15_000,
    bodyLimit: deps.bodyLimitBytes ?? 64 * 1024,
    return503OnClosing: true,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: false, allErrors: false } },
  });

  app.server.maxConnections = MAX_CONNECTIONS;

  app.decorateRequest('principal', null);

  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
    if (request.routeOptions.config.auth !== 'owner') return;
    const principal = await deps.principalVerifier.verify(request.headers.authorization);
    if (principal === null) {
      await sendProblem(reply, UNAUTHENTICATED_BODY);
      return;
    }
    request.principal = principal;
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ProblemError) {
      return sendProblem(reply, error.toBody(), error.options.retryAfterSeconds);
    }
    if (error.validation) return sendProblem(reply, validationProblem(error));
    if (isClientRequestError(error)) return sendProblem(reply, buildProblem('VALIDATION_FAILED'));
    request.log.error({ err: error }, 'unhandled error');
    return sendProblem(reply, INTERNAL_ERROR_BODY);
  });

  app.setNotFoundHandler((_request, reply) => sendProblem(reply, NOT_FOUND_BODY));

  if (deps.registerRoutes) await deps.registerRoutes(app);
  return app;
}
