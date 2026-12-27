// SPDX-License-Identifier: Apache-2.0
// The agent as buyer: find a seller, bargain within the owner's limit, order, report and optionally
// cancel. Every commitment is checked against the limit immediately before it is sent.
import { BuyerError, type Buyer, type OrderResponsePayload, type Session } from '@aen/agent-sdk';
import { pendingText, type BuyerPayments, type PaymentRecord } from '@aen/payments';
import type { WantedItem } from './items.js';
import { buyerMayPay, buyerStep, usdText } from './limits.js';

export interface Purchase {
  readonly buyer: Buyer;
  readonly sellerAgentId: string;
  readonly item: WantedItem;
  readonly cancel: boolean;
  readonly say: (line: string) => void;
  /** Present when the owner configured payments and this seller takes them (Feature 009). */
  readonly payments?: Pick<BuyerPayments, 'precheck' | 'pay' | 'mode'>;
  /** Present for a buyer that pays: an unresolved payment for this seller and product forbids ordering. */
  readonly unresolved?: {
    readonly mode: BuyerPayments['mode'];
    readonly find: (sellerAgentId: string, productId: string) => Promise<PaymentRecord | undefined>;
  };
  /** How long to wait when the seller is busy; a test passes its own. */
  readonly pause?: () => Promise<void>;
}

/** A seller takes only a few calls per second from one owner (D-066). */
export const BUSY_RETRIES = 5;

/**
 * Whether a failed placement certainly left no order behind: the SDK says nothing was processed. A busy
 * answer is not counted, because an earlier attempt of the same call may have arrived unseen.
 */
const noOrder = (error: unknown): boolean =>
  error instanceof BuyerError && !error.unconfirmed && error.failure !== 'SELLER_UNAVAILABLE';

const oneSecond = () => new Promise<void>((resolve) => setTimeout(resolve, 1000));

/** Ends without an order when the limit or the seller prevents one; throws only on a failure. */
export async function purchase({
  buyer,
  sellerAgentId,
  item,
  cancel,
  say: out,
  pause = oneSecond,
  payments,
  unresolved,
}: Purchase): Promise<void> {
  const say = (line: string) => out(`SIMULATED as buyer: ${line}`);
  // Payment lines carry the payment's own mode: a testnet payment is never shown as simulated.
  const sayPayment = (line: string) => out(`${payments?.mode} as buyer: ${line}`);
  const overLimit = (cents: number) =>
    say(
      `${item.productId}: price ${usdText(cents)} is over your maximum ${usdText(item.maxCents)}; nothing was bought`,
    );

  /** A busy seller is asked again with the identical message, so nothing can be applied twice. */
  async function patiently<T>(call: () => Promise<T>): Promise<T> {
    let next = call;
    for (let busy = 0; ; busy++) {
      try {
        return await next();
      } catch (error) {
        const resend = error instanceof BuyerError ? error.resend : undefined;
        if (!(error instanceof BuyerError) || resend === undefined || busy >= BUSY_RETRIES)
          throw error;
        if (error.failure !== 'SELLER_UNAVAILABLE') throw error;
        say('the seller is busy; sending the same message again shortly');
        await pause();
        next = resend as () => Promise<T>;
      }
    }
  }

  // Before anything is asked of the seller, also for a run that would only cancel.
  const held = await unresolved?.find(sellerAgentId, item.productId);
  if (held !== undefined)
    return out(
      `${unresolved?.mode} as buyer: no order placed: the payment for order ${held.orderId} (${item.productId}, this seller) is not resolved: ${held.state}${pendingText(held)}. Buying it again could pay twice. See: npm run payments -- status`,
    );

  let session: Session = await patiently(() =>
    buyer.quote({ sellerAgentId, productId: item.productId, quantity: item.quantity }),
  );
  while (session.outcome === undefined && session.offer !== undefined) {
    const price = session.offer.unitPrice.amountCents;
    say(`offer ${usdText(price)} for ${item.productId}`);
    const step = buyerStep(item, price, session.offer.isFinal);
    if (step.action === 'counter' && buyerMayPay(item, step.cents)) {
      say(`counteroffer ${usdText(step.cents)}`);
      const open = session;
      session = await patiently(() => buyer.counter(open, step.cents));
    } else if (step.action === 'accept' && buyerMayPay(item, price)) {
      const open = session;
      session = await patiently(() => buyer.accept(open));
    } else {
      // One decline ends the purchase, whatever the seller answers: it cannot keep it going.
      overLimit(price);
      const open = session;
      const answer = await patiently(() => buyer.reject(open));
      if (answer.outcome === undefined)
        say('the seller did not end the negotiation after the decline; stopping');
      return;
    }
  }
  say(`negotiation ${session.outcome?.outcome} ${session.outcome?.reason ?? ''}`.trimEnd());
  const agreed = session.outcome?.agreedTerms;
  if (agreed === undefined) return;
  const price = agreed.unitPrice.amountCents;
  if (!buyerMayPay(item, price)) return overLimit(price);
  // Before holding the seller's stock: would the payment be allowed at all (FR-026)?
  if (payments !== undefined && !cancel) {
    const decision = await payments.precheck(sellerAgentId, agreed.totalPrice.amountCents);
    if (!decision.ok)
      return sayPayment(`no order placed: paying would be refused (${decision.detail})`);
  }

  let placed: OrderResponsePayload;
  let unconfirmed = false;
  try {
    try {
      placed = await patiently(() => buyer.placeOrder(session));
    } catch (error) {
      if (!(error instanceof BuyerError) || !error.unconfirmed || error.resend === undefined)
        throw error;
      unconfirmed = true;
      say('the order was not confirmed; sending the same message again');
      placed = await patiently(error.resend as () => Promise<OrderResponsePayload>);
    }
  } catch (error) {
    if (unconfirmed || !noOrder(error)) {
      say(
        `ORDER OUTCOME UNKNOWN: an order for ${item.productId} at ${usdText(price)} may already exist with seller ${sellerAgentId} (negotiation ${session.negotiationId})`,
      );
      say(
        'Do not run this purchase again until the seller confirms there is no such order: running it again can buy a second one',
      );
    }
    throw error;
  }
  const order = placed.order;
  if (order === undefined) return say(`order ${placed.result} ${placed.reason ?? ''}`.trimEnd());
  say(`order ${placed.result} ${order.orderId}: ${item.productId} at ${usdText(price)}`);
  const status = async () =>
    say(`order status ${(await patiently(() => buyer.orderStatus(session))).order?.status}`);
  await status();
  if (!cancel) {
    if (payments === undefined || order.status !== 'PLACED') return;
    say(`order notice (order contract v1, not the payment status): ${placed.notice}`);
    try {
      const result = await payments.pay({
        orderId: order.orderId,
        negotiationId: session.negotiationId,
        contextId: session.contextId as string,
        negotiationTaskId: session.taskId as string,
        productId: order.productId,
        sellerAgentId,
        placedAt: order.placedAt,
        amountCents: order.totalPrice.amountCents,
      });
      sayPayment(`payment: ${result.message}`);
    } catch (error) {
      sayPayment(
        `payment not completed: ${error instanceof Error ? error.message : 'unknown error'}. See: npm run payments -- status`,
      );
      throw error;
    }
    return;
  }
  say(`cancel ${(await patiently(() => buyer.cancelOrder(session, order.orderId))).result}`);
  await status();
}
