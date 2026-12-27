// SPDX-License-Identifier: Apache-2.0
// Deterministic negotiation rules (Feature 002 T022; FR-019, FR-020; C-013, C-015, I-1, R-13;
// data-model.md §4). Pure functions with no I/O, no clock and no randomness, shared by both agents.
// All prices are per-unit integer US cents. Each decision names the rule that produced it, for the
// DECISION event.

export class RuleError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'RuleError';
  }
}

export interface SellerPricing {
  readonly listPriceCents: number;
  readonly floorPriceCents: number;
}

export interface BuyerLimits {
  readonly targetCents: number;
  readonly maxCents: number;
}

export const MAX_BUYER_ROUNDS = 3;

export type BuyerRule =
  | 'BUYER_ACCEPT_QUOTE_AT_OR_BELOW_TARGET'
  | 'BUYER_COUNTER_AT_TARGET'
  | 'BUYER_ACCEPT_AT_OR_BELOW_MAX'
  | 'BUYER_COUNTER_HALFWAY'
  | 'BUYER_COUNTER_HALFWAY_CAPPED_AT_MAX'
  | 'BUYER_DECLINE_FINAL_ABOVE_MAX';

export type SellerRule =
  | 'SELLER_ACCEPT_AT_OR_ABOVE_FLOOR'
  | 'SELLER_COUNTER_HALFWAY'
  | 'SELLER_COUNTER_HALFWAY_RAISED_TO_FLOOR'
  | 'SELLER_FINAL_OFFER';

export type BuyerDecision =
  | { readonly action: 'ACCEPT'; readonly rule: BuyerRule }
  | {
      readonly action: 'COUNTER';
      readonly unitPriceCents: number;
      readonly round: number;
      readonly rule: BuyerRule;
    }
  | { readonly action: 'DECLINE'; readonly reason: 'ROUNDS_EXHAUSTED'; readonly rule: BuyerRule };

export type SellerDecision =
  | { readonly action: 'ACCEPT'; readonly rule: SellerRule }
  | {
      readonly action: 'COUNTER';
      readonly unitPriceCents: number;
      readonly isFinal: boolean;
      readonly rule: SellerRule;
    };

const isPositiveInt = (n: number): boolean => Number.isSafeInteger(n) && n > 0;

/** C-015: the round-0 quote is the current list price. */
export function initialQuoteUnitPrice(pricing: SellerPricing): number {
  if (!isPositiveInt(pricing.listPriceCents))
    throw new RuleError('The list price must be a positive integer');
  return pricing.listPriceCents;
}

export interface BuyerInput {
  /** The seller offer being evaluated. */
  readonly offerUnitCents: number;
  readonly isFinal: boolean;
  /** Counteroffers the buyer has already sent (0–3). */
  readonly roundsUsed: number;
  /** The buyer's previous counteroffer; null only before the first counteroffer. */
  readonly previousCounterCents: number | null;
  readonly limits: BuyerLimits;
}

export function buyerDecide(input: BuyerInput): BuyerDecision {
  const { offerUnitCents, isFinal, roundsUsed, previousCounterCents, limits } = input;
  if (
    !isPositiveInt(limits.targetCents) ||
    !isPositiveInt(limits.maxCents) ||
    limits.maxCents < limits.targetCents
  ) {
    throw new RuleError('Buyer limits must be positive integers with max at or above target');
  }
  if (!isPositiveInt(offerUnitCents)) throw new RuleError('The offer must be a positive integer');
  if (!Number.isInteger(roundsUsed) || roundsUsed < 0 || roundsUsed > MAX_BUYER_ROUNDS) {
    throw new RuleError('roundsUsed must be 0–3');
  }

  if (roundsUsed === 0) {
    // C-013: accept the quote only at or below target; otherwise counter at target (≤ max).
    if (offerUnitCents <= limits.targetCents)
      return { action: 'ACCEPT', rule: 'BUYER_ACCEPT_QUOTE_AT_OR_BELOW_TARGET' };
    return {
      action: 'COUNTER',
      unitPriceCents: Math.min(limits.targetCents, limits.maxCents),
      round: 1,
      rule: 'BUYER_COUNTER_AT_TARGET',
    };
  }

  if (previousCounterCents === null)
    throw new RuleError('A later round needs the previous counteroffer');
  if (offerUnitCents <= limits.maxCents)
    return { action: 'ACCEPT', rule: 'BUYER_ACCEPT_AT_OR_BELOW_MAX' };
  if (isFinal)
    return { action: 'DECLINE', reason: 'ROUNDS_EXHAUSTED', rule: 'BUYER_DECLINE_FINAL_ABOVE_MAX' };
  if (roundsUsed >= MAX_BUYER_ROUNDS) {
    throw new RuleError('After the third counteroffer the seller response must be final (I-1)');
  }
  // R-13: halfway between the previous counter and the offer, rounded down, capped at the maximum.
  const halfway = Math.floor((previousCounterCents + offerUnitCents) / 2);
  const capped = halfway > limits.maxCents;
  return {
    action: 'COUNTER',
    unitPriceCents: capped ? limits.maxCents : halfway,
    round: roundsUsed + 1,
    rule: capped ? 'BUYER_COUNTER_HALFWAY_CAPPED_AT_MAX' : 'BUYER_COUNTER_HALFWAY',
  };
}

