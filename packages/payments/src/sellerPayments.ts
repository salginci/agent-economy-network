// SPDX-License-Identifier: Apache-2.0
// The seller's side (Feature 009 T013): accept at most one authorization per order, answer at once, submit it
// in the background, and call an order paid only from the chain. The gate decides between a payment and a
// cancellation. The seller holds no private key.
import type {
  PaymentBuyerPayload,
  PaymentPayload,
  PaymentRequirements,
  PaymentResponsePayload,
  PaymentResult,
  PaymentTruthLabel,
} from '@aen/agent-sdk';
import { recoverTypedDataAddress } from 'viem';
import { MAX_PER_PAYMENT_CENTS, atomicFromCents } from './amounts.js';
import { orderNonce, typedData, validBeforeOf } from './authorization.js';
import type { ChainReader } from './chain.js';
import { orderResource, reconcileWithChain, signedNonce } from './reconcile.js';
import type { Facilitator } from './facilitator.js';
import { NETWORK, USDC_ADDRESS, USDC_DOMAIN, sameAddress } from './network.js';
import type { PaymentRecord, PaymentStore } from './store.js';
import { OUTSTANDING } from './states.js';

/** The seller's own order, as its business code knows it. */
export interface SellerOrder {
  readonly orderId: string;
  readonly negotiationId: string;
  readonly contextId: string;
  readonly negotiationTaskId: string;
  readonly productId: string;
  readonly buyerAgentId: string;
  readonly placedAt: string;
  readonly amountCents: number;
  readonly canceled: boolean;
}

export interface SellerPaymentsDeps {
  readonly store: PaymentStore;
  readonly chain: ChainReader;
  readonly facilitator: Facilitator;
  /** Where this seller is paid. */
  readonly payTo: string;
  readonly truthLabel: PaymentTruthLabel;
  readonly agentId: string;
  readonly now?: () => number;
  readonly onError?: (error: unknown) => void;
}

/** A submission this close to expiry is not broadcast (FR-010). */
const SUBMIT_MARGIN_SECONDS = 30;

