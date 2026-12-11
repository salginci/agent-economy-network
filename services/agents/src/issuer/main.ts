// Local token issuer process entry point (`start:issuer --config <file>`; Feature 002 T033, D-043).
import { loadConfig } from '../shared/config.js';
import { onShutdown, runCommand } from '../shared/process.js';
import { createIssuerRuntime } from './runtime.js';

await runCommand('start:issuer', async () => {
  const config = loadConfig('issuer', { argv: process.argv.slice(2) });
  const runtime = await createIssuerRuntime(config);
  const address = await runtime.listen();
  runtime.logger.info(
    { address, issuer: config.issuerUrl, kid: runtime.kid, profile: config.profile },
    'token issuer listening',
  );
  onShutdown(() => runtime.close());
});
