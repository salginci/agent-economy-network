-- Up Migration
-- T017: RateLimitBucket fixed windows (data-model.md §1.8; FR-020, R-11, D-017).
-- scope_key stores a policy name plus a SHA-256 of the subject, never raw IPs or principals.
CREATE TABLE rate_limit_bucket (
  scope_key    text        NOT NULL CHECK (length(scope_key) BETWEEN 1 AND 200),
  window_start timestamptz NOT NULL,
  count        integer     NOT NULL CHECK (count >= 0),
  PRIMARY KEY (scope_key, window_start)
);

CREATE INDEX rate_limit_bucket_window_idx ON rate_limit_bucket (window_start);

GRANT SELECT, INSERT, UPDATE, DELETE ON rate_limit_bucket TO aen_registry_app;

-- Down Migration
REVOKE ALL ON rate_limit_bucket FROM aen_registry_app;
DROP TABLE rate_limit_bucket;
