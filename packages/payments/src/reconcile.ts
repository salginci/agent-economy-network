// SPDX-License-Identifier: Apache-2.0
// Reconciliation, shared by both flows: how a record is brought into line with the chain (T017).
import type { PaymentPayload } from '@aen/agent-sdk';
import { atomicFromCents } from './amounts.js';
import { PaymentError } from './network.js';
import { unresolvedPayments } from './policy.js';
import type { ChainReader } from './chain.js';
import type { PaymentRecord, PaymentStore } from './store.js';
import { OUTSTANDING } from './states.js';
import { inspect, revertedAtDepth, type Finding } from './verify.js';
import type { Role } from './states.js';

export const orderResource = (orderId: string): string => `urn:aen:order:${orderId}`;

export function findingFor(chain: ChainReader, r: PaymentRecord): Promise<Finding> {
  return inspect(chain, {
    payer: r.payer as string,
    payTo: r.payTo,
    amountAtomic: atomicFromCents(r.amountCents),
    nonce: r.nonce as string,
    validBefore: r.validBefore,
    fromBlock: r.fromBlock,
  });
}

/**
 * Reads the chain for one outstanding record and applies only what it proves. Throws when the chain cannot
 * be read, or when the search is incomplete (VERIFICATION_PENDING), leaving everything held.
 */
export async function reconcileWithChain(
  store: PaymentStore,
  chain: ChainReader,
  role: Role,
  orderId: string,
  now: () => number,
): Promise<PaymentRecord | undefined> {
  const before = store.get(role, orderId);
  if (before === undefined || !OUTSTANDING.includes(before.state) || before.nonce === undefined)
    return before;
  let finding: Finding;
  let reverted: boolean;
  try {
    finding = await findingFor(chain, before);
    if (finding.status === 'UNKNOWN')
      throw new PaymentError(
        'VERIFICATION_PENDING',
        `order ${orderId}: the chain search is incomplete; still held, which does not mean unpaid`,
      );
    reverted =
      finding.status === 'OPEN' &&
      before.state !== 'FAILED' &&
      before.claimedTransaction !== undefined &&
      (await revertedAtDepth(chain, before.claimedTransaction));
  } catch (error) {
    store.setVerificationPending(role, orderId, true);
    throw error;
  }
  store.setVerificationPending(role, orderId, false);

  return store.transaction(() => {
    // Read again: something else may have finished this record while the chain was being read.
    const current = store.get(role, orderId) as PaymentRecord;
    if (!OUTSTANDING.includes(current.state)) return current;
    if (finding.status === 'SETTLED') {
      if (current.state === 'AUTHORIZED') store.move(role, orderId, 'SUBMITTED');
      return store.move(role, orderId, 'SETTLED', {
        evidence: {
          transaction: finding.transaction,
          blockNumber: String(finding.blockNumber),
          blockHash: finding.blockHash,
          confirmations: String(finding.confirmations),
          verifiedAt: new Date(now()).toISOString(),
          truthLabel: current.truthLabel,
        },
      });
    }
    if (finding.status === 'UNUSABLE')
      return store.move(
        role,
        orderId,
        'EXPIRED',
        finding.reason === undefined ? {} : { reason: finding.reason },
      );
    // Only if that transaction still belongs to the current attempt.
    if (
      reverted &&
      current.state !== 'AUTHORIZED' &&
      current.claimedTransaction === before.claimedTransaction
    )
      return store.move(role, orderId, 'FAILED', { reason: 'REVERTED' });
    return current;
  });
}

export const signedNonce = (payload: PaymentPayload): string =>
  payload.payload.authorization.nonce.toLowerCase();

/** For the owner: shown with a payment whose chain check has not finished. */
export const pendingText = (r: PaymentRecord): string =>
  r.verificationPendingSince === undefined
    ? ''
    : ` VERIFICATION_PENDING since ${r.verificationPendingSince}: held, which does not mean unpaid`;

/**
 * Asked before ordering: the earlier payment that still forbids buying this product from this seller, if any.
 * It reads the chain for each first, and signs and sends nothing. A read that fails leaves it forbidding.
 */
export async function unresolvedPurchase(
  store: PaymentStore,
  chain: ChainReader,
  sellerAgentId: string,
  productId: string,
  now: () => number = Date.now,
): Promise<PaymentRecord | undefined> {
  for (const r of unresolvedPayments(store, sellerAgentId, productId))
    await reconcileWithChain(store, chain, 'buyer', r.orderId, now).catch(() => undefined);
  return unresolvedPayments(store, sellerAgentId, productId)[0];
}
