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

DROP FUNCTION IF EXISTS monitoring.operational_counts();

CREATE OR REPLACE FUNCTION monitoring.operational_counts()
RETURNS TABLE (
  applied_migrations integer,
  failed_shopify_webhooks integer,
  pending_shopify_webhooks integer,
  running_class_checkouts integer,
  recovery_required_class_checkouts integer,
  blocked_lock_queries integer,
  idle_in_transaction_sessions integer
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
    (SELECT count(*)::integer FROM orgs.class_checkout_executions WHERE state = 'recovery_required') AS recovery_required_class_checkouts,
    (SELECT count(*)::integer FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND state <> 'idle') AS blocked_lock_queries,
    (SELECT count(*)::integer FROM pg_stat_activity WHERE state = 'idle in transaction') AS idle_in_transaction_sessions;
$$;

REVOKE ALL ON FUNCTION monitoring.operational_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION monitoring.operational_counts() TO festival_monitor;

CREATE OR REPLACE FUNCTION monitoring.security_counts()
RETURNS TABLE (
  shopify_scope_drift_tenants integer,
  shopify_ownership_conflict_tenants integer,
  webhook_replayed_deliveries integer,
  customer_account_failed_integrations integer,
  recent_revoked_customer_sessions_15m integer,
  failed_reconciliation_runs_24h integer,
  reconciliation_needs_review_decisions integer,
  suspicious_financial_decisions_24h integer,
  failed_refund_events integer,
  recent_billing_adjustments_1h integer
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    (
      SELECT count(*)::integer
      FROM orgs.shopify_integrations
      WHERE (verification_status = 'failed' AND last_failure_category = 'missing_scope')
         OR webhook_failure_category = 'missing_scope'
         OR (
           verification_status = 'ok'
           AND (
             NOT can_read_products
             OR NOT can_write_products
             OR NOT can_write_inventory
             OR NOT can_read_orders
           )
         )
    ) AS shopify_scope_drift_tenants,
    (
      SELECT count(*)::integer
      FROM orgs.shopify_integrations
      WHERE last_failure_category = 'shop_ownership_conflict'
    ) AS shopify_ownership_conflict_tenants,
    (
      SELECT count(*)::integer
      FROM orgs.shopify_webhook_deliveries
      WHERE attempt_count > 1
         OR failure_code = 'paid_line_conflict'
    ) AS webhook_replayed_deliveries,
    (
      SELECT count(*)::integer
      FROM orgs.shopify_customer_account_integrations
      WHERE readiness = 'failed'
    ) AS customer_account_failed_integrations,
    (
      SELECT count(*)::integer
      FROM orgs.shopify_customer_sessions
      WHERE revoked_at >= now() - interval '15 minutes'
    ) AS recent_revoked_customer_sessions_15m,
    (
      SELECT count(*)::integer
      FROM orgs.membership_reconciliation_runs
      WHERE status = 'failed'
        AND started_at >= now() - interval '24 hours'
    ) AS failed_reconciliation_runs_24h,
    (
      SELECT count(*)::integer
      FROM orgs.membership_validation_decisions
      WHERE status = 'needs_review'
    ) AS reconciliation_needs_review_decisions,
    (
      SELECT count(*)::integer
      FROM orgs.membership_validation_decisions
      WHERE status IN ('rejected', 'needs_review')
        AND reason_code IN (
          'payment_mismatch',
          'payment_incomplete',
          'order_not_paid',
          'customer_mismatch',
          'offering_mismatch',
          'duplicate_purchase'
        )
        AND created_at >= now() - interval '24 hours'
    ) AS suspicious_financial_decisions_24h,
    (
      SELECT count(*)::integer
      FROM orgs.refund_events
      WHERE status = 'failed'
    ) AS failed_refund_events,
    (
      SELECT count(*)::integer
      FROM orgs.billing_adjustments
      WHERE created_at >= now() - interval '1 hour'
    ) AS recent_billing_adjustments_1h;
$$;

REVOKE ALL ON FUNCTION monitoring.security_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION monitoring.security_counts() TO festival_monitor;

COMMIT;
