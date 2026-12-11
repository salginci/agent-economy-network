// Market Agent store schema (Feature 002 T015; data-model.md §1; FR-015, FR-017, FR-021, FR-024,
// FR-027a). No seed rows: the catalog is created only by the owner (C-011, FR-015).
import { sqlList } from '../../shared/eventTypes.js';
import {
  FINAL_OUTCOMES,
  OFFER_TABLE_SQL,
  TASK_STATES,
  agentEventTableSql,
} from '../../shared/store/agentEventTable.js';
import type { Migration } from '../../shared/store/sqlite.js';

const V1 = `
CREATE TABLE catalog_product (
  product_id TEXT PRIMARY KEY
    CHECK (length(product_id) BETWEEN 1 AND 64 AND product_id NOT GLOB '*[^A-Za-z0-9._-]*'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  unit TEXT NOT NULL CHECK (length(unit) BETWEEN 1 AND 32),
  currency TEXT NOT NULL CHECK (currency = 'USD'),
  list_price_cents INTEGER NOT NULL CHECK (list_price_cents > 0 AND list_price_cents <= 100000000),
  floor_price_cents INTEGER NOT NULL CHECK (floor_price_cents > 0 AND floor_price_cents <= list_price_cents),
  stock_quantity INTEGER NOT NULL CHECK (stock_quantity >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  removed_at TEXT
) STRICT;
CREATE TRIGGER catalog_product_no_delete BEFORE DELETE ON catalog_product
BEGIN SELECT RAISE(ABORT, 'catalog products are soft-deleted (removed_at)'); END;

CREATE TABLE negotiation (
  negotiation_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE,
  context_id TEXT NOT NULL,
  buyer_agent_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  state TEXT NOT NULL CHECK (state IN ('OFFERED', ${sqlList(FINAL_OUTCOMES)})),
  task_state TEXT NOT NULL CHECK (task_state IN (${sqlList(TASK_STATES)})),
  buyer_rounds_used INTEGER NOT NULL DEFAULT 0 CHECK (buyer_rounds_used BETWEEN 0 AND 3),
  final_response_sent INTEGER NOT NULL DEFAULT 0 CHECK (final_response_sent IN (0, 1)),
  current_offer_id TEXT,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN (${sqlList(FINAL_OUTCOMES)})),
  outcome_reason TEXT,
  agreed_unit_price_cents INTEGER,
  agreed_total_cents INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (buyer_agent_id, negotiation_id),
  CHECK ((state = 'OFFERED' AND outcome IS NULL) OR (state <> 'OFFERED' AND outcome = state)),
  CHECK ((outcome IS 'AGREED') = (agreed_unit_price_cents IS NOT NULL AND agreed_total_cents IS NOT NULL))
) STRICT;
CREATE TRIGGER negotiation_final_is_final BEFORE UPDATE ON negotiation
WHEN OLD.state <> 'OFFERED'
BEGIN SELECT RAISE(ABORT, 'a final negotiation cannot change'); END;
CREATE TRIGGER negotiation_identity_fixed BEFORE UPDATE ON negotiation
WHEN NEW.negotiation_id IS NOT OLD.negotiation_id OR NEW.task_id IS NOT OLD.task_id
  OR NEW.context_id IS NOT OLD.context_id OR NEW.buyer_agent_id IS NOT OLD.buyer_agent_id
  OR NEW.product_id IS NOT OLD.product_id OR NEW.quantity IS NOT OLD.quantity
BEGIN SELECT RAISE(ABORT, 'negotiation identity fields are immutable'); END;
CREATE TRIGGER negotiation_no_delete BEFORE DELETE ON negotiation
BEGIN SELECT RAISE(ABORT, 'negotiations are never deleted'); END;
CREATE INDEX negotiation_outstanding ON negotiation (state) WHERE state = 'OFFERED';

${OFFER_TABLE_SQL}

CREATE TABLE processed_message (
  caller_agent_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (caller_agent_id, message_id)
) STRICT;
CREATE TRIGGER processed_message_no_update BEFORE UPDATE ON processed_message
BEGIN SELECT RAISE(ABORT, 'processed messages are immutable'); END;
CREATE TRIGGER processed_message_no_delete BEFORE DELETE ON processed_message
BEGIN SELECT RAISE(ABORT, 'processed messages are immutable'); END;

${agentEventTableSql('MARKET_AGENT')}
`;

export const MARKET_MIGRATIONS: readonly Migration[] = [
  { version: 1, description: 'Market Agent schema v1 (Feature 002)', sql: V1 },
];
