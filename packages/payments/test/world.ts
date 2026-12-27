// SPDX-License-Identifier: Apache-2.0
// A buyer and a seller flow joined in memory, both on the loopback fake chain, with a controlled clock.
// SIMULATED. Every message is checked against the payment contract in both directions.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {
  BuyerError,
  validatePaymentPayload,
  type PaymentBuyerPayload,
  type PaymentRef,
  type PaymentRequest,
  type PaymentResponsePayload,
} from '@aen/agent-sdk';
import { createBuyerPayments, type OrderToPay } from '../src/buyerPayments.js';
import { rpcChain } from '../src/chain.js';
import { x402Facilitator } from '../src/facilitator.js';
import { startFakeChain } from '../src/fake/chainServer.js';
import { createSellerPayments, type SellerOrder } from '../src/sellerPayments.js';
import { ephemeralSigner, type PaymentSigner } from '../src/signer.js';
import { openPaymentStore } from '../src/store.js';
import { BUYER, PAYEE, SELLER, tempDir, writePolicy } from './helpers.js';

export type Fault = 'lose-answer' | 'lose-request' | 'busy';

export async function world(options: { policy?: Record<string, unknown> } = {}) {
  const dir = tempDir();
  const clock = { ms: Date.parse('2027-01-01T00:00:00Z') };
  const now = () => clock.ms;
  const fake = await startFakeChain({ now });
  const orders = new Map<string, SellerOrder>();
  const faults: Partial<Record<PaymentRequest['type'], Fault[]>> = {};
  const sent: PaymentRequest[] = [];
  /** Run as a request reaches the seller, and what the seller reported as errors. */
  const hooks: {
    onDeliver?: (request: PaymentRequest) => void;
    onAnswer?: (request: PaymentRequest) => void;
  } = {};
  const errors: Error[] = [];
  const signatures = { count: 0 };
  const signer = ephemeralSigner();
  const counting: PaymentSigner = {
    address: signer.address,
    sign: (a) => {
      signatures.count++;
      return signer.sign(a);
    },
  };
  const policyFile = writePolicy(dir, options.policy);

  const buildSeller = () =>
    createSellerPayments({
      store: openPaymentStore(path.join(dir, 'seller.sqlite'), now),
      chain: rpcChain(fake.url),
      facilitator: x402Facilitator(fake.url, 300),
      payTo: PAYEE,
      truthLabel: 'SIMULATED',
      agentId: SELLER,
      now,
      onError: (error) => void errors.push(error as Error),
    });
  let seller = buildSeller();

  async function send(ref: PaymentRef, request: PaymentRequest): Promise<PaymentResponsePayload> {
    sent.push(request);
    const fault = faults[request.type]?.shift();
    if (fault === 'busy') throw new BuyerError('SELLER_UNAVAILABLE', 'HTTP 429');
    if (fault === 'lose-request') throw new BuyerError('SELLER_UNREACHABLE');
    const payload = {
      contract: 'aen.payment',
      version: '1.0',
      negotiationId: ref.negotiationId,
      truthLabel: ref.truthLabel,
      ...request,
    } as PaymentBuyerPayload;
    if (!validatePaymentPayload(payload).ok) throw new Error('invalid request payload');
    hooks.onDeliver?.(request);
    const answer = await seller.handle(BUYER, payload, orders.get(request.orderId));
    if (!validatePaymentPayload(answer).ok) throw new Error('invalid response payload');
    hooks.onAnswer?.(request);
    if (fault === 'lose-answer') throw new BuyerError('SELLER_UNREACHABLE');
    return answer;
  }

  const buildBuyer = () =>
    createBuyerPayments({
      store: openPaymentStore(path.join(dir, 'buyer.sqlite'), now),
      chain: rpcChain(fake.url),
      signer: counting,
      send,
      policyFile,
      truthLabel: 'SIMULATED',
      buyerAgentId: BUYER,
      now,
      // Time passes while the buyer waits; the seller's background work runs first.
      sleep: async (ms) => {
        await seller.idle();
        clock.ms += ms;
      },
    });
  let buyer = buildBuyer();

  /** Places an order in the seller's books, as the shop would. */
  function order(amountCents = 200): OrderToPay {
    const o: SellerOrder & OrderToPay = {
      orderId: randomUUID(),
      negotiationId: randomUUID(),
      contextId: randomUUID(),
      negotiationTaskId: randomUUID(),
      productId: 'apples',
      sellerAgentId: SELLER,
      buyerAgentId: BUYER,
      placedAt: new Date(clock.ms).toISOString(),
      amountCents,
      canceled: false,
    };
    orders.set(o.orderId, o);
    seller.orderPlaced(o.orderId, o.placedAt);
    return o;
  }

  return {
    dir,
    clock,
    fake,
    orders,
    faults,
    sent,
    hooks,
    errors,
    signatures,
    signer,
    policyFile,
    order,
    get buyer() {
      return buyer;
    },
    get seller() {
      return seller;
    },
    restartBuyer: () => void (buyer = buildBuyer()),
    restartSeller: () => void (seller = buildSeller()),
    /** Marks the order canceled in the shop's books if the gate allows it. */
    cancel(orderId: string): boolean {
      const allowed = seller.cancelOrder(orderId);
      const o = orders.get(orderId);
      if (allowed && o) orders.set(orderId, { ...o, canceled: true });
      return allowed;
    },
    pass: (seconds: number) => void (clock.ms += seconds * 1000),
    buyerStore: () => openPaymentStore(path.join(dir, 'buyer.sqlite'), now),
    sellerStore: () => openPaymentStore(path.join(dir, 'seller.sqlite'), now),
  };
}

export type World = Awaited<ReturnType<typeof world>>;
