// SPDX-License-Identifier: Apache-2.0
// The owner's limits and this demo's bargaining rules (data-model.md). Plain code: nothing a counterpart
// sends can change a limit.
import type { ForSaleItem, WantedItem } from './items.js';

export const usdText = (cents: number): string => `${(cents / 100).toFixed(2)} USD`;

export const buyerMayPay = (item: WantedItem, unitCents: number): boolean =>
  unitCents <= item.maxCents;

export const sellerMayAccept = (item: ForSaleItem, unitCents: number): boolean =>
  unitCents >= item.floorCents;

export type BuyerStep =
  | { readonly action: 'accept' }
  | { readonly action: 'counter'; readonly cents: number }
  | { readonly action: 'decline' };

/** What to answer an offer with. */
export function buyerStep(item: WantedItem, offerCents: number, isFinal: boolean): BuyerStep {
  if (offerCents <= item.targetCents) return { action: 'accept' };
  if (!isFinal) {
    const midpoint = Math.floor((item.targetCents + offerCents) / 2);
    return { action: 'counter', cents: Math.min(item.maxCents, midpoint) };
  }
  return { action: buyerMayPay(item, offerCents) ? 'accept' : 'decline' };
}

/** A counteroffer this close to the open offer is taken. */
export const SELLER_STEP_CENTS = 1000;

export type SellerStep =
  | { readonly action: 'agree'; readonly cents: number }
  | { readonly action: 'offer'; readonly cents: number };

/** What to answer a counteroffer with. Neither answer is ever below the floor. */
export function sellerStep(item: ForSaleItem, openCents: number, askedCents: number): SellerStep {
  if (sellerMayAccept(item, askedCents) && openCents - askedCents <= SELLER_STEP_CENTS)
    return { action: 'agree', cents: askedCents };
  const midpoint = Math.ceil((openCents + askedCents) / 2);
  return { action: 'offer', cents: Math.max(item.floorCents, midpoint) };
}
