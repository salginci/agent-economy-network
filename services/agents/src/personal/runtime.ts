// SPDX-License-Identifier: Apache-2.0
// Personal Agent `serve` runtime (card plus the refusing endpoint), shared by main.ts and tests.
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { PersonalConfig } from '../shared/config.js';
import { createLogger } from '../shared/logger.js';
import { openStore, type AgentStore } from '../shared/store/sqlite.js';
import { buildPersonalServer } from './server.js';
import { PERSONAL_MIGRATIONS } from './store/schema.js';

export interface PersonalServeRuntime {
  readonly config: PersonalConfig;
  readonly store: AgentStore;
  readonly app: FastifyInstance;
  readonly logger: Logger;
  listen(): Promise<string>;
  close(): Promise<void>;
}

export function openPersonalStore(config: PersonalConfig, now?: () => Date): AgentStore {
  return openStore({
    path: config.storePath,
    role: 'PERSONAL_AGENT',
    agentId: config.agentId,
    migrations: PERSONAL_MIGRATIONS,
    ...(now !== undefined ? { now } : {}),
  });
}

export async function createPersonalServeRuntime(
  config: PersonalConfig,
  options: { logger?: Logger } = {},
): Promise<PersonalServeRuntime> {
  const logger = options.logger ?? createLogger({ level: config.logLevel, name: 'personal-agent' });
  // Opening the store verifies it belongs to this agent before serving (D-043).
  const store = openPersonalStore(config);
  try {
    const app = await buildPersonalServer({ config, logger });
    return {
      config,
      store,
      app,
      logger,
      listen: () => app.listen({ host: config.httpHost, port: config.httpPort }),
      async close() {
        await app.close();
        store.close();
      },
    };
  } catch (error) {
    store.close();
    throw error;
  }
}
