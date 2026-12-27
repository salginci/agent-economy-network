// SPDX-License-Identifier: Apache-2.0
// The only source of "settled" and of "can no longer settle" (Feature 009 T010; D-076, FR-012, FR-013,
// FR-025). Both are judged from a block with 25 L2 blocks on top of it: not L1 finality.
import {
  CANCELED_TOPIC,
  TRANSFER_TOPIC,
  USED_TOPIC,
  addressTopic,
  type ChainReader,
  type Log,
} from './chain.js';
import { CONFIRMATION_DEPTH, USDC_ADDRESS, sameAddress } from './network.js';

const CHUNK = 1900n;

export interface Expected {
  readonly payer: string;
  readonly payTo: string;
  readonly amountAtomic: bigint;
  readonly nonce: string;
  /** Unix seconds. */
  readonly validBefore: number;
  readonly fromBlock: string;
}

export type Finding =
  | {
      readonly status: 'SETTLED';
      readonly transaction: string;
      readonly blockNumber: bigint;
      readonly blockHash: string;
      readonly confirmations: bigint;
    }
  /** Proven: nothing signed for this order can transfer any more, and it did not pay. */
  | { readonly status: 'UNUSABLE'; readonly reason?: 'CANCELED_ON_CHAIN' }
  /** Not used, and it could still be. */
  | { readonly status: 'OPEN' }
  /** Used, but the event was not found. Hold everything. */
  | { readonly status: 'UNKNOWN' };

export async function inspect(chain: ChainReader, expected: Expected): Promise<Finding> {
  const head = await chain.head();
  const depth = head.number - CONFIRMATION_DEPTH;
  if (depth < 0n) return { status: 'OPEN' };
  const confirmed = await chain.block(depth);
  const expired = confirmed.timestamp >= BigInt(expected.validBefore);
  if (!(await chain.authorizationUsed(expected.payer, expected.nonce, depth)))
    return expired ? { status: 'UNUSABLE' } : { status: 'OPEN' };

  const key = [addressTopic(expected.payer), expected.nonce];
  for (let from = BigInt(expected.fromBlock); from <= depth; from += CHUNK) {
    const to = from + CHUNK - 1n < depth ? from + CHUNK - 1n : depth;
    const [used] = await chain.logs([USED_TOPIC, ...key], from, to);
    if (used !== undefined) {
      const receipt = await chain.receipt(used.transactionHash);
      if (receipt === undefined || receipt.blockNumber > depth) return { status: 'UNKNOWN' };
      if (receipt.success && receipt.logs.some((log) => isTransfer(log, expected)))
        return {
          status: 'SETTLED',
          transaction: used.transactionHash,
          blockNumber: receipt.blockNumber,
          blockHash: receipt.blockHash,
          confirmations: head.number - receipt.blockNumber,
        };
      // The nonce went on a different transfer: it did not pay this order.
      return expired ? { status: 'UNUSABLE' } : { status: 'OPEN' };
    }
    const [canceled] = await chain.logs([CANCELED_TOPIC, ...key], from, to);
    if (canceled !== undefined)
      return expired ? { status: 'UNUSABLE', reason: 'CANCELED_ON_CHAIN' } : { status: 'OPEN' };
    // Nothing can have been used after expiry: there is no need to search further.
    if ((await chain.block(to)).timestamp >= BigInt(expected.validBefore)) break;
  }
  return { status: 'UNKNOWN' };
}

const isTransfer = (log: Log, expected: Expected): boolean =>
  sameAddress(log.address, USDC_ADDRESS) &&
  log.topics[0] === TRANSFER_TOPIC &&
  log.topics[1] === addressTopic(expected.payer) &&
  log.topics[2] === addressTopic(expected.payTo) &&
  BigInt(log.data) === expected.amountAtomic;

/** True only for a reverted transaction at depth: proof that this attempt transferred nothing. */
export async function revertedAtDepth(chain: ChainReader, transaction: string): Promise<boolean> {
  const head = await chain.head();
  const receipt = await chain.receipt(transaction);
  return (
    receipt !== undefined &&
    !receipt.success &&
    receipt.blockNumber <= head.number - CONFIRMATION_DEPTH
  );
}
