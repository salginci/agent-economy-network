// Append-only agent_event table (data-model.md §1.5 and §2.5; FR-024, FR-025). Shared by both
// agents' schemas, with the agent role fixed per store.
import { EVENT_TYPES, TRUTH_LABELS, sqlList, type AgentRole } from '../eventTypes.js';

export function agentEventTableSql(role: AgentRole): string {
  return `
CREATE TABLE agent_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  occurred_at TEXT NOT NULL,
  agent_role TEXT NOT NULL CHECK (agent_role = '${role}'),
  agent_id TEXT NOT NULL,
  negotiation_id TEXT,
  message_id TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN (${sqlList(EVENT_TYPES)})),
  truth_label TEXT NOT NULL CHECK (truth_label IN (${sqlList(TRUTH_LABELS)})),
  summary_json TEXT NOT NULL CHECK (json_valid(summary_json))
);
CREATE INDEX agent_event_negotiation ON agent_event (negotiation_id, seq);
CREATE TRIGGER agent_event_no_update BEFORE UPDATE ON agent_event
BEGIN SELECT RAISE(ABORT, 'agent_event is append-only'); END;
CREATE TRIGGER agent_event_no_delete BEFORE DELETE ON agent_event
BEGIN SELECT RAISE(ABORT, 'agent_event is append-only'); END;
`;
}

/** Immutable offer table (data-model.md §1.3, §2.3; FR-017, FR-027a), shared by both agents. */
export const OFFER_TABLE_SQL = `
CREATE TABLE offer (
  negotiation_id TEXT NOT NULL REFERENCES negotiation (negotiation_id),
  offer_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('OFFER', 'COUNTER_OFFER')),
  round INTEGER NOT NULL CHECK (round BETWEEN 0 AND 3),
  in_response_to TEXT,
  is_final INTEGER NOT NULL DEFAULT 0 CHECK (is_final IN (0, 1)),
  product_id TEXT NOT NULL,
  product_name TEXT NOT NULL CHECK (length(product_name) BETWEEN 1 AND 200),
  unit TEXT NOT NULL CHECK (length(unit) BETWEEN 1 AND 32),
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents > 0),
  total_cents INTEGER NOT NULL CHECK (total_cents = unit_price_cents * quantity),
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (negotiation_id, offer_id),
  CHECK (kind = 'OFFER' OR round >= 1),
  CHECK (is_final = 0 OR (kind = 'OFFER' AND round = 3))
) STRICT;
CREATE TRIGGER offer_no_update BEFORE UPDATE ON offer
BEGIN SELECT RAISE(ABORT, 'offer rows are immutable'); END;
CREATE TRIGGER offer_no_delete BEFORE DELETE ON offer
BEGIN SELECT RAISE(ABORT, 'offer rows are immutable'); END;
`;

export const FINAL_OUTCOMES = [
  'AGREED',
  'REJECTED',
  'NO_AGREEMENT',
  'EXPIRED',
  'CANCELED',
  'FAILED',
] as const;
export type FinalOutcome = (typeof FINAL_OUTCOMES)[number];

export const TASK_STATES = [
  'TASK_STATE_INPUT_REQUIRED',
  'TASK_STATE_COMPLETED',
  'TASK_STATE_REJECTED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_FAILED',
] as const;
export type UsedTaskState = (typeof TASK_STATES)[number];
