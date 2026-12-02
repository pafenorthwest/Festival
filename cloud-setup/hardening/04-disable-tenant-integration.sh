#!/usr/bin/env bash
set -Eeuo pipefail

usage() {
  cat <<'EOF'
Usage: 04-disable-tenant-integration.sh --org-slug <slug> [--dry-run | --apply] [options]

Quarantines/disables a single tenant's Shopify integrations in PostgreSQL without affecting any other tenant.

Options:
  --org-slug <slug>     Target organization slug matching ^[a-z0-9][a-z0-9-]{0,62}$ (required)
  --dry-run             Execute inside a rolled-back transaction (default)
  --apply               Execute inside a committed transaction
  --container <name>    Docker PostgreSQL container name (default: festival-cloud-postgres-1)
  --db-user <user>      PostgreSQL user for docker exec psql (default: festivaladmin)
  --db-name <name>      PostgreSQL database name for docker exec psql (default: festival_octv3_db)
  --psql-url <url>      Direct psql connection URL (bypasses docker exec; useful in tests/CI)
  -h, --help            Show this help message
EOF
}

org_slug=""
mode="dry-run"
mode_set=0
container="festival-cloud-postgres-1"
db_user="festivaladmin"
db_name="festival_octv3_db"
psql_url=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --org-slug)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --org-slug requires a value." >&2
        exit 1
      fi
      org_slug="$2"
      shift 2
      ;;
    --dry-run)
      if [[ "$mode_set" -eq 1 && "$mode" != "dry-run" ]]; then
        echo "ERROR: --dry-run and --apply are mutually exclusive." >&2
        exit 1
      fi
      mode="dry-run"
      mode_set=1
      shift
      ;;
    --apply)
      if [[ "$mode_set" -eq 1 && "$mode" != "apply" ]]; then
        echo "ERROR: --dry-run and --apply are mutually exclusive." >&2
        exit 1
      fi
      mode="apply"
      mode_set=1
      shift
      ;;
    --container)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --container requires a value." >&2
        exit 1
      fi
      container="$2"
      shift 2
      ;;
    --db-user)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --db-user requires a value." >&2
        exit 1
      fi
      db_user="$2"
      shift 2
      ;;
    --db-name)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --db-name requires a value." >&2
        exit 1
      fi
      db_name="$2"
      shift 2
      ;;
    --psql-url)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --psql-url requires a value." >&2
        exit 1
      fi
      psql_url="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "$org_slug" ]]; then
  echo "ERROR: --org-slug is required." >&2
  exit 1
fi

if [[ ! "$org_slug" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]]; then
  echo "ERROR: Invalid --org-slug '${org_slug}'. Expected ^[a-z0-9][a-z0-9-]{0,62}$." >&2
  exit 1
fi

tx_end="ROLLBACK;"
mode_label="dry-run"
if [[ "$mode" == "apply" ]]; then
  tx_end="COMMIT;"
  mode_label="applied"
fi

run_psql() {
  if [[ -n "$psql_url" ]]; then
    if ! command -v psql >/dev/null 2>&1; then
      echo "ERROR: psql is required when --psql-url is specified." >&2
      exit 1
    fi
    psql "$psql_url" -X -q -t -A -v ON_ERROR_STOP=1 -v "org_slug=${org_slug}"
  else
    if ! command -v docker >/dev/null 2>&1; then
      echo "ERROR: docker is required when --psql-url is not specified." >&2
      exit 1
    fi
    local running_state
    running_state="$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null || true)"
    if [[ "$running_state" != "true" ]]; then
      echo "ERROR: Postgres container '${container}' is not running." >&2
      exit 1
    fi
    docker exec -i "$container" \
      psql -X -q -t -A -U "$db_user" -d "$db_name" \
      -v ON_ERROR_STOP=1 \
      -v "org_slug=${org_slug}"
  fi
}

summary="$(
  {
    cat <<'SQL'
BEGIN;

SET LOCAL festival.target_org_slug = :'org_slug';

CREATE TEMP TABLE pg_temp.disable_summary (
  organization_slug text NOT NULL,
  shopify_integrations_disabled integer NOT NULL,
  customer_account_integrations_disabled integer NOT NULL,
  customer_sessions_revoked integer NOT NULL,
  oauth_states_deleted integer NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
  v_org_slug text := current_setting('festival.target_org_slug', false);
  v_org_id text;
  v_shopify_disabled integer := 0;
  v_customer_account_disabled integer := 0;
  v_sessions_revoked integer := 0;
  v_oauth_states_deleted integer := 0;
BEGIN
  SELECT id
  INTO STRICT v_org_id
  FROM orgs.organizations
  WHERE slug = v_org_slug;

  UPDATE orgs.shopify_integrations
  SET verification_status = 'failed',
      last_error = 'Disabled by operator incident response',
      last_failure_category = 'credentials',
      webhook_readiness_status = 'failed',
      webhook_checked_at = now(),
      webhook_error = 'Disabled by operator incident response',
      webhook_failure_category = 'configuration',
      integration_version = integration_version + 1,
      updated_at = now()
  WHERE organization_id = v_org_id;
  GET DIAGNOSTICS v_shopify_disabled = ROW_COUNT;

  UPDATE orgs.shopify_customer_account_integrations
  SET readiness = 'failed',
      last_error = 'Disabled by operator incident response',
      integration_version = integration_version + 1,
      updated_at = now()
  WHERE organization_id = v_org_id;
  GET DIAGNOSTICS v_customer_account_disabled = ROW_COUNT;

  UPDATE orgs.shopify_customer_sessions
  SET revoked_at = now()
  WHERE organization_id = v_org_id
    AND revoked_at IS NULL;
  GET DIAGNOSTICS v_sessions_revoked = ROW_COUNT;

  DELETE FROM orgs.shopify_customer_oauth_states
  WHERE organization_id = v_org_id;
  GET DIAGNOSTICS v_oauth_states_deleted = ROW_COUNT;

  INSERT INTO pg_temp.disable_summary (
    organization_slug,
    shopify_integrations_disabled,
    customer_account_integrations_disabled,
    customer_sessions_revoked,
    oauth_states_deleted
  )
  VALUES (
    v_org_slug,
    v_shopify_disabled,
    v_customer_account_disabled,
    v_sessions_revoked,
    v_oauth_states_deleted
  );
END $$;

SELECT
  'organization_slug=' || organization_slug || E'\n' ||
  'shopify_integrations_disabled=' || shopify_integrations_disabled || E'\n' ||
  'customer_account_integrations_disabled=' || customer_account_integrations_disabled || E'\n' ||
  'customer_sessions_revoked=' || customer_sessions_revoked || E'\n' ||
  'oauth_states_deleted=' || oauth_states_deleted
FROM pg_temp.disable_summary;
SQL
    printf '%s\n' "$tx_end"
  } | run_psql
)"

printf '%s\nmode=%s\n' "$summary" "$mode_label"
