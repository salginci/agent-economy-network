// SPDX-License-Identifier: Apache-2.0
// One agent, one identity, both roles (Feature 008). `serve` receives requests and sells; `buy` purchases.
// They run side by side with the same settings, key and data directory.
// Usage: npm run register|serve|verify|buy|status|deactivate
//   npm run buy -- --product <id> [--cancel]
//   npm run payments -- status|resume|preflight|create-wallet      npm run fake-chain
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
import { createKeyFile, modeOf, rpcChain, unresolvedPurchase } from '@aen/payments';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { APPROVAL_FLAGS, missingApproval } from './approvals.js';
import { purchase } from './buy.js';
import { buildAssistantCard } from './card.js';
import { loadItems } from './items.js';
import { memoryMessageStore } from './messages.js';
import {
  buyerPayments,
  checkDemoPrices,
  paymentSettings,
  paymentStore,
  preflight,
  sellerPayments,
  serveBanner,
  walletKeyFile,
  type PaymentSettings,
} from './payments.js';
import { createShop } from './shop.js';

const settings = process.env['AEN_AGENT_SETTINGS'] ?? path.join(import.meta.dirname, '.env');
const say = (line: string) => process.stdout.write(`${line}\n`);
const fail = (error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
};

/** One setting, from the environment or the settings file. */
const setting = (name: string): string | undefined =>
  process.env[name] ?? parseEnv(readFileSync(settings, 'utf8'))[name];

const payments = (): PaymentSettings | undefined =>
  paymentSettings(setting, path.dirname(settings));

/** AEN_ASSISTANT_ITEMS, from the environment or the settings file, relative to that file. */
function itemsFile(): string {
  const named = setting('AEN_ASSISTANT_ITEMS');
  return named === undefined || named === ''
    ? path.join(import.meta.dirname, 'items.json')
    : path.resolve(path.dirname(settings), named);
}

const load = () => loadAgentHome(settings, { keyStore: fileKeyStore });
type Home = ReturnType<typeof load>;

async function serve(home: Home): Promise<void> {
  const { agentId, keyId } = await agentCredentials(home);
  const items = loadItems(itemsFile());
  const config = payments();
  // Payment is offered only by an agent that sells and has a receiving address.
  const paid =
    config?.seller !== undefined && items.forSale.length > 0
      ? { ...config, seller: config.seller }
      : undefined;
  if (paid !== undefined) checkDemoPrices(items.forSale);
  const card = buildAssistantCard(
    {
      agentName: home.name,
      agentDescription: home.description,
      agentVersion: '0.1.0',
      agentOrigin: home.origin,
    },
    items,
    { payment: paid !== undefined },
  );
  const sales =
    paid === undefined
      ? undefined
      : sellerPayments(paid, paymentStore(home.dataDir, paid), agentId);
  const shop = createShop({
    sellerAgentId: agentId,
    forSale: items.forSale,
    say,
    ...(sales === undefined ? {} : { payments: sales }),
  });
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
          handlers: shop,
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
  say(serveBanner(config, paid !== undefined));
  // Payments left unfinished by an earlier run, then due orders, every few seconds.
  const tick = async () => {
    await sales?.reconcileAll();
    await shop.releaseDue();
  };
  const timer = sales === undefined ? undefined : setInterval(() => void tick(), 5000);
  if (sales !== undefined) void tick();
  say('EXAMPLE ONLY: negotiations, orders and stock are kept in memory and lost on restart.');
  say(`Agent ${agentId} key ${keyId} serving at ${home.origin}. Ctrl+C stops it.`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => {
      clearInterval(timer);
      void server.close();
    });
}

async function buy(home: Home, args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      product: { type: 'string' },
      cancel: { type: 'boolean', default: false },
      // Checked in `run` before anything happens.
      'approve-payment': { type: 'boolean' },
    },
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

  const buyer = createBuyer(deps);
  const config = payments();
  const store = config?.buyer === undefined ? undefined : paymentStore(home.dataDir, config);
  const paying =
    config?.buyer !== undefined &&
    store !== undefined &&
    (await buyer.takesPayment(selected.seller.agentId))
      ? buyerPayments(
          { ...config, buyer: config.buyer },
          store,
          identity.agentId,
          home.dataDir,
          buyer.payment,
        )
      : undefined;
  await purchase({
    buyer,
    sellerAgentId: selected.seller.agentId,
    item,
    cancel: values.cancel,
    say,
    ...(paying === undefined ? {} : { payments: paying }),
    // Checked even if the seller no longer offers payment: what was signed for it may still transfer.
    ...(config === undefined || store === undefined
      ? {}
      : {
          unresolved: {
            mode: modeOf(config.truthLabel),
            find: (seller: string, product: string) =>
              unresolvedPurchase(store, rpcChain(config.rpcUrl), seller, product),
          },
        }),
  });
}

