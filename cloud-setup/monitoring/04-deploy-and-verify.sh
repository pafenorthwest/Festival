#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
monitoring_dir="${MONITORING_DIR:-$script_dir}"
env_file="$monitoring_dir/.env"
compose_file="$monitoring_dir/compose.yml"
festival_network="${FESTIVAL_NETWORK:-festival-cloud_default}"
festival_repo="${FESTIVAL_REPO_DIR:-/opt/Festival}"

bash "$monitoring_dir/02-validate-env.sh" "$env_file"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is required." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "ERROR: Docker Compose plugin is required." >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required." >&2
  exit 1
fi

if [ ! -f "$compose_file" ]; then
  echo "ERROR: Missing compose file: $compose_file" >&2
  exit 1
fi

if ! docker network inspect "$festival_network" >/dev/null 2>&1; then
  echo "ERROR: External Docker network '$festival_network' does not exist. Start the Festival stack first." >&2
  exit 1
fi

docker compose --env-file "$env_file" -f "$compose_file" config --quiet

echo "Pulling pinned monitoring images serially..."
COMPOSE_PARALLEL_LIMIT=1 docker compose --env-file "$env_file" -f "$compose_file" pull

echo "Starting monitoring stack..."
docker compose --env-file "$env_file" -f "$compose_file" up -d --remove-orphans

sleep 5

container_ids="$(docker compose --env-file "$env_file" -f "$compose_file" ps -q)"
if [ -z "$container_ids" ]; then
  echo "ERROR: No containers found for monitoring stack." >&2
  exit 1
fi

inspect_tmp="$(mktemp)"
trap 'rm -f "$inspect_tmp"' EXIT

# shellcheck disable=SC2086
docker inspect $container_ids > "$inspect_tmp"

python3 - "$inspect_tmp" <<'PY'
import json
from pathlib import Path
import sys

containers = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
expected_services = {"docker-socket-proxy", "postgres-exporter", "alloy"}
seen_services = {}
errors = []

for container in containers:
    labels = container.get("Config", {}).get("Labels", {}) or {}
    service = labels.get("com.docker.compose.service", container.get("Name", "unknown"))
    state = container.get("State", {}) or {}
    status = state.get("Status", "unknown")
    restarting = state.get("Restarting")
    restart_count = container.get("RestartCount")
    seen_services[service] = status

    if status != "running":
        errors.append(f"service '{service}' is '{status}', expected 'running'")
    if restarting is not False:
        errors.append(f"service '{service}' State.Restarting is {restarting!r}, expected False")
    if restart_count != 0:
        errors.append(f"service '{service}' RestartCount is {restart_count!r}, expected 0")

    env_entries = (container.get("Config", {}) or {}).get("Env", []) or []
    env_names = {entry.split("=", 1)[0] for entry in env_entries}
    if service in {"alloy", "docker-socket-proxy"} and "FESTIVAL_MONITOR_PASSWORD" in env_names:
        errors.append(
            f"service '{service}' unexpectedly exposes FESTIVAL_MONITOR_PASSWORD in Config.Env"
        )
    if service in {"postgres-exporter", "docker-socket-proxy"} and "GRAFANA_CLOUD_METRICS_TOKEN" in env_names:
        errors.append(
            f"service '{service}' unexpectedly exposes GRAFANA_CLOUD_METRICS_TOKEN in Config.Env"
        )

    ports = (container.get("NetworkSettings", {}) or {}).get("Ports", {}) or {}
    for container_port, bindings in ports.items():
        if bindings:
            for binding in bindings:
                host_port = binding.get("HostPort")
                if host_port:
                    errors.append(
                        f"service '{service}' publishes host port {host_port} for {container_port}; expected 0 published host ports"
                    )

    host_bindings = (container.get("HostConfig", {}) or {}).get("PortBindings", {}) or {}
    for container_port, bindings in host_bindings.items():
        if bindings:
            for binding in bindings:
                host_port = binding.get("HostPort")
                if host_port:
                    errors.append(
                        f"service '{service}' has HostConfig PortBinding {host_port} for {container_port}; expected 0 published host ports"
                    )

missing = sorted(expected_services - set(seen_services.keys()))
for service in missing:
    errors.append(f"expected service '{service}' is missing")

if errors:
    for err in errors:
        print(f"ERROR: {err}", file=sys.stderr)
    sys.exit(1)

print("Verified all 3 monitoring services are running with 0 host-published ports.")
PY

if [ -d "$festival_repo/.git" ] || [ -f "$festival_repo/.git" ]; then
  dirty_status="$(git -C "$festival_repo" status --porcelain)"
  if [ -n "$dirty_status" ]; then
    echo "ERROR: $festival_repo working tree is dirty:" >&2
    echo "$dirty_status" >&2
    exit 1
  fi
  echo "Verified $festival_repo working tree is clean."
fi

echo "Monitoring stack deployment and verification complete."
