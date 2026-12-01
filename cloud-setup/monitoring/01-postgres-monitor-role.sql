-- Idempotent PostgreSQL 17 monitoring role and schema bootstrap.
-- Execute via:
--   FESTIVAL_MONITOR_PASSWORD="..." psql -v ON_ERROR_STOP=1 -f 01-postgres-monitor-role.sql
--
-- Security & isolation notes:
-- - `festival_monitor` receives zero SELECT grants on any `orgs.*` table.
-- - Operational counts are exposed exclusively through a SECURITY DEFINER
--   function in the dedicated `monitoring` schema, keeping `monitoring`
--   isolated from `--schema=orgs` schema parity checks.
-- - Table, column, and status/state values align with ground-truth definitions
--   in `database/postgres17-schema.sql`.

\set monitor_password ''
\getenv monitor_password FESTIVAL_MONITOR_PASSWORD

BEGIN;

SELECT set_config('festival.monitor_password', :'monitor_password', true) IS NOT NULL AS monitor_password_loaded;

DO $$
DECLARE
  v_password text := current_setting('festival.monitor_password', true);
BEGIN
  IF v_password IS NULL OR length(trim(v_password)) = 0 THEN
    RAISE EXCEPTION 'FESTIVAL_MONITOR_PASSWORD environment variable must be set and non-empty';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'festival_monitor') THEN
    EXECUTE format(
      'CREATE ROLE festival_monitor WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
      v_password
    );
  ELSE
    EXECUTE format(
      'ALTER ROLE festival_monitor WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L',
      v_password
    );
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO festival_monitor', current_database());
END
$$;

GRANT pg_monitor TO festival_monitor;

CREATE SCHEMA IF NOT EXISTS monitoring;
REVOKE ALL ON SCHEMA monitoring FROM PUBLIC;
GRANT USAGE ON SCHEMA monitoring TO festival_monitor;

CREATE OR REPLACE FUNCTION monitoring.operational_counts()
RETURNS TABLE (
  applied_migrations integer,
  failed_shopify_webhooks integer,
  pending_shopify_webhooks integer,
  running_class_checkouts integer,
  recovery_required_class_checkouts integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    (SELECT count(*)::integer FROM orgs.schema_migrations) AS applied_migrations,
    (SELECT count(*)::integer FROM orgs.shopify_webhook_deliveries WHERE status = 'failed') AS failed_shopify_webhooks,
    (SELECT count(*)::integer FROM orgs.shopify_webhook_deliveries WHERE status IN ('received', 'processing')) AS pending_shopify_webhooks,
    (SELECT count(*)::integer FROM orgs.class_checkout_executions WHERE state = 'running') AS running_class_checkouts,
    (SELECT count(*)::integer FROM orgs.class_checkout_executions WHERE state = 'recovery_required') AS recovery_required_class_checkouts;
$$;

REVOKE ALL ON FUNCTION monitoring.operational_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION monitoring.operational_counts() TO festival_monitor;

COMMIT;
