// Event types and roles (data-model.md §1.5, §3). One source for the store CHECK constraints, the
// event writer and the timeline.

export const AGENT_ROLES = ['MARKET_AGENT', 'PERSONAL_AGENT'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** Every event in Feature 002 is LIVE (C-010, FR-025). */
export const TRUTH_LABELS = ['LIVE'] as const;
export type TruthLabel = (typeof TRUTH_LABELS)[number];

export const EVENT_TYPES = [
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
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** `'A', 'B'` for an SQL IN list (constants only; never user input). */
export function sqlList(values: readonly string[]): string {
  return values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ');
}
