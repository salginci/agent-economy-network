// SPDX-License-Identifier: Apache-2.0
// `negotiate` command: runs one negotiation as the Personal Agent (Feature 002 T055; FR-016, FR-019,
// FR-023; contracts/cli.md). Exit 0 for any final outcome except FAILED (including NO_AGREEMENT);
// exit 1 for FAILED, no counterpart or missing buyer limits; exit 2 for usage errors.
// `negotiate cancel <negotiationId>` (T067) is the buyer owner's explicit cancellation: exit 0 when the
// negotiation is CANCELED (including a repeat), exit 1 when it could not be canceled; the existing
// state is then unchanged. An interrupted `negotiate` never cancels anything.
import { createPersonalNegotiator } from '../personal/negotiation/negotiator.js';
import { openPersonalStore } from '../personal/runtime.js';
import { loadConfig, type PersonalConfig } from '../shared/config.js';
import { formatCents } from '../shared/money.js';
import { CommandFailure, UsageError } from '../shared/process.js';
import { parseArgs, requireFlag, runCli, type CliIo } from './io.js';

const USAGE =
  'usage: negotiate --config <personal file> --product <productId> --quantity <integer> [--seller <agentId>] | negotiate --config <personal file> cancel <negotiationId>';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function runNegotiateCommand(argv: readonly string[], io: CliIo): Promise<number> {
  return runCli('negotiate', io, async () => {
    const config = loadConfig('personal', {
      argv,
      ...(io.shellEnv !== undefined ? { shellEnv: io.shellEnv } : {}),
    });
    const rest = argv.filter(
      (a, i) => a !== '--config' && argv[i - 1] !== '--config' && !a.startsWith('--config='),
    );
    const parsed = parseArgs(rest, ['product', 'quantity', 'seller']);
    if (parsed.positional[0] === 'cancel') {
      const negotiationId = parsed.positional[1];
      if (
        parsed.positional.length !== 2 ||
        parsed.flags.size > 0 ||
        negotiationId === undefined ||
        !UUID.test(negotiationId)
      ) {
        throw new UsageError(USAGE);
      }
      await cancelNegotiation(config, negotiationId, io);
      return;
    }
    if (parsed.positional.length > 0) throw new UsageError(USAGE);
    const productId = requireFlag(parsed, 'product');
    const quantityText = requireFlag(parsed, 'quantity');
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(productId))
      throw new UsageError('--product must be a product ID');
    if (
      !/^\d{1,5}$/.test(quantityText) ||
      Number(quantityText) < 1 ||
      Number(quantityText) > 10_000
    ) {
      throw new UsageError('--quantity must be an integer from 1 to 10000');
    }
    const sellerAgentId = parsed.flags.get('seller');
    if (
      sellerAgentId !== undefined &&
      (typeof sellerAgentId !== 'string' || !UUID.test(sellerAgentId))
    )
      throw new UsageError('--seller must be an AEN Agent ID');
    const store = openPersonalStore(config);
    try {
      const result = await createPersonalNegotiator({ config, store }).negotiate({
        productId,
        quantity: Number(quantityText),
        ...(sellerAgentId !== undefined ? { sellerAgentId } : {}),
      });
      if (!result.ok) {
        throw new CommandFailure(
          result.kind === 'NO_LIMITS'
            ? `no buyer limits for ${productId}; set them with: limits --config <file> set ${productId} --target <USD> --max <USD>`
            : `no counterpart: ${result.reason} (negotiation ${result.negotiationId})`,
        );
      }
      const parts = [`negotiation ${result.negotiationId}`, `outcome ${result.outcome}`];
      if (result.reason !== null) parts.push(`reason ${result.reason}`);
      parts.push(`observed by ${result.observedBy}`);
      if (result.agreedTerms !== undefined) {
        parts.push(
          `agreed ${formatCents(result.agreedTerms.unitPrice.amountCents)} USD each, ${formatCents(result.agreedTerms.totalPrice.amountCents)} USD total for ${result.agreedTerms.quantity} ${result.agreedTerms.unit} of ${result.agreedTerms.productId}`,
        );
        parts.push(
          'negotiated terms only: no inventory reserved; order, payment and delivery are outside Feature 002',
        );
      }
      io.stdout(parts.join('\t'));
      if (result.otherSellerAgentIds.length > 0)
        io.stdout(
          `seller ${result.sellerAgentId}\talso qualified: ${result.otherSellerAgentIds.join(', ')} (choose one with --seller)`,
        );
      if (result.outcome === 'FAILED')
        throw new CommandFailure(`negotiation failed: ${result.reason ?? 'FAILED'}`);
    } finally {
      store.close();
    }
  });
}

async function cancelNegotiation(
  config: PersonalConfig,
  negotiationId: string,
  io: CliIo,
): Promise<void> {
  const store = openPersonalStore(config);
  try {
    const r = await createPersonalNegotiator({ config, store }).cancel(negotiationId);
    if (!r.ok) {
      throw new CommandFailure(
        `cancellation not completed: ${r.reason}${r.state !== null ? ` (negotiation ${negotiationId} unchanged, state ${r.state})` : ''}`,
      );
    }
    io.stdout(
      [
        `negotiation ${negotiationId}`,
        'outcome CANCELED',
        `reason ${r.result.reason ?? 'BUYER_CANCELED'}`,
        `observed by ${r.result.observedBy}`,
        ...(r.alreadyCanceled ? ['already canceled'] : []),
      ].join('\t'),
    );
  } finally {
    store.close();
  }
}
