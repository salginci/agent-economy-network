// SPDX-License-Identifier: Apache-2.0
// Personal Agent process entry point (`start:personal --config <file>`; Feature 002 T028, D-043).
import { loadConfig } from '../shared/config.js';
import { onShutdown, runCommand } from '../shared/process.js';
import { createPersonalServeRuntime } from './runtime.js';

await runCommand('start:personal', async () => {
  const config = loadConfig('personal', { argv: process.argv.slice(2) });
  const runtime = await createPersonalServeRuntime(config);
  const address = await runtime.listen();
  runtime.logger.info(
    { address, agentId: config.agentId, profile: config.profile },
    'personal agent listening (client-only)',
  );
  onShutdown(() => runtime.close());
});
