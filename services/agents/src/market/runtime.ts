// Market Agent runtime: wires the store, egress, Registry client and HTTP server from one config.
// Used by the process entry point (main.ts) and by in-process tests, so both wire the same
// components (Feature 002 T028, T029).
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { MarketConfig } from '../shared/config.js';
import { createEgress } from '../shared/egress.js';
import { createLogger } from '../shared/logger.js';
import type { HttpObserver } from '../shared/http.js';
import { RegistryClient } from '../shared/registryClient.js';
import { openStore, type AgentStore } from '../shared/store/sqlite.js';
import { createAuthenticator, createTokenVerifier } from './auth.js';
import { buildMarketServer } from './server.js';
import { startExpirySweep } from './expiry.js';
import { MARKET_MIGRATIONS } from './store/schema.js';

export interface RuntimeOptions {
  readonly logger?: Logger;
  /** Observation only (logs, test spies) of every outbound request. */
  readonly onEgress?: (method: string, url: string) => void;
  readonly now?: () => Date;
  /** Observation only (contract audits) of every HTTP response. */
  readonly onHttpResponse?: HttpObserver;
}

export interface MarketRuntime {
  readonly config: MarketConfig;
  readonly store: AgentStore;
  readonly registry: RegistryClient;
  readonly app: FastifyInstance;
  readonly logger: Logger;
  listen(): Promise<string>;
  close(): Promise<void>;
}

export async function createMarketRuntime(
  config: MarketConfig,
  options: RuntimeOptions = {},
): Promise<MarketRuntime> {
  const logger = options.logger ?? createLogger({ level: config.logLevel, name: 'market-agent' });
  const store = openStore({
    path: config.storePath,
    role: 'MARKET_AGENT',
    agentId: config.agentId,
    migrations: MARKET_MIGRATIONS,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  try {
    const egress = createEgress({
      profile: config.profile,
      localDevelopmentEnabled: config.localDevelopmentEnabled,
      ...(options.onEgress !== undefined ? { onRequest: options.onEgress } : {}),
    });
    const registry = new RegistryClient({ baseUrl: config.registryUrl, egress });
    const verifier = createTokenVerifier({
      issuerUrl: config.issuerUrl,
      audience: config.agentId,
      egress,
    });
    const authenticator = createAuthenticator({ verifier, registry, store });
    const app = await buildMarketServer({
      config,
      store,
      registry,
      logger,
      authenticator,
      ...(options.onHttpResponse !== undefined ? { onResponse: options.onHttpResponse } : {}),
    });
    const sweep = startExpirySweep({
      store,
      intervalSeconds: config.expirySweepIntervalSeconds,
      logger,
    });
    return {
      config,
      store,
      registry,
      app,
      logger,
      listen: () => app.listen({ host: config.httpHost, port: config.httpPort }),
      async close() {
        sweep.stop();
        await app.close();
        store.close();
      },
    };
  } catch (error) {
    store.close();
    throw error;
  }
}
