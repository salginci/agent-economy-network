// SPDX-License-Identifier: Apache-2.0
// Registry process entry point (T031). Loads configuration, applies the startup guard, then starts
// the HTTP server. Feature routes are registered by later tasks.
import { pathToFileURL } from 'node:url';
import { createRemoteJWKSet } from 'jose';
import { createMockPrincipalVerifier } from './auth/mockPrincipal.js';
import { createJwtPrincipalVerifier, type PrincipalVerifier } from './auth/principal.js';
import { loadConfig, type Env, type RegistryConfig } from './config/config.js';
import { assertStartupAllowed, simulationNotices } from './config/startupGuard.js';
import { IdempotencyService } from './api/idempotency.js';
import { RateLimiter } from './api/rateLimit.js';
import { createClientKey } from './api/clientAddress.js';
import { REQUEST_LOG_RECORDS_PER_MINUTE } from '@aen/protocol/logBudget';
import { registerFeatureRoutes } from './api/routes/index.js';
import { buildServer } from './api/server.js';
import { createReplaySecretCipher } from './crypto/replaySecret.js';
import { loadSpecialUseRegistry } from './domain/origin/specialUseRegistry.js';
import { createLogger } from './observability/logger.js';
import { Metrics } from './observability/metrics.js';
import { attachPoolErrorLogger, createPool } from './persistence/db.js';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type pg from 'pg';

export function createPrincipalVerifier(config: RegistryConfig): PrincipalVerifier {
  if (config.mockPrincipalEnabled) return createMockPrincipalVerifier(config);
  const { issuers, audience, jwksUrl } = config.auth;
  if (issuers.length === 0 || audience === undefined || jwksUrl === undefined) {
    throw new Error('OIDC issuer allowlist, audience and JWKS URL are required');
  }
  return createJwtPrincipalVerifier({
    issuers,
    audience,
    keyResolver: createRemoteJWKSet(new URL(jwksUrl)),
  });
}

/** The API's database pool, with its idle-client error logger registered immediately (R1). */
export function createApiPool(connectionString: string, logger: Logger): pg.Pool {
  return attachPoolErrorLogger(createPool({ connectionString }), logger, 'api');
}

/**
 * Builds the API server (not yet listening) from the environment, after the startup guard. Closing the
 * server also ends its database pool. `main` listens on the configured address; tests inject requests.
 */
export async function createApiServer(
  env: Env = process.env,
  options: { readonly logger?: Logger } = {},
): Promise<{ server: FastifyInstance; config: RegistryConfig }> {
  const config = loadConfig(env);
  assertStartupAllowed(config);
  if (config.databaseUrl === undefined) throw new Error('DATABASE_URL is required');
  if (config.replaySecret === undefined) throw new Error('Replay-secret keys are required');
  if (config.cursorSigningKey === undefined) throw new Error('AEN_CURSOR_SIGNING_KEY is required');
  const logger = options.logger ?? createLogger({ level: config.logLevel });
  for (const notice of simulationNotices(config)) logger.warn(notice);
  if (config.publicOrigin === undefined) {
    if (config.agentSigningKeys === 'required')
      throw new Error(
        'AEN_REGISTRY_PUBLIC_URL is required: new agents must register a signing key. ' +
          '(AEN_AGENT_SIGNING_KEYS=optional keeps keyless registration for old clients.)',
      );
    logger.warn(
      'AEN_REGISTRY_PUBLIC_URL is not set: agents cannot register signing keys until it is',
    );
  }
  // Fails fast if the vendored IANA snapshot was modified (FR-023).
  const specialUseRegistry = loadSpecialUseRegistry();
  const pool = createApiPool(config.databaseUrl, logger);
  const metrics = new Metrics();
  const routeDeps = {
    pool,
    rateLimiter: new RateLimiter({ metrics }),
    idempotency: new IdempotencyService({ cipher: createReplaySecretCipher(config.replaySecret) }),
    specialUseRegistry,
    localDevelopmentEnabled: config.localDevelopmentEnabled,
    simulatedDnsEnabled: config.simulatedDnsEnabled,
    cursorSigningKey: config.cursorSigningKey,
    metrics,
    signingKeys: config.agentSigningKeys,
    clientKey: createClientKey(config.trustedProxies),
    ...(config.publicOrigin !== undefined ? { registryOrigin: config.publicOrigin } : {}),
  };
  const server = await buildServer({
    logger,
    logRecordsPerMinute: REQUEST_LOG_RECORDS_PER_MINUTE,
    principalVerifier: createPrincipalVerifier(config),
    registerRoutes: (app) => registerFeatureRoutes(app, routeDeps),
  });
  server.addHook('onClose', async () => pool.end());
  return { server, config };
}

export async function main(env: Env = process.env): Promise<void> {
  const { server, config } = await createApiServer(env);
  await server.listen({ host: config.http.host, port: config.http.port });
  // A container runtime stops the process with SIGTERM: finish open requests, then close the pool.
  const shutdown = (): void => {
    void server.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    // Startup failures are reported without secrets: config errors never include key material.
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Registry failed to start'}\n`,
    );
    process.exitCode = 1;
  });
}
