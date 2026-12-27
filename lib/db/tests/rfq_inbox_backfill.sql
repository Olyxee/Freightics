-- Run using psql -v ON_ERROR_STOP=1 -f lib/db/tests/rfq_inbox_backfill.sql
-- against a disposable PostgreSQL 13+ database. All fixtures are temporary.
BEGIN;
CREATE TEMP TABLE businesses (id text PRIMARY KEY);
CREATE TEMP TABLE workspace_email_connections (
  id text PRIMARY KEY,
  business_id text NOT NULL REFERENCES businesses(id),
  inbound_address text NOT NULL UNIQUE
);
\ir ../drizzle/0013_rfq_inboxes.sql
INSERT INTO businesses VALUES ('existing'), ('missing-a'), ('missing-b');
INSERT INTO workspace_email_connections VALUES ('existing-inbox', 'existing', 'existing-inbox@inbound.freightics.olyxee.com');

\ir ../drizzle/0014_rfq_inbox_backfill.sql
CREATE TEMP TABLE expected_inboxes AS SELECT * FROM workspace_email_connections;
\ir ../drizzle/0014_rfq_inbox_backfill.sql

DO $$
BEGIN
  IF (SELECT count(*) FROM workspace_email_connections) <> 3 THEN
    RAISE EXCEPTION 'Expected exactly one inbox per workspace';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM workspace_email_connections
      WHERE business_id = 'existing' AND id = 'existing-inbox'
        AND inbound_address = 'existing-inbox@inbound.freightics.olyxee.com') THEN
    RAISE EXCEPTION 'Existing inbox was changed';
  END IF;
  IF EXISTS (SELECT 1 FROM workspace_email_connections WHERE business_id LIKE 'missing-%'
      AND (id !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        OR inbound_address <> id || '@inbound.freightics.olyxee.com')) THEN
    RAISE EXCEPTION 'Invalid generated address';
  END IF;
  IF EXISTS (SELECT * FROM expected_inboxes EXCEPT SELECT * FROM workspace_email_connections)
      OR EXISTS (SELECT * FROM workspace_email_connections EXCEPT SELECT * FROM expected_inboxes) THEN
    RAISE EXCEPTION 'Backfill is not idempotent';
  END IF;
  BEGIN
    INSERT INTO workspace_email_connections VALUES ('duplicate', 'missing-a', 'duplicate@inbound.freightics.olyxee.com');
    RAISE EXCEPTION 'Duplicate workspace inbox was accepted';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;
END $$;
ROLLBACK;