export function createSellerPayments(deps: SellerPaymentsDeps) {
  const { store, chain } = deps;
  const now = deps.now ?? Date.now;
  const report = (error: unknown) => deps.onError?.(error);
  const background = new Set<Promise<void>>();
  /** Orders whose chain is being read, so that repeated questions do not pile up. */
  const reading = new Set<string>();

  function run(work: () => Promise<void>): void {
    const task = work()
      .catch(report)
      .finally(() => background.delete(task));
    background.add(task);
  }

  const get = (orderId: string) => store.get('seller', orderId);
  const late = (validBefore: number) => now() / 1000 >= validBefore - SUBMIT_MARGIN_SECONDS;

  const requirements = (r: PaymentRecord): PaymentRequirements => ({
    scheme: 'exact',
    network: NETWORK,
    amount: String(atomicFromCents(r.amountCents)),
    asset: USDC_ADDRESS,
    payTo: r.payTo,
    maxTimeoutSeconds: 900,
    extra: { name: USDC_DOMAIN.name, version: USDC_DOMAIN.version },
  });

  const resultOf = (r: PaymentRecord | undefined): PaymentResult => {
    if (r?.state === 'SETTLED')
      return { result: 'SETTLED', transaction: r.evidence?.transaction as string };
    if (r?.state === 'EXPIRED')
      return r.reason === 'CANCELED_ON_CHAIN'
        ? { result: 'EXPIRED', reason: 'CANCELED_ON_CHAIN' }
        : { result: 'EXPIRED' };
    if (r?.state === 'FAILED')
      return {
        result: 'FAILED',
        reason: r.reason === 'REVERTED' ? 'REVERTED' : 'FACILITATOR_REFUSED',
      };
    if (r?.state === 'SUBMITTED' || r?.state === 'UNKNOWN') return { result: 'PENDING' };
    return { result: 'NONE' };
  };

  /** Calls the facilitator for a record just moved to SUBMITTED. */
  function settle(orderId: string): void {
    // Never dropped, and never twice: each call follows one move to SUBMITTED.
    run(async () => {
      const record = get(orderId);
      if (record?.state !== 'SUBMITTED' || record.authorization === undefined) return;
      const result = await deps.facilitator.submit(record.authorization, requirements(record));
      store.transaction(() => {
        if (result.kind !== 'NOT_SUBMITTED' && result.transaction !== undefined)
          store.note('seller', orderId, result.transaction);
        if (get(orderId)?.state !== 'SUBMITTED') return;
        if (result.kind === 'NOT_SUBMITTED')
          store.move('seller', orderId, 'FAILED', { reason: 'FACILITATOR_REFUSED' });
        if (result.kind === 'UNKNOWN') store.move('seller', orderId, 'UNKNOWN');
      });
    });
  }

  /** Reads the chain for one order. Errors leave everything held. */
  async function reconcile(orderId: string): Promise<PaymentRecord | undefined> {
    return reconcileWithChain(store, chain, 'seller', orderId, now);
  }

  const invalid = async (
    record: PaymentRecord,
    payload: PaymentPayload,
  ): Promise<'TERMS_MISMATCH' | 'SIGNATURE_INVALID' | undefined> => {
    const { authorization: a, signature } = payload.payload;
    const t = payload.accepted;
    const atomic = String(atomicFromCents(record.amountCents));
    const nonce = orderNonce({
      payer: a.from,
      buyerAgentId: record.buyerAgentId,
      sellerAgentId: record.sellerAgentId,
      orderId: record.orderId,
    });
    if (
      payload.resource.url !== orderResource(record.orderId) ||
      t.network !== NETWORK ||
      !sameAddress(t.asset, USDC_ADDRESS) ||
      !sameAddress(t.payTo, record.payTo) ||
      t.amount !== atomic ||
      !sameAddress(a.to, record.payTo) ||
      a.value !== atomic ||
      a.validAfter !== '0' ||
      a.validBefore !== String(record.validBefore) ||
      a.nonce.toLowerCase() !== nonce
    )
      return 'TERMS_MISMATCH';
    const signer = await recoverTypedDataAddress({
      ...typedData(a),
      signature: signature as `0x${string}`,
    }).catch(() => undefined);
    return signer !== undefined && sameAddress(signer, a.from) ? undefined : 'SIGNATURE_INVALID';
  };

  const refused = (reason: Extract<PaymentResult, { result: 'REFUSED' }>['reason']) =>
    ({ result: 'REFUSED', reason }) as const;

  async function terms(order: SellerOrder): Promise<PaymentResult> {
    const validBefore = validBeforeOf(order.placedAt);
    if (order.canceled || store.gate(order.orderId)?.state === 'CANCELED')
      return refused('ORDER_NOT_PAYABLE');
    if (late(validBefore)) return refused('WINDOW_CLOSED');
    if (order.amountCents > MAX_PER_PAYMENT_CENTS) return refused('ORDER_NOT_PAYABLE');
    const fromBlock = get(order.orderId)?.fromBlock ?? String((await chain.head()).number);
    const record = store.transaction(() => {
      store.openGate(order.orderId, validBefore);
      return store.create({
        role: 'seller',
        orderId: order.orderId,
        negotiationId: order.negotiationId,
        contextId: order.contextId,
        negotiationTaskId: order.negotiationTaskId,
        productId: order.productId,
        orderPlacedAt: order.placedAt,
        fromBlock,
        buyerAgentId: order.buyerAgentId,
        sellerAgentId: deps.agentId,
        payTo: deps.payTo,
        amountCents: order.amountCents,
        validBefore,
        truthLabel: deps.truthLabel,
      });
    });
    return {
      result: 'TERMS',
      paymentRequired: {
        x402Version: 2,
        resource: { url: orderResource(order.orderId) },
        accepts: [requirements(record)],
      },
    };
  }

  async function submit(
    orderId: string,
    payload: PaymentPayload,
    order: SellerOrder | undefined,
    record: PaymentRecord | undefined,
  ): Promise<PaymentResult> {
    if (record === undefined) return refused('ORDER_NOT_PAYABLE');
    if (record.state !== 'REQUIRED') {
      if (record.nonce?.toLowerCase() !== signedNonce(payload))
        return refused('OTHER_AUTHORIZATION_HELD');
      // Only a proven failure may be sent to the facilitator again (FR-011).
      if (
        record.state === 'FAILED' &&
        store.gate(orderId)?.state === 'PAYMENT_HELD' &&
        order?.canceled !== true &&
        !late(record.validBefore)
      ) {
        store.move('seller', orderId, 'SUBMITTED', {}, ['FAILED']);
        settle(orderId);
        return { result: 'PENDING' };
      }
      return resultOf(record);
    }
    // An order this seller no longer knows, for example after a restart, is never paid for.
    if (order === undefined || order.canceled) return refused('ORDER_NOT_PAYABLE');
    if (late(record.validBefore)) return refused('WINDOW_CLOSED');
    // Everything is checked before the gate is taken, so a bad submission changes nothing.
    const why = await invalid(record, payload);
    if (why !== undefined) return refused(why);
    // Identical submissions can arrive together: only the one that takes the gate calls the facilitator.
    let taken = false;
    const accepted = store.transaction(() => {
      const current = get(orderId) as PaymentRecord;
      if (current.state !== 'REQUIRED') return current;
      if (!store.setGate(orderId, 'OPEN', 'PAYMENT_HELD')) return undefined;
      taken = true;
      return store.move('seller', orderId, 'SUBMITTED', {
        payer: payload.payload.authorization.from,
        nonce: signedNonce(payload),
        authorization: payload,
      });
    });
    if (accepted === undefined) return refused('ORDER_NOT_PAYABLE');
    if (accepted.nonce?.toLowerCase() !== signedNonce(payload))
      return refused('OTHER_AUTHORIZATION_HELD');
    if (!taken) return resultOf(accepted);
    settle(orderId);
    return { result: 'PENDING' };
  }

  return {
    /**
     * Answers one payment request of `callerAgentId`. `order` is the caller's own order, or undefined when
     * this seller knows of none. Never waits for the facilitator.
     */
    async handle(
      callerAgentId: string,
      request: PaymentBuyerPayload,
      order: SellerOrder | undefined,
    ): Promise<PaymentResponsePayload> {
      const { orderId } = request;
      const stored = get(orderId);
      // For anyone but the order's buyer, the order does not exist.
      const record =
        stored?.buyerAgentId === callerAgentId && stored.negotiationId === request.negotiationId
          ? stored
          : undefined;
      const own =
        order?.buyerAgentId === callerAgentId &&
        order.orderId === orderId &&
        order.negotiationId === request.negotiationId
          ? order
          : undefined;
      let result: PaymentResult;
      if (request.truthLabel !== deps.truthLabel) result = refused('TERMS_MISMATCH');
      else if (request.type === 'GET_PAYMENT_TERMS')
        result = own === undefined ? refused('ORDER_NOT_PAYABLE') : await terms(own);
      else if (request.type === 'SUBMIT_PAYMENT')
        result = await submit(orderId, request.paymentPayload, own, record);
      else {
        result = resultOf(record);
        if (record !== undefined && OUTSTANDING.includes(record.state) && !reading.has(orderId)) {
          reading.add(orderId);
          run(async () => {
            await reconcile(orderId).finally(() => reading.delete(orderId));
          });
        }
      }
      return {
        contract: 'aen.payment',
        version: '1.0',
        type: 'PAYMENT_RESPONSE',
        negotiationId: request.negotiationId,
        truthLabel: deps.truthLabel,
        inResponseTo: request.type,
        orderId,
        respondedAt: new Date(now()).toISOString(),
        ...result,
      };
    },

    /** Call when an order is placed, so that the gate exists before anything can race. */
    orderPlaced(orderId: string, placedAt: string): void {
      store.openGate(orderId, validBeforeOf(placedAt));
    },

    /**
     * True if the order may be canceled; from then on no payment for it is ever submitted. False while a
     * payment is held. Cancelling does not revoke what a buyer signed.
     */
    cancelOrder(orderId: string): boolean {
      return store.transaction(() => {
        const gate = store.gate(orderId);
        if (gate === undefined || gate.state === 'CANCELED') return true;
        if (store.setGate(orderId, 'OPEN', 'CANCELED')) return true;
        store.record(auditEvent(orderId, 'ORDER_CANCEL_REFUSED'));
        return false;
      });
    },

    /**
     * The release rule (payment-lifecycle.md): true exactly once, when an unpaid order's stock may go back.
     * Anything unreadable keeps it.
     */
    async release(orderId: string): Promise<boolean> {
      const gate = store.gate(orderId);
      if (gate === undefined || gate.state === 'CANCELED' || now() / 1000 <= gate.expiresAt)
        return false;
      try {
        if (gate.state === 'OPEN') {
          const head = await chain.head();
          const confirmed = await chain.block(head.number > 25n ? head.number - 25n : 0n);
          if (confirmed.timestamp <= BigInt(gate.expiresAt)) return false;
        } else if ((await reconcile(orderId))?.state !== 'EXPIRED') return false;
      } catch (error) {
        report(error);
        return false;
      }
      return store.transaction(() => {
        if (!store.setGate(orderId, gate.state, 'CANCELED')) return false;
        store.record(auditEvent(orderId, 'ORDER_RELEASED_UNPAID'));
        return true;
      });
    },

    /** Reads the chain for every unfinished payment, at start and on request. Never resubmits. */
    async reconcileAll(): Promise<void> {
      for (const r of store.list('seller').filter((r) => OUTSTANDING.includes(r.state)))
        await reconcile(r.orderId).catch(report);
    },

    /** Resolves when background work has finished. */
    async idle(): Promise<void> {
      while (background.size > 0) await Promise.all([...background]);
    },

    status(): PaymentRecord[] {
      return store.list('seller');
    },
    paid: (orderId: string): boolean => get(orderId)?.state === 'SETTLED',
  };

  function auditEvent(orderId: string, type: string) {
    const record = get(orderId);
    return {
      type,
      role: 'seller' as const,
      paymentId: record?.paymentId ?? null,
      orderId,
      negotiationId: record?.negotiationId ?? null,
      state: record?.state ?? null,
      reason: null,
      transaction: record?.evidence?.transaction ?? null,
      truthLabel: deps.truthLabel,
    };
  }
}

export type SellerPayments = ReturnType<typeof createSellerPayments>;
