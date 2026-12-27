// SPDX-License-Identifier: Apache-2.0
// An independent seller agent built on the AEN SDK. Usage: npm run register|serve|verify|status|deactivate
import {
  agentCredentials,
  fileKeyStore,
  buildSellerCard,
  createSeller,
  loadAgentHome,
  openNonceStore,
  runLifecycleCommand,
  serveAgent,
  type MessageStore,
} from '@aen/agent-sdk';
import path from 'node:path';
import { handlers, setSellerId } from './shop.js';
import { memoryMessageStore } from './messages.js';

// AEN_AGENT_SETTINGS names another settings file, so that one copy of the code can run several agents.
// A mistake in the settings is reported as one line, not as a stack trace.
function loadHome() {
  try {
    return loadAgentHome(
      process.env['AEN_AGENT_SETTINGS'] ?? path.join(import.meta.dirname, '.env'),
      // The key is an unencrypted owner-only file. Replace this to keep it elsewhere.
      { keyStore: fileKeyStore },
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
const home = loadHome();
const say = (line: string) => process.stdout.write(`${line}\n`);

async function serve(): Promise<void> {
  const { agentId } = await agentCredentials(home);
  setSellerId(agentId);
  const messages: MessageStore = memoryMessageStore();
  const seller = createSeller({
    agentId,
    agentOrigin: home.origin,
    registry: home.registry,
    receiverLimits: home.receiverLimits,
    trustedProxies: home.trustedProxies,
    nonces: openNonceStore(home.noncePath),
    handlers,
    messages,
    events: { rejected: (reason) => say(`refused a request: ${reason}`) },
    onError: (error) => process.stderr.write(`handler error: ${String(error)}\n`),
  });
  const card = buildSellerCard(
    {
      agentName: home.name,
      agentDescription: home.description,
      agentVersion: '0.1.0',
      agentOrigin: home.origin,
    },
    {
      name: 'Oat product price negotiation',
      description: 'Quotes and negotiates USD prices for oat products.',
      tags: ['negotiation', 'oats'],
    },
  );
  const server = await serveAgent({ port: home.port, host: home.host, card, seller });
  say('EXAMPLE ONLY: negotiations, orders and stock are kept in memory and lost on restart.');
  say(`Seller ${agentId} serving at ${home.origin}. Ctrl+C stops it.`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => void server.close());
}

try {
  if (process.argv[2] === 'serve') await serve();
  else if (!(await runLifecycleCommand(home, process.argv.slice(2), say)))
    throw new Error('use register, serve, verify, status or deactivate');
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
