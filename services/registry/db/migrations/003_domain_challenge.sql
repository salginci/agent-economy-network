-- Up Migration
-- T013: DomainChallenge (data-model.md §1.3; FR-016, FR-020, C-009, C-012, C-013).
CREATE TABLE domain_challenge (
  challenge_id        uuid        PRIMARY KEY,
  agent_id            uuid        NOT NULL REFERENCES agent (agent_id),
  bound_origin        text        NOT NULL,
  dns_record_name     text        NOT NULL CHECK (length(dns_record_name) BETWEEN 1 AND 253),
  value_hash          bytea       NOT NULL CHECK (octet_length(value_hash) = 32),
  issued_at           timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  attempts_started    smallint    NOT NULL DEFAULT 0
                        CONSTRAINT domain_challenge_attempts_range
                        CHECK (attempts_started BETWEEN 0 AND 5),
  -- EXPIRED is derived from expires_at by the API and is never persisted.
  state               text        NOT NULL DEFAULT 'OPEN'
                        CHECK (state IN ('OPEN', 'CONSUMED', 'INVALIDATED')),
  -- Deactivation deletes challenge rows, so there is no deactivation reason.
  invalidation_reason text        NULL
                        CHECK (invalidation_reason IN ('SUPERSEDED', 'ORIGIN_CHANGED', 'EXPIRED')),
  consumed_at         timestamptz NULL,
  invalidated_at      timestamptz NULL,
  truth_label         text        NOT NULL CHECK (truth_label IN ('LIVE', 'SIMULATED')),

  CONSTRAINT domain_challenge_expiry_after_issue CHECK (expires_at > issued_at),
  CONSTRAINT domain_challenge_state_fields CHECK (
    (state = 'OPEN' AND consumed_at IS NULL AND invalidated_at IS NULL AND invalidation_reason IS NULL)
    OR (state = 'CONSUMED' AND consumed_at IS NOT NULL AND invalidated_at IS NULL
        AND invalidation_reason IS NULL)
    OR (state = 'INVALIDATED' AND invalidated_at IS NOT NULL AND invalidation_reason IS NOT NULL
        AND consumed_at IS NULL))
);

-- At most one OPEN challenge per agent.
CREATE UNIQUE INDEX domain_challenge_one_open_per_agent ON domain_challenge (agent_id)
  WHERE state = 'OPEN';

-- Agent.current_challenge_id references the agent's newest challenge. Deactivation nulls it before
-- deleting the agent's challenges; SET NULL is a safety net.
ALTER TABLE agent
  ADD CONSTRAINT agent_current_challenge_fk FOREIGN KEY (current_challenge_id)
  REFERENCES domain_challenge (challenge_id) ON DELETE SET NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON domain_challenge TO aen_registry_app;

-- Down Migration
ALTER TABLE agent DROP CONSTRAINT agent_current_challenge_fk;
REVOKE ALL ON domain_challenge FROM aen_registry_app;
DROP TABLE domain_challenge;
