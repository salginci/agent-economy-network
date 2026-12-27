// SPDX-License-Identifier: Apache-2.0
// `orders` command: the Market Agent owner's thin client for the owner order listing (Feature 003
// T057; FR-018, OD-2; contracts/cli.md `orders`, contracts/market-agent-owner-orders.openapi.yaml).
// Uses the same --config file and owner credential as `catalog` (AEN_MARKET_AGENT_URL,
// AEN_OWNER_CREDENTIAL); the Market Agent verifies the credential with the Registry. Read-only:
// there is no seller cancel command (OD-2). Orders are never paid.
// Exit codes: 0 listed; 1 refused or failed; 2 usage error.
import { loadConfig } from '../shared/config.js';
import { createEgress, jsonBody } from '../shared/egress.js';
import { formatCents } from '../shared/money.js';
import { CommandFailure, UsageError } from '../shared/process.js';
import { ownerAuthorization } from '../shared/registryClient.js';
import { parseArgs, runCli, type CliIo } from './io.js';

const USAGE = 'usage: orders --config <catalog file> list [--status PLACED|CANCELED]';

export async function runOrdersCommand(argv: readonly string[], io: CliIo): Promise<number> {
  return runCli('orders', io, async () => {
    const config = loadConfig('catalog', {
      argv,
      ...(io.shellEnv !== undefined ? { shellEnv: io.shellEnv } : {}),
    });
    const rest = argv.filter(
      (a, i) => a !== '--config' && argv[i - 1] !== '--config' && !a.startsWith('--config='),
    );
    const parsed = parseArgs(rest, ['status']);
    if (parsed.positional.length !== 1 || parsed.positional[0] !== 'list')
      throw new UsageError(USAGE);
    const status = parsed.flags.get('status');
    if (status !== undefined && status !== 'PLACED' && status !== 'CANCELED')
      throw new UsageError(USAGE);

    const egress = createEgress({
      profile: config.profile,
      localDevelopmentEnabled: config.localDevelopmentEnabled,
    });
    const response = await egress.request({
      method: 'GET',
      url: `${config.marketAgentUrl}/owner/v1/orders${status !== undefined ? `?status=${status}` : ''}`,
      headers: { authorization: ownerAuthorization(config.ownerCredential) },
    });
    const json = jsonBody(response) as Record<string, unknown> | undefined;
    if (response.statusCode !== 200 || json === undefined) {
      const code =
        typeof json?.['code'] === 'string' ? json['code'] : `HTTP_${response.statusCode}`;
      throw new CommandFailure(`refused: ${code}`);
    }
    const orders = (json['data'] as Record<string, unknown>[] | undefined) ?? [];
    for (const o of orders) {
      io.stdout(
        [
          `negotiation ${String(o['negotiationId'])}`,
          `order ${String(o['orderId'])}`,
          `buyer ${String(o['buyerAgentId'])}`,
          `${String(o['quantity'])} ${String(o['unit'])} of ${String(o['productId'])} at ${formatCents(o['unitPriceCents'] as number)} USD each, ${formatCents(o['totalCents'] as number)} USD total`,
          `status ${String(o['status'])}`,
          `agreed ${String(o['agreedAt'])}`,
          `placed ${String(o['placedAt'])}`,
          ...(o['canceledAt'] !== undefined ? [`canceled ${String(o['canceledAt'])}`] : []),
        ].join('\t'),
      );
    }
    if (orders.length === 0) io.stdout('(no orders)');
    io.stdout(String(json['notice']));
  });
}