/**
 * `payments status|resume`: what this agent paid and was paid, and finishing what is unfinished.
 * `payments preflight|create-wallet`: preparing a testnet run.
 */
async function paymentsCommand(home: Home, args: string[]): Promise<void> {
  const [action] = args;
  const config = payments();
  if (config === undefined) throw new Error('payments are off: AEN_PAYMENT_MODE is not set');
  if (action === 'preflight') {
    if (!(await preflight(config, home.dataDir, say))) process.exitCode = 1;
    return;
  }
  if (action === 'create-wallet') {
    // Only here, on the owner's command: no other code path creates a key (FR-004).
    if (config.truthLabel !== 'LIVE') throw new Error('a simulated run needs no wallet');
    say('This CREATES A WALLET: a new private key, unencrypted, readable only by you.');
    mkdirSync(home.dataDir, { recursive: true });
    say(`Address: ${createKeyFile(walletKeyFile(home.dataDir))}`);
    say('Fund it yourself with Base Sepolia test USDC only, at most 20. Never send it real funds.');
    return;
  }
  if (action !== 'status' && action !== 'resume')
    throw new Error('use payments -- status | resume | preflight | create-wallet');
  const identity = await agentCredentials(home);
  const store = paymentStore(home.dataDir, config);
  if (config.buyer !== undefined) {
    const buyer = createBuyer({ ...home, ...identity });
    const mine = buyerPayments(
      { ...config, buyer: config.buyer },
      store,
      identity.agentId,
      home.dataDir,
      buyer.payment,
    );
    const results = action === 'resume' ? await mine.resume() : mine.status();
    for (const r of results) say(`${mine.mode} as buyer: order ${r.record?.orderId}: ${r.message}`);
  }
  if (config.seller !== undefined) {
    const sales = sellerPayments({ ...config, seller: config.seller }, store, identity.agentId);
    // Reads the chain only; it never submits anything.
    if (action === 'resume') await sales.reconcileAll();
    for (const r of sales.status()) say(`${sales.mode} as seller: ${sales.describe(r)}`);
  }
}

/** The local SIMULATED chain and facilitator, on the port of AEN_PAYMENT_RPC_URL. */
async function fakeChain(): Promise<void> {
  const config = payments();
  if (config?.truthLabel !== 'SIMULATED') throw new Error('set AEN_PAYMENT_MODE=simulated');
  const { startFakeChain } = await import('@aen/payments/fake/chainServer');
  const chain = await startFakeChain({ port: Number(new URL(config.rpcUrl).port) });
  say(
    `SIMULATED chain and facilitator at ${chain.url}. No real network or funds. Ctrl+C stops it.`,
  );
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void chain.close());
}

// A mistake in the settings or items is reported as one line, not as a stack trace.
try {
  const [command, ...args] = process.argv.slice(2);
  // Needs no agent identity or Registry.
  if (command === 'fake-chain') await fakeChain();
  else await run(command, args);
} catch (error) {
  fail(error);
}

async function run(command: string | undefined, args: string[]): Promise<void> {
  const home = load();
  // The one place approval is checked, before any command does anything.
  const argv = command === undefined ? [] : [command, ...args];
  const config = ['register', 'serve', 'buy', 'payments'].includes(command ?? '')
    ? payments()
    : undefined;
  const takesPayment =
    command === 'serve' &&
    config?.seller !== undefined &&
    loadItems(itemsFile()).forSale.length > 0;
  const flag = missingApproval(argv, config, takesPayment);
  if (flag !== undefined)
    throw new Error(
      `nothing was done: this testnet command needs the owner's approval. Add ${flag}. \`payments status\` reads without it`,
    );
  if (command === 'serve') await serve(home);
  else if (command === 'buy') await buy(home, args);
  else if (command === 'payments') await paymentsCommand(home, args);
  else if (
    !(await runLifecycleCommand(
      home,
      argv.filter((a) => a !== APPROVAL_FLAGS.register),
      say,
    ))
  )
    throw new Error('use register, serve, verify, buy, payments, status or deactivate');
}
