-- Up Migration
-- D-069: the worker removes replaced domain challenges. The second index serves the ON DELETE SET NULL
-- of the attempts that referred to them.
CREATE INDEX domain_challenge_replaced_idx ON domain_challenge (invalidated_at)
  WHERE state = 'INVALIDATED';
CREATE INDEX verification_attempt_challenge_idx ON verification_attempt (challenge_id);

-- Down Migration
DROP INDEX verification_attempt_challenge_idx;
DROP INDEX domain_challenge_replaced_idx;
