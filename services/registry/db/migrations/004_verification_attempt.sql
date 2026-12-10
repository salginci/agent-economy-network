-- Up Migration
-- T014: VerificationAttempt, operational then audit record (data-model.md §1.4; FR-020, FR-025,
-- C-009, C-014, D-018).
CREATE TABLE verification_attempt (
  attempt_id       uuid        PRIMARY KEY,
  agent_id         uuid        NOT NULL REFERENCES agent (agent_id),
  attempt_number   smallint    NULL CHECK (attempt_number BETWEEN 1 AND 5),
  challenge_id     uuid        NULL REFERENCES domain_challenge (challenge_id) ON DELETE SET NULL,
  checked_origin   text        NULL,
  status           text        NOT NULL
                     CHECK (status IN ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'ATTEMPT_ABANDONED')),
  result_code      text        NULL CHECK (result_code ~ '^[A-Z][A-Z0-9_]{1,63}$'),
  truth_label      text        NOT NULL
                     CHECK (truth_label IN ('LIVE', 'SIMULATED', 'EXPLORATORY', 'FUTURE')),
  queued_at        timestamptz NOT NULL DEFAULT now(),
  started_at       timestamptz NULL,
  finished_at      timestamptz NULL,
  lease_expires_at timestamptz NULL,

  -- A claimed attempt has a number and a start time; a queued one has neither.
  CONSTRAINT verification_attempt_claim_fields CHECK (
    (status = 'QUEUED' AND attempt_number IS NULL AND started_at IS NULL AND finished_at IS NULL)
    OR (status = 'RUNNING' AND attempt_number IS NOT NULL AND started_at IS NOT NULL
        AND finished_at IS NULL)
    OR (status IN ('SUCCEEDED', 'ATTEMPT_ABANDONED') AND attempt_number IS NOT NULL
        AND finished_at IS NOT NULL AND result_code IS NOT NULL)
    -- FAILED covers pre-claim failures (never counted, no number) and claimed failures.
    OR (status = 'FAILED' AND finished_at IS NOT NULL AND result_code IS NOT NULL)),
  CONSTRAINT verification_attempt_lease_only_running
    CHECK (lease_expires_at IS NULL OR status = 'RUNNING')
);

-- At most one QUEUED or RUNNING attempt per agent (FR-020).
CREATE UNIQUE INDEX verification_attempt_one_active_per_agent ON verification_attempt (agent_id)
  WHERE status IN ('QUEUED', 'RUNNING');
-- Worker claim order and lease reaping.
CREATE INDEX verification_attempt_queue_idx ON verification_attempt (queued_at)
  WHERE status = 'QUEUED';
CREATE INDEX verification_attempt_lease_idx ON verification_attempt (lease_expires_at)
  WHERE status = 'RUNNING';

-- Attempts are audit records and are never deleted, so the application role gets no DELETE.
GRANT SELECT, INSERT, UPDATE ON verification_attempt TO aen_registry_app;

-- Down Migration
REVOKE ALL ON verification_attempt FROM aen_registry_app;
DROP TABLE verification_attempt;
