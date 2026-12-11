// Issuer runtime, shared by the process entry point and in-process tests (Feature 002 T033).
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { IssuerConfig } from '../shared/config.js';
import { createEgress } from '../shared/egress.js';
import { createLogger } from '../shared/logger.js';
import type { HttpObserver } from '../shared/http.js';
import { RegistryClient } from '../shared/registryClient.js';
import { generateSigningKey, type SigningKey } from './keys.js';
import { buildIssuerServer } from './server.js';

export interface IssuerRuntime {
  readonly config: IssuerConfig;
  readonly app: FastifyInstance;
  readonly logger: Logger;
  readonly kid: string;
  listen(): Promise<string>;
  close(): Promise<void>;
}

export async function createIssuerRuntime(
  config: IssuerConfig,
  options: {
    logger?: Logger;
    onEgress?: (method: string, url: string) => void;
    onHttpResponse?: HttpObserver;
  } = {},
): Promise<IssuerRuntime> {
  const logger = options.logger ?? createLogger({ level: config.logLevel, name: 'token-issuer' });
  const key: SigningKey = await generateSigningKey(); // new key pair at every start-up (D-036)
  const egress = createEgress({
    profile: config.profile,
    localDevelopmentEnabled: config.localDevelopmentEnabled,
    ...(options.onEgress !== undefined ? { onRequest: options.onEgress } : {}),
  });
  const registry = new RegistryClient({ baseUrl: config.registryUrl, egress });
  const app = await buildIssuerServer({
    config,
    registry,
    key,
    logger,
    ...(options.onHttpResponse !== undefined ? { onResponse: options.onHttpResponse } : {}),
  });
  return {
    config,
    app,
    logger,
    kid: key.kid,
    listen: () => app.listen({ host: config.httpHost, port: config.httpPort }),
    close: () => app.close(),
  };
}
