// SPDX-License-Identifier: Apache-2.0
// Testnet commands that create a key, sign, or can lead to a transaction need the owner's flag, one per action
// (Feature 009 T021). A flag only lets the command start: limits, allowlist, network and verification checks
// are elsewhere and do not see it.
import type { PaymentSettings } from './payments.js';

export const APPROVAL_FLAGS = {
  register: '--approve-registration',
  'create-wallet': '--approve-wallet',
  buy: '--approve-payment',
  resume: '--approve-resume',
  serve: '--approve-settlement',
} as const;

/**
 * The flag `argv` (command and arguments) still needs, if any. Only a testnet configuration needs one;
 * `takesPayment` says whether `serve` would accept payments.
 */
export function missingApproval(
  argv: readonly string[],
  settings: PaymentSettings | undefined,
  takesPayment: boolean,
): string | undefined {
  if (settings?.truthLabel !== 'LIVE') return undefined;
  const [command, subcommand] = argv;
  const action = command === 'payments' ? subcommand : command;
  const needed =
    action === 'register' ||
    action === 'create-wallet' ||
    // Buying and resuming can sign or submit only for an agent with a payment policy.
    ((action === 'buy' || action === 'resume') && settings.buyer !== undefined) ||
    (action === 'serve' && takesPayment);
  if (!needed) return undefined;
  const flag = APPROVAL_FLAGS[action as keyof typeof APPROVAL_FLAGS];
  return argv.includes(flag) ? undefined : flag;
}
