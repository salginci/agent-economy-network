-- Up Migration
-- Smoke-test fixture only (T002/T005). Not part of the Registry schema.
CREATE TABLE smoke_check (
  id integer PRIMARY KEY,
  note text NOT NULL
);

-- Down Migration
DROP TABLE smoke_check;
