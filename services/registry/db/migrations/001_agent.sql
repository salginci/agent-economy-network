-- Up Migration
-- T011: Agent (data-model.md §1.1; FR-001, FR-015, FR-019, D-010, D-016).
-- Also creates the application role used by the Registry at runtime. It is NOLOGIN: deployments
-- grant it to their own login role. Each migration grants only the privileges its table needs.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aen_registry_app') THEN
    CREATE ROLE aen_registry_app NOLOGIN;
  END IF;
END
$$;

CREATE TABLE agent (
  agent_id              uuid        PRIMARY KEY,
  owner_issuer          text        NOT NULL CHECK (length(owner_issuer) BETWEEN 1 AND 2048),
  owner_subject         text        NOT NULL CHECK (length(owner_subject) BETWEEN 1 AND 1024),
  canonical_origin      text        NOT NULL CHECK (length(canonical_origin) BETWEEN 1 AND 300),
  origin_kind           text        NULL CHECK (origin_kind IN ('PRODUCTION', 'LOCAL_DEV')),
  agent_card_url        text        NULL,
  status                text        NOT NULL
                          CHECK (status IN ('PENDING_VERIFICATION', 'ACTIVE', 'DEACTIVATED')),
  current_challenge_id  uuid        NULL,
  card_snapshot         jsonb       NULL,
  card_digest           text        NULL,
  a2a_protocol_version  text        NULL,
  ownership_truth_label text        NULL CHECK (ownership_truth_label IN ('LIVE', 'SIMULATED')),
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NULL DEFAULT now(),
  activated_at          timestamptz NULL,
  last_verified_at      timestamptz NULL,
  deactivated_at        timestamptz NULL,

  -- deactivated_at is set exactly when the agent is DEACTIVATED.
  CONSTRAINT agent_deactivated_at_matches_status
    CHECK ((status = 'DEACTIVATED') = (deactivated_at IS NOT NULL)),
  -- Tombstone (C-012): only agent_id, owner, last origin, status, created_at and deactivated_at
  -- survive deactivation. This includes the data-model check on card_snapshot and
  -- current_challenge_id, extended to every column the tombstone rule nulls.
  CONSTRAINT agent_tombstone_minimal
    CHECK (status <> 'DEACTIVATED' OR (
      card_snapshot IS NULL AND current_challenge_id IS NULL AND origin_kind IS NULL
      AND agent_card_url IS NULL AND card_digest IS NULL AND a2a_protocol_version IS NULL
      AND ownership_truth_label IS NULL AND updated_at IS NULL AND activated_at IS NULL
      AND last_verified_at IS NULL)),
  -- Non-deactivated agents always carry their operational fields.
  CONSTRAINT agent_live_fields_present
    CHECK (status = 'DEACTIVATED' OR (
      origin_kind IS NOT NULL AND agent_card_url IS NOT NULL AND updated_at IS NOT NULL)),
  -- An ACTIVE agent has a validated card and a recorded ownership proof.
  CONSTRAINT agent_active_has_card
    CHECK (status <> 'ACTIVE' OR (
      card_snapshot IS NOT NULL AND card_digest IS NOT NULL AND a2a_protocol_version IS NOT NULL
      AND ownership_truth_label IS NOT NULL AND activated_at IS NOT NULL
      AND last_verified_at IS NOT NULL))
);

-- At most one ACTIVE agent per canonical origin (FR-019). Tombstones never hold an origin.
CREATE UNIQUE INDEX agent_active_origin_unique ON agent (canonical_origin) WHERE status = 'ACTIVE';
-- Owner listing (keyset on agent_id within an owner).
CREATE INDEX agent_owner_idx ON agent (owner_issuer, owner_subject, agent_id);
-- Discovery keyset scans over ACTIVE agents.
CREATE INDEX agent_active_keyset_idx ON agent (agent_id) WHERE status = 'ACTIVE';

-- Agents are never deleted (tombstones), so the application role gets no DELETE.
GRANT SELECT, INSERT, UPDATE ON agent TO aen_registry_app;

-- Down Migration
REVOKE ALL ON agent FROM aen_registry_app;
DROP TABLE agent;
-- The cluster-wide role aen_registry_app is intentionally left in place.
