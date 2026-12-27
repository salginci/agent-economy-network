// SPDX-License-Identifier: Apache-2.0
// One agent, one identity, both roles (Feature 008). `serve` receives requests and sells; `buy` purchases.
// They run side by side with the same settings, key and data directory.
// Usage: npm run register|serve|verify|buy|status|deactivate
//   npm run buy -- --product <id> [--cancel]
import {
  agentCredentials,
  COMMERCE_NEGOTIATION_SKILL_ID,
  createBuyer,
  createSeller,
  fileKeyStore,
  loadAgentHome,
  openNonceStore,
  runLifecycleCommand,
  selectSeller,
  serveAgent,
} from '@aen/agent-sdk';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { purchase } from './buy.js';
import { buildAssistantCard } from './card.js';
import { loadItems } from './items.js';
import { memoryMessageStore } from './messages.js';
import { createShop } from './shop.js';

const settings = process.env['AEN_AGENT_SETTINGS'] ?? path.join(import.meta.dirname, '.env');
const say = (line: string) => process.stdout.write(`${line}\n`);
const fail = (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
};

/** AEN_ASSISTANT_ITEMS, from the environment or the settings file, relative to that file. */
function itemsFile(): string {
  const named =
    process.env['AEN_ASSISTANT_ITEMS'] ??
    parseEnv(readFileSync(settings, 'utf8'))['AEN_ASSISTANT_ITEMS'];
  return named === undefined || named === ''
    ? path.join(import.meta.dirname, 'items.json')
    : path.resolve(path.dirname(settings), named);
}

const load = () => loadAgentHome(settings, { keyStore: fileKeyStore });
type Home = ReturnType<typeof load>;

async function serve(home: Home): Promise<void> {
  const { agentId, keyId } = await agentCredentials(home);
  const items = loadItems(itemsFile());
  const card = buildAssistantCard(
    {
      agentName: home.name,
      agentDescription: home.description,
      agentVersion: '0.1.0',
      agentOrigin: home.origin,
    },
    items,
  );
  // Only `serve` receives, so only it opens the replay store: one receiver for this Agent ID (D-064).
  const seller =
    items.forSale.length === 0
      ? undefined
      : createSeller({
          agentId,
          agentOrigin: home.origin,
          registry: home.registry,
          receiverLimits: home.receiverLimits,
          trustedProxies: home.trustedProxies,
          nonces: openNonceStore(home.noncePath),
          handlers: createShop({ sellerAgentId: agentId, forSale: items.forSale, say }),
          messages: memoryMessageStore(),
          events: { rejected: (reason) => say(`refused a request: ${reason}`) },
          onError: (error) => process.stderr.write(`handler error: ${String(error)}\n`),
        });
  const server = await serveAgent({
    port: home.port,
    host: home.host,
    card,
    ...(seller === undefined ? {} : { seller }),
  });
  say(
    'SIMULATED goods, payment and delivery. "LIVE" in protocol messages describes the exchange only.',
  );
  say('EXAMPLE ONLY: negotiations, orders and stock are kept in memory and lost on restart.');
  say(`Agent ${agentId} key ${keyId} serving at ${home.origin}. Ctrl+C stops it.`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => void server.close());
}

async function buy(home: Home, args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: { product: { type: 'string' }, cancel: { type: 'boolean', default: false } },
  });
  if (values.product === undefined) throw new Error('use buy -- --product <id> [--cancel]');
  const identity = await agentCredentials(home);
  const item = loadItems(itemsFile()).wanted.find((w) => w.productId === values.product);
  if (item === undefined)
    throw new Error(
      `No limit is configured for "${values.product}" in the items file; nothing was bought`,
    );
  const deps = { ...home, ...identity };
  say(`Agent ${identity.agentId} key ${identity.keyId}`);

  const selected = await selectSeller(
    { ...deps, selfAgentId: identity.agentId },
    { skillId: COMMERCE_NEGOTIATION_SKILL_ID, tag: item.tag },
  );
  for (const r of selected.rejected) say(`as buyer: not eligible: ${r.agentId} (${r.reason})`);
  if (!selected.ok) throw new Error(`no seller for tag ${item.tag}: ${selected.reason}`);
  say(`as buyer: seller ${selected.seller.agentId} selected`);

  await purchase({
    buyer: createBuyer(deps),
    sellerAgentId: selected.seller.agentId,
    item,
    cancel: values.cancel,
    say,
  });
}

// A mistake in the settings or items is reported as one line, not as a stack trace.
try {
  const home = load();
  const [command, ...args] = process.argv.slice(2);
  if (command === 'serve') await serve(home);
  else if (command === 'buy') await buy(home, args);
  else if (!(await runLifecycleCommand(home, process.argv.slice(2), say)))
    throw new Error('use register, serve, verify, buy, status or deactivate');
} catch (error) {
  fail(error);
}
