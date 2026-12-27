-- Up Migration
-- D-068: expired registration challenges are removed by the worker.
CREATE INDEX agent_key_challenge_expiry_idx ON agent_key_challenge (expires_at);
GRANT DELETE ON agent_key_challenge TO aen_registry_app;

-- Down Migration
REVOKE DELETE ON agent_key_challenge FROM aen_registry_app;
DROP INDEX agent_key_challenge_expiry_idx;
