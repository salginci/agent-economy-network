// SPDX-License-Identifier: Apache-2.0
// The one transfer authorization an order can have (Feature 009 T003; EIP-3009). Everything signed comes
// from built-in constants and the caller's own order, never from the counterpart's message.
import { createHash } from 'node:crypto';
import type { TransferAuthorization } from '@aen/agent-sdk';
import { CHAIN_ID, PaymentError, USDC_ADDRESS, USDC_DOMAIN } from './network.js';

/** An authorization expires with its unpaid order, 15 minutes after placement (FR-010). */
export const PAYMENT_WINDOW_SECONDS = 900;
const MAX_REMAINING_SECONDS = 960;
const MIN_REMAINING_SECONDS = 60;

/** One nonce per payer wallet and order, so the chain allows one transfer for that pair (FR-008). */
export function orderNonce(input: {
  payer: string;
  buyerAgentId: string;
  sellerAgentId: string;
  orderId: string;
}): `0x${string}` {
  const text = [
    'aen.payment.v1',
    String(CHAIN_ID),
    USDC_ADDRESS.toLowerCase(),
    input.payer.toLowerCase(),
    input.buyerAgentId,
    input.sellerAgentId,
    input.orderId,
  ].join('\n');
  return `0x${createHash('sha256').update(text).digest('hex')}`;
}

export function validBeforeOf(placedAt: string): number {
  const ms = Date.parse(placedAt);
  if (Number.isNaN(ms)) throw new PaymentError('BAD_ORDER_TIME');
  return Math.floor(ms / 1000) + PAYMENT_WINDOW_SECONDS;
}

/** The buyer's check against its own clock: a seller cannot obtain a long-lived authorization. */
export function assertSigningWindow(validBefore: number, nowMs: number): void {
  const remaining = validBefore - nowMs / 1000;
  if (remaining > MAX_REMAINING_SECONDS || remaining < MIN_REMAINING_SECONDS)
    throw new PaymentError('WINDOW_CLOSED', 'the order is too old, or claims to be in the future');
}

const TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
} as const;

export function typedData(a: TransferAuthorization) {
  return {
    domain: USDC_DOMAIN,
    types: TYPES,
    primaryType: 'TransferWithAuthorization',
    message: {
      from: a.from as `0x${string}`,
      to: a.to as `0x${string}`,
      value: BigInt(a.value),
      validAfter: BigInt(a.validAfter),
      validBefore: BigInt(a.validBefore),
      nonce: a.nonce as `0x${string}`,
    },
  } as const;
}
