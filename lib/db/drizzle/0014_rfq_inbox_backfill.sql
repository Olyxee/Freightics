-- Requires 0012_quotes.sql and 0013_rfq_inboxes.sql.
-- Preserve all previously assigned addresses. Provision only missing workspaces.
-- PostgreSQL 13+ supplies gen_random_uuid(); the UUID is allocated once per row.
WITH missing AS (
  SELECT b.id AS business_id, gen_random_uuid()::text AS inbox_id
  FROM businesses AS b
  WHERE NOT EXISTS (
    SELECT 1 FROM workspace_email_connections AS e WHERE e.business_id = b.id
  )
)
INSERT INTO workspace_email_connections (id, business_id, inbound_address)
SELECT inbox_id, business_id, inbox_id || '@inbound.freightics.olyxee.com'
FROM missing
ON CONFLICT (business_id) DO NOTHING;
