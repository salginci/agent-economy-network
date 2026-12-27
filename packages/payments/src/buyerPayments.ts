// SPDX-License-Identifier: Apache-2.0
// The buyer's side (Feature 009 T012): check before ordering, then terms, check, reserve, sign once, submit,
// and believe only its own chain read. Nothing a seller says releases the limit or marks an order paid.
import {
  BuyerError,
  type PaymentRef,
  type PaymentRequest,
  type PaymentResponsePayload,
  type PaymentTruthLabel,
  type TransferAuthorization,
} from '@aen/agent-sdk';
import { atomicFromCents, usdText } from './amounts.js';
import { assertSigningWindow, orderNonce, validBeforeOf } from './authorization.js';
import type { ChainReader } from './chain.js';
import { orderResource, pendingText, reconcileWithChain } from './reconcile.js';
import { PaymentError, assertNetwork, chainText, explorerUrl, modeOf } from './network.js';
import { checkSpend, reserve, type Decision } from './policy.js';
import type { PaymentSigner } from './signer.js';
import type { PaymentRecord, PaymentStore } from './store.js';
import { assertVerifiedToken } from './token.js';
import { OUTSTANDING } from './states.js';

export interface OrderToPay {
  readonly orderId: string;
  readonly negotiationId: string;
  readonly contextId: string;
  readonly negotiationTaskId: string;
  readonly productId: string;
  readonly sellerAgentId: string;
  readonly placedAt: string;
  /** The total of the buyer's own record of the order (FR-005). */
  readonly amountCents: number;
}

