-- Up Migration
-- T016: IdempotencyRecord and IdempotencyReplaySecret (data-model.md §1.6, §1.7; FR-014, D-017).
CREATE TABLE idempotency_record (
  owner_issuer    text        NOT NULL,
  owner_subject   text        NOT NULL,
  operation       text        NOT NULL CHECK (operation ~ '^[a-z][a-z0-9_]{1,63}$'),
  idempotency_key text        NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  agent_id        uuid        NULL REFERENCES agent (agent_id),
  request_digest  bytea       NOT NULL CHECK (octet_length(request_digest) = 32),
  response_status integer     NOT NULL CHECK (response_status BETWEEN 100 AND 599),
  response_body   jsonb       NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  PRIMARY KEY (owner_issuer, owner_subject, operation, idempotency_key),
  CONSTRAINT idempotency_record_expiry CHECK (expires_at > created_at)
);

CREATE INDEX idempotency_record_expiry_idx ON idempotency_record (expires_at);

-- Holds the only copy of a challenge value, encrypted, for exact idempotent replay (D-017).
CREATE TABLE idempotency_replay_secret (
  owner_issuer    text        NOT NULL,
  owner_subject   text        NOT NULL,
  operation       text        NOT NULL,
  idempotency_key text        NOT NULL,
  agent_id        uuid        NOT NULL REFERENCES agent (agent_id),
  ciphertext      bytea       NOT NULL CHECK (octet_length(ciphertext) > 16),
  nonce           bytea       NOT NULL CHECK (octet_length(nonce) = 12),
  key_id          text        NOT NULL CHECK (length(key_id) BETWEEN 1 AND 64),
  expires_at      timestamptz NOT NULL,
  PRIMARY KEY (owner_issuer, owner_subject, operation, idempotency_key),
  FOREIGN KEY (owner_issuer, owner_subject, operation, idempotency_key)
    REFERENCES idempotency_record (owner_issuer, owner_subject, operation, idempotency_key)
    ON DELETE CASCADE
);

CREATE INDEX idempotency_replay_secret_agent_idx ON idempotency_replay_secret (agent_id);
CREATE INDEX idempotency_replay_secret_expiry_idx ON idempotency_replay_secret (expires_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_record TO aen_registry_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON idempotency_replay_secret TO aen_registry_app;

-- Down Migration
REVOKE ALL ON idempotency_replay_secret FROM aen_registry_app;
REVOKE ALL ON idempotency_record FROM aen_registry_app;
DROP TABLE idempotency_replay_secret;
DROP TABLE idempotency_record;
