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
  MAX_LOG_BLOCKS,
} from './chain.js';
import { CONFIRMATION_DEPTH, USDC_ADDRESS, sameAddress } from './network.js';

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
  const start = BigInt(expected.fromBlock);
  const last = start + MAX_LOG_BLOCKS - 1n;
  // A payment normally lands in the first range, which needs no historical state.
  const early = await eventIn(start, last < depth ? last : depth);
  if (early !== undefined || last >= depth) return early ?? { status: 'UNKNOWN' };

  // Otherwise find the one block in which the nonce became used. A used nonce stays used, so halving the range
  // finds it in a number of reads that grows with the logarithm of its length, however late this check is.
  let low = last + 1n;
  let high = depth;
  while (low < high) {
    const middle = (low + high) / 2n;
    if (await chain.authorizationUsed(expected.payer, expected.nonce, middle)) high = middle;
    else low = middle + 1n;
  }
  // No event in that block means the endpoint's answers do not agree: that proves nothing.
  return (await eventIn(low, low)) ?? { status: 'UNKNOWN' };

  /**
   * What the use or revocation logged in these blocks proves; undefined if neither was logged there. A log
   * search only says where to look: the transaction's own receipt, on the current chain and at depth, must show
   * the event before anything is concluded from it.
   */
  async function eventIn(from: bigint, to: bigint): Promise<Finding | undefined> {
    if (from > to) return undefined;
    for (const topic of [USED_TOPIC, CANCELED_TOPIC]) {
      const [found] = await chain.logs([topic, ...key], from, to);
      if (found === undefined) continue;
      const receipt = await chain.receipt(found.transactionHash);
      if (
        receipt === undefined ||
        !receipt.success ||
        receipt.blockNumber < from ||
        receipt.blockNumber > to ||
        !receipt.logs.some((log) => isNonceEvent(log, topic, expected)) ||
        (await chain.block(receipt.blockNumber)).hash !== receipt.blockHash
      )
        return { status: 'UNKNOWN' };
      if (topic === CANCELED_TOPIC)
        return expired ? { status: 'UNUSABLE', reason: 'CANCELED_ON_CHAIN' } : { status: 'OPEN' };
      if (receipt.logs.some((log) => isTransfer(log, expected)))
        return {
          status: 'SETTLED',
          transaction: found.transactionHash,
          blockNumber: receipt.blockNumber,
          blockHash: receipt.blockHash,
          confirmations: head.number - receipt.blockNumber,
        };
      // The nonce went on a different transfer of the payer's: it did not pay this order. With no transfer of
      // theirs at all the answer is incomplete, since the token never uses a nonce without one.
      if (!receipt.logs.some((log) => isTransferFrom(log, expected.payer)))
        return { status: 'UNKNOWN' };
      return expired ? { status: 'UNUSABLE' } : { status: 'OPEN' };
    }
    return undefined;
  }
}

const isNonceEvent = (log: Log, topic: string, expected: Expected): boolean =>
  sameAddress(log.address, USDC_ADDRESS) &&
  log.topics[0] === topic &&
  log.topics[1]?.toLowerCase() === addressTopic(expected.payer) &&
  log.topics[2]?.toLowerCase() === expected.nonce.toLowerCase();

const isTransferFrom = (log: Log, payer: string): boolean =>
  sameAddress(log.address, USDC_ADDRESS) &&
  log.topics[0] === TRANSFER_TOPIC &&
  log.topics[1] === addressTopic(payer);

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
