// SPDX-License-Identifier: Apache-2.0
// `catalog` command: the Market Agent owner's thin client for the owner catalog interface
// (Feature 002 T041; C-011, I-3; contracts/cli.md, contracts/market-agent-owner.openapi.yaml).
// Reads AEN_MARKET_AGENT_URL and AEN_OWNER_CREDENTIAL from its own --config file; the Market Agent
// verifies the credential with the Registry. Every entry is typed by the owner: nothing is shipped.
import { loadConfig } from '../shared/config.js';
import { createEgress, jsonBody } from '../shared/egress.js';
import { formatCents, parseUsdToCents } from '../shared/money.js';
import { CommandFailure, UsageError } from '../shared/process.js';
import { ownerAuthorization } from '../shared/registryClient.js';
import { parseArgs, requireFlag, runCli, type CliIo } from './io.js';

const USAGE =
  'usage: catalog --config <file> list [--include-removed] | put <productId> --name <text> --unit <text> --list-price <USD> --floor-price <USD> [--stock <integer> [--expected-stock <integer>]] | remove <productId>';

/** Feature 003 OD-9: refusals that mean the command was used wrongly (exit 2). */
const OD9_USAGE: Readonly<Record<string, string>> = {
  STOCK_REQUIRED: 'a new product needs --stock',
  EXPECTED_STOCK_REQUIRED:
    'changing the stock of an existing product needs --expected-stock <the stock you last saw>',
  EXPECTED_STOCK_NOT_ALLOWED: 'a new product takes no --expected-stock',
};

function nonNegative(name: string, value: string): number {
  if (!/^\d{1,15}$/.test(value)) throw new UsageError(`--${name} must be a non-negative integer`);
  return Number(value);
}

function cents(name: string, value: string): number {
  const c = parseUsdToCents(value);
  if (c === null || c < 1)
    throw new UsageError(
      `--${name} must be a USD amount with at most two decimals, for example 4.99`,
    );
  return c;
}

export async function runCatalogCommand(argv: readonly string[], io: CliIo): Promise<number> {
  return runCli('catalog', io, async () => {
    const config = loadConfig('catalog', {
      argv,
      ...(io.shellEnv !== undefined ? { shellEnv: io.shellEnv } : {}),
    });
    const rest = argv.filter(
      (a, i) => a !== '--config' && argv[i - 1] !== '--config' && !a.startsWith('--config='),
    );
    const parsed = parseArgs(
      rest,
      ['name', 'unit', 'list-price', 'floor-price', 'stock', 'expected-stock'],
      ['include-removed'],
    );
    const [sub, productId, ...extra] = parsed.positional;
    if (sub === undefined || extra.length > 0) throw new UsageError(USAGE);
    const egress = createEgress({
      profile: config.profile,
      localDevelopmentEnabled: config.localDevelopmentEnabled,
    });
    const base = `${config.marketAgentUrl}/owner/v1/catalog/products`;
    const headers = { authorization: ownerAuthorization(config.ownerCredential) };

    let response;
    if (sub === 'list') {
      if (productId !== undefined) throw new UsageError(USAGE);
      response = await egress.request({
        method: 'GET',
        url: `${base}${parsed.flags.has('include-removed') ? '?includeRemoved=true' : ''}`,
        headers,
      });
    } else if (sub === 'put') {
      if (productId === undefined) throw new UsageError(USAGE);
      // Feature 003 OD-9: --stock is optional for an existing product (omitted keeps its stock);
      // --expected-stock goes with --stock and is checked by the Market Agent atomically.
      const stockText = parsed.flags.get('stock');
      const expectedText = parsed.flags.get('expected-stock');
      if (expectedText !== undefined && stockText === undefined)
        throw new UsageError('--expected-stock is only used together with --stock');
      const body = {
        name: requireFlag(parsed, 'name'),
        unit: requireFlag(parsed, 'unit'),
        currency: 'USD',
        listPriceCents: cents('list-price', requireFlag(parsed, 'list-price')),
        floorPriceCents: cents('floor-price', requireFlag(parsed, 'floor-price')),
        ...(typeof stockText === 'string'
          ? { stockQuantity: nonNegative('stock', stockText) }
          : {}),
        ...(typeof expectedText === 'string'
          ? { expectedStockQuantity: nonNegative('expected-stock', expectedText) }
          : {}),
      };
      response = await egress.request({
        method: 'PUT',
        url: `${base}/${encodeURIComponent(productId)}`,
        headers,
        body: JSON.stringify(body),
      });
    } else if (sub === 'remove') {
      if (productId === undefined) throw new UsageError(USAGE);
      response = await egress.request({
        method: 'DELETE',
        url: `${base}/${encodeURIComponent(productId)}`,
        headers,
      });
    } else {
      throw new UsageError(USAGE);
    }

    const json = jsonBody(response) as Record<string, unknown> | undefined;
    if (response.statusCode !== 200 || json === undefined) {
      const code =
        typeof json?.['code'] === 'string' ? json['code'] : `HTTP_${response.statusCode}`;
      const usage = OD9_USAGE[code];
      if (usage !== undefined) throw new UsageError(`${usage} (${code})`);
      if (code === 'STOCK_CHANGED') {
        throw new CommandFailure(
          `refused: STOCK_CHANGED (current stock ${String(json?.['currentStockQuantity'])}); nothing was applied. List the product and retry with --expected-stock set to the current stock`,
        );
      }
      throw new CommandFailure(`refused: ${code}`);
    }
    const products = (sub === 'list' ? (json['data'] as Record<string, unknown>[]) : [json]) ?? [];
    for (const p of products) {
      io.stdout(
        [
          p['productId'],
          p['name'],
          p['unit'],
          `list ${formatCents(p['listPriceCents'] as number)} USD`,
          `floor ${formatCents(p['floorPriceCents'] as number)} USD`,
          `stock ${String(p['stockQuantity'])}`,
          p['removedAt'] === null ? 'active' : `removed ${String(p['removedAt'])}`,
        ].join('\t'),
      );
    }
    if (products.length === 0) io.stdout('(no products)');
  });
}
