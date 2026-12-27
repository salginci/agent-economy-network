// SPDX-License-Identifier: Apache-2.0
// Money is integer: USD cents as agreed, and token atomic units (6 decimals). Ceilings the owner's policy
// may only lower (FR-024).
import { PaymentError } from './network.js';

export const MAX_PER_PAYMENT_CENTS = 500;
export const MAX_PER_24H_CENTS = 1000;
/** A buyer holding more than this signs nothing: 20 USDC. */
export const MAX_WALLET_ATOMIC = 20_000_000n;
const ATOMIC_PER_CENT = 10_000n;

export function atomicFromCents(cents: number): bigint {
  if (!Number.isInteger(cents) || cents <= 0 || cents > MAX_PER_PAYMENT_CENTS)
    throw new PaymentError('AMOUNT_OUT_OF_RANGE', 'a payment is 1 to 500 whole cents');
  return BigInt(cents) * ATOMIC_PER_CENT;
}

export const usdText = (cents: number): string => `${(cents / 100).toFixed(2)} USDC`;
