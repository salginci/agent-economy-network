// Personal Agent store schema (Feature 002 T016; data-model.md §2; FR-016, FR-021, FR-024).
import { sqlList } from '../../shared/eventTypes.js';
import {
  FINAL_OUTCOMES,
  OFFER_TABLE_SQL,
  TASK_STATES,
  agentEventTableSql,
} from '../../shared/store/agentEventTable.js';
import type { Migration } from '../../shared/store/sqlite.js';

const OPEN_STATES = ['QUOTE_REQUESTED', 'OFFERED', 'COUNTERED'] as const;

const V1 = `
CREATE TABLE buyer_limit (
  product_id TEXT PRIMARY KEY
    CHECK (length(product_id) BETWEEN 1 AND 64 AND product_id NOT GLOB '*[^A-Za-z0-9._-]*'),
  currency TEXT NOT NULL CHECK (currency = 'USD'),
  target_price_cents INTEGER NOT NULL CHECK (target_price_cents > 0),
  max_price_cents INTEGER NOT NULL CHECK (max_price_cents >= target_price_cents),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE negotiation (
  negotiation_id TEXT PRIMARY KEY,
  seller_agent_id TEXT NOT NULL,
  endpoint_url TEXT NOT NULL,
  seller_ownership_truth_label TEXT NOT NULL,
  task_id TEXT UNIQUE,
  context_id TEXT,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  state TEXT NOT NULL CHECK (state IN (${sqlList([...OPEN_STATES, ...FINAL_OUTCOMES])})),
  task_state TEXT CHECK (task_state IS NULL OR task_state IN (${sqlList(TASK_STATES)})),
  buyer_rounds_used INTEGER NOT NULL DEFAULT 0 CHECK (buyer_rounds_used BETWEEN 0 AND 3),
  final_response_sent INTEGER NOT NULL DEFAULT 0 CHECK (final_response_sent IN (0, 1)),
  current_offer_id TEXT,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN (${sqlList(FINAL_OUTCOMES)})),
  outcome_reason TEXT,
  agreed_unit_price_cents INTEGER,
  agreed_total_cents INTEGER,
  outcome_observed_by TEXT CHECK (outcome_observed_by IS NULL OR outcome_observed_by IN ('BOTH', 'BUYER_ONLY')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((state IN (${sqlList(OPEN_STATES)}) AND outcome IS NULL AND outcome_observed_by IS NULL)
      OR (state NOT IN (${sqlList(OPEN_STATES)}) AND outcome = state AND outcome_observed_by IS NOT NULL)),
  CHECK ((outcome IS 'AGREED') = (agreed_unit_price_cents IS NOT NULL AND agreed_total_cents IS NOT NULL))
) STRICT;
CREATE TRIGGER negotiation_final_is_final BEFORE UPDATE ON negotiation
WHEN OLD.state NOT IN (${sqlList(OPEN_STATES)})
BEGIN SELECT RAISE(ABORT, 'a final negotiation cannot change'); END;
CREATE TRIGGER negotiation_no_delete BEFORE DELETE ON negotiation
BEGIN SELECT RAISE(ABORT, 'negotiations are never deleted'); END;

${OFFER_TABLE_SQL}

CREATE TABLE outbound_message (
  message_id TEXT PRIMARY KEY,
  negotiation_id TEXT NOT NULL REFERENCES negotiation (negotiation_id),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  response_json TEXT CHECK (response_json IS NULL OR json_valid(response_json)),
  created_at TEXT NOT NULL
) STRICT;
CREATE TRIGGER outbound_message_payload_fixed BEFORE UPDATE ON outbound_message
WHEN NEW.payload_json IS NOT OLD.payload_json OR NEW.message_id IS NOT OLD.message_id
  OR NEW.negotiation_id IS NOT OLD.negotiation_id OR OLD.response_json IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'an outbound message is sent once; only its first response is recorded'); END;
CREATE TRIGGER outbound_message_no_delete BEFORE DELETE ON outbound_message
BEGIN SELECT RAISE(ABORT, 'outbound messages are never deleted'); END;

${agentEventTableSql('PERSONAL_AGENT')}
`;

export const PERSONAL_MIGRATIONS: readonly Migration[] = [
  { version: 1, description: 'Personal Agent schema v1 (Feature 002)', sql: V1 },
];
