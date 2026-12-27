-- Up Migration
-- Agent signing keys (D-054, D-060-A, D-064). History is permanent: rows are never deleted, a REVOKED
-- key never becomes ACTIVE again and a public key is never registered twice.
CREATE TABLE agent_signing_key (
  key_id            uuid        PRIMARY KEY,
  agent_id          uuid        NOT NULL REFERENCES agent (agent_id),
  algorithm         text        NOT NULL CHECK (algorithm = 'ecdsa-p256-sha256'),
  public_key_jwk    jsonb       NOT NULL,
  thumbprint        text        NOT NULL UNIQUE CHECK (length(thumbprint) = 43),
  status            text        NOT NULL CHECK (status IN ('ACTIVE', 'REVOKED')),
  created_at        timestamptz NOT NULL,
  revoked_at        timestamptz NULL,
  revocation_reason text        NULL CHECK (revocation_reason IN ('ROTATED', 'RECOVERED', 'OWNER_REVOKED', 'AGENT_DEACTIVATED')),
  CHECK ((status = 'REVOKED') = (revoked_at IS NOT NULL AND revocation_reason IS NOT NULL))
);

CREATE UNIQUE INDEX agent_signing_key_one_active ON agent_signing_key (agent_id) WHERE status = 'ACTIVE';
CREATE INDEX agent_signing_key_agent_idx ON agent_signing_key (agent_id);

CREATE FUNCTION agent_signing_key_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'signing-key history is permanent';
  END IF;
  IF OLD.status = 'REVOKED' OR NEW.key_id <> OLD.key_id OR NEW.agent_id <> OLD.agent_id
     OR NEW.thumbprint <> OLD.thumbprint OR NEW.public_key_jwk <> OLD.public_key_jwk THEN
    RAISE EXCEPTION 'signing keys are immutable except for revocation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER agent_signing_key_guard BEFORE UPDATE OR DELETE ON agent_signing_key
  FOR EACH ROW EXECUTE FUNCTION agent_signing_key_guard();

-- Single-use registration challenges. Only a hash of the challenge value is stored.
CREATE TABLE agent_key_challenge (
  challenge_id     uuid        PRIMARY KEY,
  owner_issuer     text        NOT NULL,
  owner_subject    text        NOT NULL,
  canonical_origin text        NOT NULL,
  thumbprint       text        NOT NULL,
  challenge_hash   bytea       NOT NULL CHECK (length(challenge_hash) = 32),
  expires_at       timestamptz NOT NULL,
  consumed_at      timestamptz NULL,
  created_at       timestamptz NOT NULL
);

CREATE INDEX agent_key_challenge_owner_idx ON agent_key_challenge (owner_issuer, owner_subject, expires_at);

CREATE TABLE agent_signing_key_event (
  event_id    bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  agent_id    uuid        NOT NULL REFERENCES agent (agent_id),
  key_id      uuid        NOT NULL REFERENCES agent_signing_key (key_id),
  event_type  text        NOT NULL CHECK (event_type IN ('KEY_REGISTERED', 'KEY_REVOKED')),
  thumbprint  text        NOT NULL,
  actor_type  text        NOT NULL CHECK (actor_type = 'OWNER'),
  occurred_at timestamptz NOT NULL
);

GRANT SELECT, INSERT, UPDATE ON agent_signing_key TO aen_registry_app;
GRANT SELECT, INSERT, UPDATE ON agent_key_challenge TO aen_registry_app;
GRANT SELECT, INSERT ON agent_signing_key_event TO aen_registry_app;

-- Down Migration
DROP TABLE agent_signing_key_event;
DROP TABLE agent_key_challenge;
DROP TABLE agent_signing_key;
DROP FUNCTION agent_signing_key_guard();
