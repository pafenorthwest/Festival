#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
monitoring_dir="${MONITORING_DIR:-$script_dir}"
env_file="$monitoring_dir/.env"
sql_file="$monitoring_dir/01-postgres-monitor-role.sql"
postgres_container="${POSTGRES_CONTAINER:-festival-cloud-postgres-1}"
postgres_admin_user="${POSTGRES_ADMIN_USER:-festivaladmin}"
postgres_db="${POSTGRES_DB:-festival_octv3_db}"

bash "$monitoring_dir/02-validate-env.sh" "$env_file"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is required." >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required." >&2
  exit 1
fi

if [ ! -f "$sql_file" ]; then
  echo "ERROR: Missing SQL file: $sql_file" >&2
  exit 1
fi

running_state="$(docker inspect -f '{{.State.Running}}' "$postgres_container" 2>/dev/null || true)"
if [ "$running_state" != "true" ]; then
  echo "ERROR: Postgres container '$postgres_container' is not running." >&2
  exit 1
fi

FESTIVAL_MONITOR_PASSWORD="$(
  python3 - "$env_file" <<'PY'
from pathlib import Path
import re
import sys

path = Path(sys.argv[1])
for raw_line in path.read_text(encoding="utf-8").splitlines():
    line = raw_line.strip()
    if not line or line.startswith("#"):
        continue
    match = re.fullmatch(r"([A-Za-z_][A-Za-z0-9_]*)=(.*)", line)
    if not match:
        continue
    name, value = match.groups()
    if name == "FESTIVAL_MONITOR_PASSWORD":
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        sys.stdout.write(value)
        sys.exit(0)
sys.exit(1)
PY
)"
trap 'unset FESTIVAL_MONITOR_PASSWORD PGPASSWORD' EXIT

if [ -z "$FESTIVAL_MONITOR_PASSWORD" ]; then
  echo "ERROR: Failed to read FESTIVAL_MONITOR_PASSWORD from $env_file." >&2
  exit 1
fi

echo "Applying $sql_file to $postgres_container (database: $postgres_db)..."
(
  export FESTIVAL_MONITOR_PASSWORD
  docker exec -i -e FESTIVAL_MONITOR_PASSWORD "$postgres_container" \
    psql -X -U "$postgres_admin_user" -d "$postgres_db" \
    -v ON_ERROR_STOP=1 \
    < "$sql_file"
)

echo "Verifying least-privilege access for role festival_monitor..."
(
  export PGPASSWORD="$FESTIVAL_MONITOR_PASSWORD"
  docker exec -e PGPASSWORD "$postgres_container" \
    psql -X -U festival_monitor -d "$postgres_db" \
    -v ON_ERROR_STOP=1 \
    -c "SELECT * FROM monitoring.operational_counts();"
)

set +e
deny_output="$(
  export PGPASSWORD="$FESTIVAL_MONITOR_PASSWORD"
  docker exec -e PGPASSWORD "$postgres_container" \
    psql -X -U festival_monitor -d "$postgres_db" \
    -v ON_ERROR_STOP=1 \
    -c "SELECT 1 FROM orgs.organizations LIMIT 1;" 2>&1
)"
deny_status=$?
set -e

if [ "$deny_status" -eq 0 ]; then
  echo "ERROR: Least-privilege check failed! festival_monitor was able to query orgs.organizations." >&2
  exit 1
fi

if [[ "$deny_output" != *"permission denied"* ]]; then
  echo "ERROR: Expected permission denied when querying orgs.organizations as festival_monitor, got:" >&2
  echo "$deny_output" >&2
  exit 1
fi

echo "Least-privilege verification passed: festival_monitor can run monitoring.operational_counts() and is denied access to orgs.organizations."