export interface BuyerPaymentsDeps {
  readonly store: PaymentStore;
  readonly chain: ChainReader;
  readonly signer: PaymentSigner;
  /** `createBuyer(...).payment` of the SDK. */
  readonly send: (ref: PaymentRef, request: PaymentRequest) => Promise<PaymentResponsePayload>;
  readonly policyFile: string;
  readonly truthLabel: PaymentTruthLabel;
  readonly buyerAgentId: string;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const POLL_MS = 1000;
const POLL_FOR_MS = 60_000;
const MAX_BUSY = 3;

export interface PayResult {
  /** Undefined when nothing was recorded, for example the seller gave no terms. */
  readonly record?: PaymentRecord;
  readonly message: string;
}

export function createBuyerPayments(deps: BuyerPaymentsDeps) {
  const { store, chain } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));

  const balance = () => chain.balanceOf(deps.signer.address).catch(() => undefined);
  const get = (orderId: string) => store.get('buyer', orderId) as PaymentRecord;

  const refOf = (r: PaymentRecord): PaymentRef => ({
    sellerAgentId: r.sellerAgentId,
    negotiationId: r.negotiationId,
    contextId: r.contextId,
    taskId: r.negotiationTaskId,
    truthLabel: r.truthLabel,
  });

  /** A busy seller processed nothing, so asking again is safe. */
  async function send(ref: PaymentRef, request: PaymentRequest): Promise<PaymentResponsePayload> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await deps.send(ref, request);
      } catch (error) {
        const busy = error instanceof BuyerError && error.failure === 'SELLER_UNAVAILABLE';
        if (!busy || attempt >= MAX_BUSY) throw error;
        await sleep(2 * POLL_MS);
      }
    }
  }

  const describe = (r: PaymentRecord): string => {
    const amount = usdText(r.amountCents);
    const until = new Date(r.validBefore * 1000).toISOString();
    if (r.state === 'SETTLED') {
      const transaction = r.evidence?.transaction as string;
      const link = explorerUrl(r.truthLabel, transaction);
      return `paid ${amount} on ${chainText(r.truthLabel)}, transaction ${transaction}${link ? ` ${link}` : ''}. Not delivered`;
    }
    if (r.state === 'EXPIRED') return `not paid: the authorization can no longer transfer anything`;
    if (r.state === 'REFUSED') return `not paid, nothing signed: ${r.reason}`;
    if (r.state === 'REQUIRED') return `not paid, nothing signed`;
    return `${amount} not confirmed (${r.state}). It stays counted, and the authorization is usable until ${until}; canceling the order does not revoke it.${pendingText(r)}`;
  };
  const done = (orderId: string, extra?: string): PayResult => {
    const record = get(orderId);
    return {
      record,
      message: extra === undefined ? describe(record) : `${describe(record)}. ${extra}`,
    };
  };

  /** `complete` is false when the chain could not be read or searched to the end. */
  const check = async (orderId: string) => {
    let complete = true;
    await reconcileWithChain(store, chain, 'buyer', orderId, now).catch(() => {
      complete = false;
    });
    return { record: get(orderId), complete };
  };

  /** Why nothing may be signed or sent now, or undefined. Asked immediately before either (FR-029). */
  const tokenProblem = (): Promise<string | undefined> =>
    assertVerifiedToken(chain, deps.truthLabel).then(
      () => undefined,
      (error: unknown) => (error as Error).message,
    );

  /** Sends the one stored payload if the chain and the seller allow it, then waits a bounded time. */
  async function follow(orderId: string): Promise<PayResult> {
    const ref = refOf(get(orderId));
    const deadline = now() + POLL_FOR_MS;
    let note: string | undefined;
    /** Chain checks in a row that could not finish: each one doubles the pause, within the same deadline. */
    let misses = 0;
    for (let first = true; ; first = false) {
      const { record, complete } = await check(orderId);
      if (!OUTSTANDING.includes(record.state)) return done(orderId);
      let answer: PaymentResponsePayload;
      try {
        answer = await send(ref, { type: 'GET_PAYMENT', orderId });
        // The same stored payload, only when the seller does not hold it or proved it moved nothing.
        if (
          first &&
          // Nothing is submitted while the chain cannot be checked.
          complete &&
          record.authorization !== undefined &&
          (answer.result === 'NONE' || answer.result === 'FAILED') &&
          now() < (record.validBefore - 30) * 1000
        ) {
          const problem = await tokenProblem();
          if (problem !== undefined) return done(orderId, `Not sent: ${problem}`);
          if (record.state === 'AUTHORIZED' || record.state === 'FAILED')
            store.move('buyer', orderId, 'SUBMITTED');
          answer = await send(ref, {
            type: 'SUBMIT_PAYMENT',
            orderId,
            paymentPayload: record.authorization,
          });
        }
      } catch (error) {
        if (!(error instanceof BuyerError)) throw error;
        if (get(orderId).state === 'SUBMITTED') store.move('buyer', orderId, 'UNKNOWN');
        return done(orderId, `the seller could not be reached (${error.failure})`);
      }
      if (answer.result === 'REFUSED') {
        note = `the seller refused it (${answer.reason}); this does not revoke the authorization`;
        return done(orderId, note);
      }
      if (answer.result === 'FAILED' && ['SUBMITTED', 'UNKNOWN'].includes(get(orderId).state)) {
        // Believed only so far as to allow the same payload again; the nonce was just checked unused.
        store.move('buyer', orderId, 'FAILED', { reason: answer.reason });
        return done(orderId, `the seller reports ${answer.reason}`);
      }
      const after = await check(orderId);
      if (!OUTSTANDING.includes(after.record.state)) return done(orderId);
      if (now() >= deadline || answer.result === 'NONE') return done(orderId, note);
      misses = after.complete ? 0 : misses + 1;
      await sleep(POLL_MS * Math.min(2 ** misses, 16));
    }
  }

  async function pay(order: OrderToPay): Promise<PayResult> {
    const existing = store.get('buyer', order.orderId);
    if (existing !== undefined && existing.state !== 'REQUIRED' && existing.state !== 'REFUSED')
      return OUTSTANDING.includes(existing.state) ? follow(order.orderId) : done(order.orderId);

    const validBefore = validBeforeOf(order.placedAt);
    assertSigningWindow(validBefore, now());
    const ref: PaymentRef = {
      sellerAgentId: order.sellerAgentId,
      negotiationId: order.negotiationId,
      contextId: order.contextId,
      taskId: order.negotiationTaskId,
      truthLabel: deps.truthLabel,
    };
    const answer = await send(ref, { type: 'GET_PAYMENT_TERMS', orderId: order.orderId });
    if (answer.result !== 'TERMS')
      return { message: `not paid, nothing signed: the seller gave no terms (${answer.result})` };
    const [terms] = answer.paymentRequired.accepts;
    assertNetwork(terms.network, terms.asset);
    const atomic = atomicFromCents(order.amountCents);
    if (
      BigInt(terms.amount) !== atomic ||
      answer.paymentRequired.resource.url !== orderResource(order.orderId)
    )
      throw new PaymentError('TERMS_MISMATCH', 'the terms do not match your order: nothing signed');

    const fromBlock = String((await chain.head()).number);
    store.transaction(() => {
      store.create({
        role: 'buyer',
        orderId: order.orderId,
        negotiationId: order.negotiationId,
        contextId: order.contextId,
        negotiationTaskId: order.negotiationTaskId,
        productId: order.productId,
        orderPlacedAt: order.placedAt,
        fromBlock,
        buyerAgentId: deps.buyerAgentId,
        sellerAgentId: order.sellerAgentId,
        payTo: terms.payTo,
        amountCents: order.amountCents,
        validBefore,
        truthLabel: deps.truthLabel,
      });
      if (get(order.orderId).state === 'REFUSED')
        store.move('buyer', order.orderId, 'REQUIRED', { payTo: terms.payTo, fromBlock });
    });

    const payer = deps.signer.address;
    const nonce = orderNonce({
      payer,
      buyerAgentId: deps.buyerAgentId,
      sellerAgentId: order.sellerAgentId,
      orderId: order.orderId,
    });
    const held = await balance();
    // The last thing awaited before signing: a failure here reserves and signs nothing.
    const problem = await tokenProblem();
    if (problem !== undefined)
      return { record: get(order.orderId), message: `not paid, nothing signed: ${problem}` };
    const decision = reserve(store, deps.policyFile, order.orderId, { payer, nonce }, held);
    if (!decision.ok)
      return {
        record: get(order.orderId),
        message: `not paid, nothing signed: ${decision.detail}`,
      };

    // Reserved: from here a crash never leads to another signature, only to reading the chain.
    const reserved = get(order.orderId);
    const authorization: TransferAuthorization = {
      from: payer,
      to: reserved.payTo,
      value: String(atomic),
      validAfter: '0',
      validBefore: String(validBefore),
      nonce,
    };
    const signature = await deps.signer.sign(authorization);
    store.setAuthorization('buyer', order.orderId, {
      x402Version: 2,
      resource: { url: orderResource(order.orderId) },
      accepted: terms,
      payload: { signature, authorization },
    });
    return follow(order.orderId);
  }

  return {
    pay,
    mode: modeOf(deps.truthLabel),

    /** Before placing an order: may this seller be paid this much now (FR-026)? Reserves nothing. */
    async precheck(sellerAgentId: string, amountCents: number): Promise<Decision> {
      // Release what the chain can by now prove expired, so an abandoned payment does not hold the limit.
      for (const r of store.list('buyer'))
        if (OUTSTANDING.includes(r.state) && r.validBefore * 1000 < now()) await check(r.orderId);
      return checkSpend(store, deps.policyFile, { sellerAgentId, amountCents }, await balance());
    },

    /** Takes every unfinished payment as far as it can go, after a restart or on request. */
    async resume(): Promise<PayResult[]> {
      const results: PayResult[] = [];
      for (const r of store.list('buyer').filter((r) => OUTSTANDING.includes(r.state)))
        results.push(await follow(r.orderId));
      return results;
    },

    status(): PayResult[] {
      return store.list('buyer').map((r) => done(r.orderId));
    },

    /**
     * What a cancellation leaves behind (FR-027): a signed authorization is not revoked by it. Undefined when
     * nothing usable was signed.
     */
    exposure(orderId: string): { readonly validBefore: number } | undefined {
      const record = store.get('buyer', orderId);
      return record !== undefined && OUTSTANDING.includes(record.state)
        ? { validBefore: record.validBefore }
        : undefined;
    },
  };
}

export type BuyerPayments = ReturnType<typeof createBuyerPayments>;
