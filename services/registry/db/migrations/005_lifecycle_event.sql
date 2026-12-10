-- Up Migration
-- T015: LifecycleEvent, append-only audit record (data-model.md §1.5; FR-012, FR-025, C-014, D-018).
-- The columns are the complete allowlist. There is deliberately no free-form metadata column.
CREATE TABLE lifecycle_event (
  event_id       uuid        PRIMARY KEY,
  agent_id       uuid        NOT NULL REFERENCES agent (agent_id),
  event_type     text        NOT NULL CHECK (event_type IN (
                   'AGENT_REGISTERED', 'CHALLENGE_ISSUED', 'CHALLENGE_INVALIDATED',
                   'VERIFICATION_REQUESTED', 'VERIFICATION_STARTED', 'VERIFICATION_FAILED',
                   'AGENT_ACTIVATED', 'ORIGIN_CHANGED', 'AGENT_DEACTIVATED')),
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  actor_type     text        NOT NULL CHECK (actor_type IN ('OWNER', 'SYSTEM')),
  from_status    text        NULL
                   CHECK (from_status IN ('PENDING_VERIFICATION', 'ACTIVE', 'DEACTIVATED')),
  to_status      text        NULL
                   CHECK (to_status IN ('PENDING_VERIFICATION', 'ACTIVE', 'DEACTIVATED')),
  attempt_id     uuid        NULL,
  attempt_number smallint    NULL CHECK (attempt_number BETWEEN 1 AND 5),
  attempt_status text        NULL
                   CHECK (attempt_status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'ATTEMPT_ABANDONED')),
  result_code    text        NULL CHECK (result_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  truth_label    text        NOT NULL
                   CHECK (truth_label IN ('LIVE', 'SIMULATED', 'EXPLORATORY', 'FUTURE')),

  CONSTRAINT lifecycle_event_transition_pair
    CHECK ((from_status IS NULL) = (to_status IS NULL) OR event_type = 'AGENT_REGISTERED')
);

CREATE INDEX lifecycle_event_agent_idx ON lifecycle_event (agent_id, occurred_at);

-- Append-only: the application role may only insert and read (D-018).
GRANT SELECT, INSERT ON lifecycle_event TO aen_registry_app;

-- Down Migration
REVOKE ALL ON lifecycle_event FROM aen_registry_app;
DROP TABLE lifecycle_event;
