// SPDX-License-Identifier: Apache-2.0
// Market Agent process entry point (`start:market --config <file>`; Feature 002 T028, D-043).
import { loadConfig } from '../shared/config.js';
import { onShutdown, runCommand } from '../shared/process.js';
import { createMarketRuntime } from './runtime.js';

await runCommand('start:market', async () => {
  const config = loadConfig('market', { argv: process.argv.slice(2) });
  const runtime = await createMarketRuntime(config);
  const address = await runtime.listen();
  runtime.logger.info(
    { address, agentId: config.agentId, profile: config.profile },
    'market agent listening',
  );
  onShutdown(() => runtime.close());
});