export interface SellerInput {
  readonly counterUnitCents: number;
  /** The round of the buyer counteroffer (1–3). */
  readonly counterRound: number;
  /** The seller's offer being countered. */
  readonly previousOfferCents: number;
  /** The current floor price (catalog changes apply to new seller offers, I-2). */
  readonly floorPriceCents: number;
}

export function sellerRespond(input: SellerInput): SellerDecision {
  const { counterUnitCents, counterRound, previousOfferCents, floorPriceCents } = input;
  if (
    !isPositiveInt(counterUnitCents) ||
    !isPositiveInt(previousOfferCents) ||
    !isPositiveInt(floorPriceCents)
  ) {
    throw new RuleError('Prices must be positive integers');
  }
  if (!Number.isInteger(counterRound) || counterRound < 1 || counterRound > MAX_BUYER_ROUNDS) {
    throw new RuleError('Counteroffers are allowed in rounds 1–3 only');
  }
  if (counterUnitCents >= floorPriceCents)
    return { action: 'ACCEPT', rule: 'SELLER_ACCEPT_AT_OR_ABOVE_FLOOR' };
  // Halfway between the previous offer and the counter, rounded up, never below the floor.
  const halfway = Math.ceil((previousOfferCents + counterUnitCents) / 2);
  const raised = halfway < floorPriceCents;
  const isFinal = counterRound === MAX_BUYER_ROUNDS;
  return {
    action: 'COUNTER',
    unitPriceCents: raised ? floorPriceCents : halfway,
    isFinal,
    rule: isFinal
      ? 'SELLER_FINAL_OFFER'
      : raised
        ? 'SELLER_COUNTER_HALFWAY_RAISED_TO_FLOOR'
        : 'SELLER_COUNTER_HALFWAY',
  };
}

export type CounterCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: 'ROUND_LIMIT_EXCEEDED' | 'NEGOTIATION_CONTRACT_INVALID';
    };

/** I-1: counteroffers only in rounds 1–3, in sequence, and never after the seller's final offer. */
export function checkCounterAllowed(state: {
  roundsUsed: number;
  finalResponseSent: boolean;
  counterRound: number;
}): CounterCheck {
  if (
    state.finalResponseSent ||
    state.roundsUsed >= MAX_BUYER_ROUNDS ||
    state.counterRound > MAX_BUYER_ROUNDS
  ) {
    return { ok: false, reason: 'ROUND_LIMIT_EXCEEDED' };
  }
  if (state.counterRound !== state.roundsUsed + 1)
    return { ok: false, reason: 'NEGOTIATION_CONTRACT_INVALID' };
  return { ok: true };
}

export interface SimulationStep {
  readonly actor: 'SELLER' | 'BUYER';
  readonly action: 'OFFER' | 'COUNTER' | 'ACCEPT' | 'DECLINE';
  readonly round: number;
  readonly unitPriceCents?: number;
  readonly isFinal?: boolean;
  readonly reason?: string;
  readonly rule?: string;
}

export interface SimulationResult {
  readonly outcome: 'AGREED' | 'NO_AGREEMENT';
  readonly agreedUnitCents: number | null;
  readonly steps: readonly SimulationStep[];
}

/** Runs both sides' rules to completion with fixed prices (used by tests and determinism checks). */
export function simulateNegotiation(input: SellerPricing & BuyerLimits): SimulationResult {
  const steps: SimulationStep[] = [];
  let offer = initialQuoteUnitPrice(input);
  let isFinal = false;
  let roundsUsed = 0;
  let previousCounter: number | null = null;
  steps.push({ actor: 'SELLER', action: 'OFFER', round: 0, unitPriceCents: offer, isFinal: false });
  for (;;) {
    const b = buyerDecide({
      offerUnitCents: offer,
      isFinal,
      roundsUsed,
      previousCounterCents: previousCounter,
      limits: input,
    });
    if (b.action === 'ACCEPT') {
      steps.push({ actor: 'BUYER', action: 'ACCEPT', round: roundsUsed, rule: b.rule });
      return { outcome: 'AGREED', agreedUnitCents: offer, steps };
    }
    if (b.action === 'DECLINE') {
      steps.push({
        actor: 'BUYER',
        action: 'DECLINE',
        round: roundsUsed,
        reason: b.reason,
        rule: b.rule,
      });
      return { outcome: 'NO_AGREEMENT', agreedUnitCents: null, steps };
    }
    steps.push({
      actor: 'BUYER',
      action: 'COUNTER',
      round: b.round,
      unitPriceCents: b.unitPriceCents,
      rule: b.rule,
    });
    roundsUsed = b.round;
    previousCounter = b.unitPriceCents;
    const s = sellerRespond({
      counterUnitCents: b.unitPriceCents,
      counterRound: b.round,
      previousOfferCents: offer,
      floorPriceCents: input.floorPriceCents,
    });
    if (s.action === 'ACCEPT') {
      steps.push({ actor: 'SELLER', action: 'ACCEPT', round: b.round, rule: s.rule });
      return { outcome: 'AGREED', agreedUnitCents: b.unitPriceCents, steps };
    }
    offer = s.unitPriceCents;
    isFinal = s.isFinal;
    steps.push({
      actor: 'SELLER',
      action: 'OFFER',
      round: b.round,
      unitPriceCents: offer,
      isFinal,
      rule: s.rule,
    });
  }
}
