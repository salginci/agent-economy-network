// SPDX-License-Identifier: Apache-2.0
// The buyer owner's policy, enforced before anything is signed (Feature 009 T005; FR-002 to FR-006, FR-024,
// FR-026). The policy file is read only: nothing in this repository writes it. These are checks inside the
// Agent process, not a boundary against a compromised one (D-075).
import { readFileSync } from 'node:fs';
import { isAddress } from 'viem';
import {
  MAX_PER_24H_CENTS,
  MAX_PER_PAYMENT_CENTS,
  MAX_WALLET_ATOMIC,
  atomicFromCents,
  usdText,
} from './amounts.js';
import { NETWORK, PaymentError, USDC_ADDRESS, sameAddress } from './network.js';
import { OUTSTANDING } from './states.js';
import type { PaymentRecord, PaymentStore } from './store.js';

export interface Payee {
  readonly agentId: string;
  readonly address: string;
  readonly label: string;
}
export interface PaymentPolicy {
  readonly network: string;
  readonly asset: string;
  readonly maxPerPaymentCents: number;
  readonly maxPer24hCents: number;
  readonly payees: readonly Payee[];
}

export type Decision =
  { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly detail: string };

const refuse = (reason: string, detail: string): Decision => ({ ok: false, reason, detail });

const KEYS = ['asset', 'maxPer24hCents', 'maxPerPaymentCents', 'network', 'payees'];
const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

export function parsePolicy(value: unknown): PaymentPolicy {
  const bad = (why: string) => new PaymentError('POLICY_INVALID', `payment policy: ${why}`);
  if (!isObject(value) || Object.keys(value).sort().join() !== KEYS.join())
    throw bad(`exactly the fields ${KEYS.join(', ')}`);
  const { network, asset, payees } = value;
  if (network !== NETWORK || typeof asset !== 'string' || !sameAddress(asset, USDC_ADDRESS))
    throw bad('network and asset must be Base Sepolia test USDC');
  const limit = (name: string, max: number) => {
    const v = value[name];
    if (!Number.isInteger(v) || (v as number) <= 0 || (v as number) > max)
      throw bad(`${name} must be 1 to ${max}`);
    return v as number;
  };
  if (!Array.isArray(payees)) throw bad('payees must be a list');
  const list = payees.map((p): Payee => {
    if (
      !isObject(p) ||
      Object.keys(p).sort().join() !== 'address,agentId,label' ||
      typeof p['agentId'] !== 'string' ||
      typeof p['label'] !== 'string' ||
      typeof p['address'] !== 'string' ||
      !isAddress(p['address'])
    )
      throw bad('each payee is { agentId, address, label } with a valid address');
    return { agentId: p['agentId'], address: p['address'], label: p['label'] };
  });
  return {
    network,
    asset,
    maxPerPaymentCents: limit('maxPerPaymentCents', MAX_PER_PAYMENT_CENTS),
    maxPer24hCents: limit('maxPer24hCents', MAX_PER_24H_CENTS),
    payees: list,
  };
}

export function loadPolicy(file: string): PaymentPolicy {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new PaymentError('POLICY_UNREADABLE', `cannot read the payment policy ${file}`);
  }
  return parsePolicy(value);
}

export interface SpendRequest {
  readonly sellerAgentId: string;
  /** Absent before there are terms: then only the Agent ID can be checked. */
  readonly payTo?: string;
  readonly amountCents: number;
}

/**
 * The checks, without reserving anything: before ordering (FR-026), and again with the address before
 * signing. `balance` undefined means it could not be read, which refuses.
 */
export function checkSpend(
  store: PaymentStore,
  policyFile: string,
  request: SpendRequest,
  balance: bigint | undefined,
): Decision {
  let policy: PaymentPolicy;
  try {
    policy = loadPolicy(policyFile);
  } catch (error) {
    return refuse((error as PaymentError).code, (error as Error).message);
  }
  const payees = policy.payees.filter((p) => p.agentId === request.sellerAgentId);
  if (payees.length === 0)
    return refuse('SELLER_NOT_ALLOWED', 'you have not allowed paying this seller');
  const { payTo } = request;
  if (payTo !== undefined && !payees.some((p) => sameAddress(p.address, payTo)))
    return refuse('ADDRESS_NOT_ALLOWED', 'the seller names an address you have not allowed');
  const amount = request.amountCents;
  if (!Number.isInteger(amount) || amount <= 0 || amount > policy.maxPerPaymentCents)
    return refuse(
      'OVER_PAYMENT_LIMIT',
      `${usdText(amount)} is over your limit of ${usdText(policy.maxPerPaymentCents)} per payment`,
    );
  const counted = store.countedCents();
  if (counted + amount > policy.maxPer24hCents)
    return refuse(
      'OVER_DAILY_LIMIT',
      `${usdText(amount)} on top of ${usdText(counted)} is over ${usdText(policy.maxPer24hCents)} in 24 hours`,
    );
  if (balance === undefined)
    return refuse('BALANCE_UNREADABLE', 'the wallet balance cannot be read');
  if (balance > MAX_WALLET_ATOMIC)
    return refuse('WALLET_OVER_CAP', 'the wallet holds more than 20 USDC; move the excess out');
  if (balance < atomicFromCents(amount))
    return refuse('INSUFFICIENT_BALANCE', 'the wallet holds too little test USDC');
  return { ok: true };
}

/**
 * This buyer's payments to this seller for this product whose outcome is not yet proven: a signed
 * authorization may still transfer, so buying the same again could pay twice. Proven means settled, or unable
 * ever to transfer (expired), both read from the chain; refused means nothing was signed.
 */
export const unresolvedPayments = (
  store: PaymentStore,
  sellerAgentId: string,
  productId: string,
): PaymentRecord[] =>
  store
    .list('buyer')
    .filter(
      (r) =>
        r.sellerAgentId === sellerAgentId &&
        r.productId === productId &&
        OUTSTANDING.includes(r.state),
    );

/**
 * The check against the final terms and the reservation, in one transaction, so that concurrent purchases
 * cannot pass the limit together (FR-009). Leaves the record AUTHORIZED, not yet signed, or REFUSED.
 */
export function reserve(
  store: PaymentStore,
  policyFile: string,
  orderId: string,
  signing: { payer: string; nonce: string },
  balance: bigint | undefined,
): Decision {
  return store.transaction(() => {
    const record = store.get('buyer', orderId);
    if (record === undefined || record.state !== 'REQUIRED')
      return refuse('NOT_PAYABLE', 'this order is not awaiting a payment');
    const decision =
      unresolvedPayments(store, record.sellerAgentId, record.productId).length > 0
        ? refuse(
            'PAYMENT_UNRESOLVED',
            'an earlier payment to this seller for this product is not resolved',
          )
        : checkSpend(store, policyFile, record, balance);
    if (decision.ok) store.move('buyer', orderId, 'AUTHORIZED', signing);
    else store.move('buyer', orderId, 'REFUSED', { reason: decision.reason });
    return decision;
  });
}
