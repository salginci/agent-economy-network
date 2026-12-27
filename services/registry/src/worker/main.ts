// SPDX-License-Identifier: Apache-2.0
// Verification worker process entry point (T067). Applies the startup guard, then builds the egress
// and DNS adapters allowed by the profile: the localhost fetcher and Simulated DNS exist only in
// explicitly enabled local or test profiles.
import { pathToFileURL } from 'node:url';
import { loadConfig, type Env } from '../config/config.js';
import { assertStartupAllowed, simulationNotices } from '../config/startupGuard.js';
import { SimulatedDnsZone, createSimulatedTxtResolve } from '../dns/simulatedDns.js';
import { startSimulatedDnsSeedServer, type SeedServer } from '../dns/simulatedDnsSeedServer.js';
import { isProductionLike } from '../config/config.js';
import { createDnsTxtResolve } from '../dns/txtVerifier.js';
import { createLocalhostFetcher } from '../egress/localhostFetcher.js';
import { createProductionFetcher } from '../egress/productionFetcher.js';
import { createLogger } from '../observability/logger.js';
import { Metrics } from '../observability/metrics.js';
import { attachPoolErrorLogger, createPool } from '../persistence/db.js';
import type { Logger } from 'pino';
import type pg from 'pg';
import { VerificationWorker } from './worker.js';

/** The worker's database pool, with its idle-client error logger registered immediately (R1). */
export function createWorkerPool(connectionString: string, logger: Logger): pg.Pool {
  return attachPoolErrorLogger(createPool({ connectionString }), logger, 'worker');
}

export interface WorkerRuntime {
  readonly worker: VerificationWorker;
  /** Set only in enabled local or test profiles with Simulated DNS (T093, D-027). */
  readonly seedSocketPath: string | undefined;
  /** Stops polling, closes the seeding socket and ends the pool. */
  close(): Promise<void>;
}

/** Starts the worker from the environment, after the startup guard, and returns a closable handle. */
export async function startWorkerRuntime(
  env: Env = process.env,
  zone = new SimulatedDnsZone(),
  options: { readonly logger?: Logger } = {},
): Promise<WorkerRuntime> {
  const config = loadConfig(env);
  assertStartupAllowed(config);
  if (config.databaseUrl === undefined) throw new Error('DATABASE_URL is required');
  const logger = options.logger ?? createLogger({ level: config.logLevel });
  for (const notice of simulationNotices(config)) logger.warn(notice);
  const pool = createWorkerPool(config.databaseUrl, logger);
  const worker = new VerificationWorker({
    pool,
    logger,
    metrics: new Metrics(),
    resolveTxtLive: createDnsTxtResolve(),
    ...(config.simulatedDnsEnabled
      ? { resolveTxtSimulated: createSimulatedTxtResolve(config, zone) }
      : {}),
    productionFetcher: createProductionFetcher(),
    ...(config.localDevelopmentEnabled ? { localhostFetcher: createLocalhostFetcher(config) } : {}),
  });
  // Local seeding channel for the in-memory Simulated DNS zone (T093, D-027). Never in production-like
  // profiles: the startup guard has already refused Simulated DNS there.
  let seedServer: SeedServer | undefined;
  if (!isProductionLike(config.profile) && config.simulatedDnsEnabled) {
    const socketDir = env['AEN_DNS_SIMULATED_SOCKET_DIR']?.trim();
    seedServer = await startSimulatedDnsSeedServer(config, zone, socketDir ? { socketDir } : {});
    logger.info(
      { component: 'simulated_dns_seed', socketPath: seedServer.socketPath },
      'Simulated DNS seeding socket ready',
    );
  }
  worker.run();
  return {
    worker,
    seedSocketPath: seedServer?.socketPath,
    async close() {
      try {
        await worker.stop();
        await seedServer?.close();
      } finally {
        await pool.end();
      }
    },
  };
}

export async function main(
  env: Env = process.env,
  zone = new SimulatedDnsZone(),
): Promise<VerificationWorker> {
  const runtime = await startWorkerRuntime(env, zone);
  const shutdown = (): void => {
    void runtime.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return runtime.worker;
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'Worker failed to start'}\n`);
    process.exitCode = 1;
  });
}
