// SPDX-License-Identifier: Apache-2.0
// Event types and roles (data-model.md §1.5, §3). One source for the store CHECK constraints, the
// event writer and the timeline.

export const AGENT_ROLES = ['MARKET_AGENT', 'PERSONAL_AGENT'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** Every event in Features 002 and 003 is LIVE (C-010, FR-025; Feature 003 FR-027). */
export const TRUTH_LABELS = ['LIVE'] as const;
export type TruthLabel = (typeof TRUTH_LABELS)[number];

/**
 * The Feature 002 event types, frozen. Store migration v1 is built from this list so the migration
 * history stays reproducible; migration v2 rebuilds the table with the full list (Feature 003 R-8).
 */
export const FEATURE_002_EVENT_TYPES = Object.freeze([
  'CATALOG_PRODUCT_UPSERTED',
  'CATALOG_PRODUCT_REMOVED',
  'BUYER_LIMIT_SET',
  'COUNTERPART_DISCOVERED',
  'NO_COUNTERPART_FOUND',
  'COUNTERPART_VALIDATED',
  'COUNTERPART_REJECTED',
  'ACTIVE_CHECK_PASSED',
  'ACTIVE_CHECK_FAILED',
  'TOKEN_OBTAINED',
  'TOKEN_REFUSED',
  'AUTH_ACCEPTED',
  'AUTH_REJECTED',
  'MESSAGE_SENT',
  'MESSAGE_RECEIVED',
  'DECISION',
  'NEGOTIATION_STATE_CHANGED',
  'OFFER_EXPIRED',
  'NEGOTIATION_FINISHED',
  'DUPLICATE_MESSAGE_REPLAYED',
] as const);

/** Feature 003 order event types (data-model.md §3). None says or implies paid, shipped or delivered. */
export const ORDER_EVENT_TYPES = Object.freeze([
  'ORDER_REQUESTED',
  'ORDER_REQUEST_UNCONFIRMED',
  'ORDER_CONFIRMED',
  'ORDER_REFUSED',
  'ORDER_REQUEST_FAILED',
  'ORDER_DISPUTED',
  'ORDER_STATUS_OBSERVED',
  'STOCK_CHECKED',
  'ORDER_PLACED',
  'STOCK_DECREMENTED',
  'ORDER_CANCELED',
  'STOCK_RESTORED',
  'ORDER_STATUS_REPORTED',
] as const);

export const EVENT_TYPES = [...FEATURE_002_EVENT_TYPES, ...ORDER_EVENT_TYPES] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** `'A', 'B'` for an SQL IN list (constants only; never user input). */
export function sqlList(values: readonly string[]): string {
  return values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ');
}
