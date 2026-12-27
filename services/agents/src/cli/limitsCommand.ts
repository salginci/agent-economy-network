// SPDX-License-Identifier: Apache-2.0
// `limits` command: the buyer owner sets the Personal Agent's limits in its own store (Feature 002
// T043; FR-016; contracts/cli.md). The Personal Agent has no inbound interface for this.
import { openPersonalStore } from '../personal/runtime.js';
import { LimitError, PRODUCT_ID, listLimits, setLimit } from '../personal/limits.js';
import { loadConfig } from '../shared/config.js';
import { formatCents, parseUsdToCents } from '../shared/money.js';
import { CommandFailure, UsageError } from '../shared/process.js';
import { parseArgs, requireFlag, runCli, type CliIo } from './io.js';

const USAGE =
  'usage: limits --config <personal file> set <productId> --target <USD> --max <USD> | list';

function cents(name: string, value: string): number {
  const c = parseUsdToCents(value);
  if (c === null || c < 1)
    throw new UsageError(`--${name} must be a positive USD amount with at most two decimals`);
  return c;
}

export async function runLimitsCommand(argv: readonly string[], io: CliIo): Promise<number> {
  return runCli('limits', io, async () => {
    const config = loadConfig('personal', {
      argv,
      ...(io.shellEnv !== undefined ? { shellEnv: io.shellEnv } : {}),
    });
    const rest = argv.filter(
      (a, i) => a !== '--config' && argv[i - 1] !== '--config' && !a.startsWith('--config='),
    );
    const parsed = parseArgs(rest, ['target', 'max']);
    const [sub, productId, ...extra] = parsed.positional;
    if (extra.length > 0) throw new UsageError(USAGE);
    if (sub === 'set') {
      if (productId === undefined || !PRODUCT_ID.test(productId)) throw new UsageError(USAGE);
      const targetCents = cents('target', requireFlag(parsed, 'target'));
      const maxCents = cents('max', requireFlag(parsed, 'max'));
      const store = openPersonalStore(config);
      try {
        const l = setLimit(store, { productId, currency: 'USD', targetCents, maxCents });
        io.stdout(
          `${l.productId}\ttarget ${formatCents(l.targetCents)} USD\tmax ${formatCents(l.maxCents)} USD`,
        );
      } catch (error) {
        if (error instanceof LimitError) throw new CommandFailure(`refused: ${error.message}`);
        throw error;
      } finally {
        store.close();
      }
    } else if (sub === 'list' && productId === undefined) {
      const store = openPersonalStore(config);
      try {
        const limits = listLimits(store);
        for (const l of limits)
          io.stdout(
            `${l.productId}\ttarget ${formatCents(l.targetCents)} USD\tmax ${formatCents(l.maxCents)} USD`,
          );
        if (limits.length === 0) io.stdout('(no limits)');
      } finally {
        store.close();
      }
    } else {
      throw new UsageError(USAGE);
    }
  });
}
