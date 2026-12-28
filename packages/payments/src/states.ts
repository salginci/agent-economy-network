// SPDX-License-Identifier: Apache-2.0
// The payment states and the only transitions between them (data-model.md). No transition leads to a new
// authorization.
export type PaymentState =
  | 'REQUIRED'
  | 'REFUSED'
  | 'AUTHORIZED'
  | 'SUBMITTED'
  | 'UNKNOWN'
  | 'FAILED'
  | 'SETTLED'
  | 'EXPIRED';

export type Role = 'buyer' | 'seller';

const COMMON: Record<PaymentState, readonly PaymentState[]> = {
  REQUIRED: [],
  REFUSED: [],
  AUTHORIZED: [],
  SUBMITTED: ['UNKNOWN', 'FAILED', 'SETTLED', 'EXPIRED'],
  UNKNOWN: ['FAILED', 'SETTLED', 'EXPIRED'],
  FAILED: ['SUBMITTED', 'SETTLED', 'EXPIRED'],
  SETTLED: [],
  EXPIRED: [],
};

const TRANSITIONS: Record<Role, Record<PaymentState, readonly PaymentState[]>> = {
  buyer: {
    ...COMMON,
    REQUIRED: ['REFUSED', 'AUTHORIZED'],
    REFUSED: ['REQUIRED'],
    AUTHORIZED: ['SUBMITTED', 'EXPIRED'],
  },
  seller: { ...COMMON, REQUIRED: ['SUBMITTED'] },
};

export const canTransition = (role: Role, from: PaymentState, to: PaymentState): boolean =>
  TRANSITIONS[role][from].includes(to);

/** A buyer's amount counts against the daily limit in these states (and when recently settled). */
export const OUTSTANDING: readonly PaymentState[] = [
  'AUTHORIZED',
  'SUBMITTED',
  'UNKNOWN',
  'FAILED',
];
export const FINAL: readonly PaymentState[] = ['SETTLED', 'EXPIRED'];
