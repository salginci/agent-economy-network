// SPDX-License-Identifier: Apache-2.0
// An independent buyer agent built on the AEN SDK. The purchase strategy here is this example's own.
// Usage: npm run register|serve|verify|buy|status|deactivate
//   npm run buy -- [--seller <agentId>] [--tag <tag>] [--product <id>] [--quantity <n>] [--keep]
import {
  agentCredentials,
  fileKeyStore,
  buildBuyerCard,
  createBuyer,
  loadAgentHome,
  runLifecycleCommand,
  selectSeller,
  serveAgent,
} from '@aen/agent-sdk';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { negotiate, usdText } from './strategy.js';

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
async function buy(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      seller: { type: 'string' },
      tag: { type: 'string' },
      product: { type: 'string', default: 'oat-milk' },
      quantity: { type: 'string', default: '3' },
      keep: { type: 'boolean', default: false },
    },
  });
  const identity = await agentCredentials(home);
  const deps = { ...home, ...identity };
  const selected = await selectSeller(
    { ...deps, selfAgentId: identity.agentId },
    {
      ...(values.seller === undefined ? {} : { agentId: values.seller }),
      ...(values.tag === undefined ? {} : { tag: values.tag }),
    },
  );
  for (const r of selected.rejected) say(`not eligible: ${r.agentId} (${r.reason})`);
  if (!selected.ok) throw new Error(`no seller: ${selected.reason}`);
  say(`seller ${selected.seller.agentId} "${selected.seller.name}"`);
  for (const other of selected.others) say(`also qualified: ${other.agentId} "${other.name}"`);

  const buyer = createBuyer(deps);
  const session = await negotiate(
    buyer,
    await buyer.quote({
      sellerAgentId: selected.seller.agentId,
      productId: values.product,
      quantity: Number(values.quantity),
    }),
    say,
  );
  const agreed = session.outcome?.agreedTerms;
  say(`outcome ${session.outcome?.outcome} ${session.outcome?.reason ?? ''}`.trim());
  if (agreed === undefined) return;
  say(`agreed ${usdText(agreed.unitPrice.amountCents)} each`);

  const placed = await buyer.placeOrder(session);
  say(`order ${placed.result} ${placed.order?.orderId ?? placed.reason ?? ''}`);
  if (placed.order === undefined) return;
  say(`status ${(await buyer.orderStatus(session)).order?.status}`);
  if (values.keep) return;
  say(`cancel ${(await buyer.cancelOrder(session, placed.order.orderId)).result}`);
  say(`status ${(await buyer.orderStatus(session)).order?.status}`);
}

async function serve(): Promise<void> {
  const card = buildBuyerCard({
    agentName: home.name,
    agentDescription: home.description,
    agentVersion: '0.1.0',
    agentOrigin: home.origin,
  });
  const server = await serveAgent({ port: home.port, host: home.host, card });
  say(`Buyer card served at ${home.origin}. Ctrl+C stops it.`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.on(signal, () => void server.close());
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'serve') await serve();
  else if (command === 'buy') await buy(args);
  else if (!(await runLifecycleCommand(home, process.argv.slice(2), say)))
    throw new Error('use register, serve, verify, buy, status or deactivate');
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
