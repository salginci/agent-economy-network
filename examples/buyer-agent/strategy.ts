// SPDX-License-Identifier: Apache-2.0
// What this example buyer is willing to pay, and how it bargains. This is the part you replace.
import type { Buyer, Session } from '@aen/agent-sdk';

/** Per unit. It takes any offer at or below the target, and never agrees above the maximum. */
export const TARGET_CENTS = 340;
export const MAX_CENTS = 390;

export const usdText = (cents: number) => `${(cents / 100).toFixed(2)} USD`;

export async function negotiate(
  buyer: Buyer,
  quoted: Session,
  say: (line: string) => void,
): Promise<Session> {
  let session = quoted;
  while (session.outcome === undefined && session.offer !== undefined) {
    const price = session.offer.unitPrice.amountCents;
    say(`offer ${usdText(price)} (round ${session.round})`);
    if (price <= TARGET_CENTS) session = await buyer.accept(session);
    else if (!session.offer.isFinal) {
      const bid = Math.min(MAX_CENTS, Math.round((TARGET_CENTS + price) / 2));
      say(`counter ${usdText(bid)}`);
      session = await buyer.counter(session, bid);
    } else if (price <= MAX_CENTS) session = await buyer.accept(session);
    else session = await buyer.reject(session);
  }
  return session;
}
