// SPDX-License-Identifier: Apache-2.0
// A second Market Agent runtime for the same Agent ID, on its own port and store, so that tests can
// point it at another Registry URL, restart it or break its store.
import path from 'node:path';
import { createMarketRuntime, type MarketRuntime } from '../../src/market/runtime.js';
import { loadConfig } from '../../src/shared/config.js';
import { RELAXED_ADMISSION, type Harness } from './harness.js';
import { freePort } from './processes.js';
import { captureLogger, type CapturedLogger } from './logCapture.js';

export interface ControlledMarket {
  rt: MarketRuntime;
  readonly url: string;
  readonly logs: CapturedLogger;
  restart(): Promise<void>;
}

export async function startControlledMarket(
  h: Harness,
  name: string,
  registryUrl: string = h.registryUrl,
  options: {
    /** Extra configuration entries. */
    env?: Record<string, string>;
    /** Keep the approved receiver budgets (abuse tests). */
    defaultAdmission?: boolean;
    onEgress?: (method: string, url: string) => void;
  } = {},
): Promise<ControlledMarket> {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const config = loadConfig('market', {
    argv: [
      '--config',
      h.writeConfig(`${name}.env`, {
        AEN_ENVIRONMENT_PROFILE: 'test',
        AEN_LOCAL_DEVELOPMENT_ENABLED: 'true',
        AEN_REGISTRY_URL: registryUrl,
        AEN_HTTP_PORT: String(port),
        AEN_AGENT_ID: h.market.agentId,
        AEN_AGENT_ORIGIN: url,
        AEN_AGENT_STORE_PATH: path.join(h.dir, `${name}.sqlite`),
        AEN_AGENT_NAME: 'Controlled market',
        AEN_AGENT_DESCRIPTION: 'Test-only',
        AEN_AGENT_VERSION: '0.1.0',
        ...options.env,
      }),
    ],
    shellEnv: {},
  });
  const logs = captureLogger();
  const start = async () => {
    const rt = await createMarketRuntime(config, {
      logger: logs.logger,
      ...(options.defaultAdmission === true ? {} : { admissionLimits: RELAXED_ADMISSION }),
      ...(options.onEgress !== undefined ? { onEgress: options.onEgress } : {}),
    });
    await rt.listen();
    return rt;
  };
  const market: ControlledMarket = {
    rt: await start(),
    url,
    logs,
    async restart() {
      await market.rt.close();
      market.rt = await start();
    },
  };
  return market;
}
