#!/usr/bin/env bash
# Modular edge, compose, Docker, host firewall, and external port verification.
set -Eeuo pipefail

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: 02-verify-edge-and-ports.sh [options]

Checks (specify one or more):
  --check-compose             Audit cloud-setup/compose.yml and cloud-setup/monitoring/compose.yml port bindings.
  --check-docker              Inspect running Docker containers for non-loopback host port bindings.
  --docker-network <name>     Optional filter for --check-docker: inspect containers on this Docker network.
  --container-prefix <prefix> Optional filter for --check-docker: inspect containers matching this name prefix.
  --check-host                Verify /etc/default/ufw IPV6=yes, active UFW, DOCKER-USER DROP, and ss -lntup.
  --edge-url <url>            Probe <url>/healthz and verify 404 on private/internal/diagnostic routes.
  --external-host <host>      Verify TCP ports 3000, 5432, 8080, 9187, 12345 are not reachable externally.
  -h, --help                  Show this help text.
EOF
}

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo_dir=$(cd -- "$script_dir/../.." && pwd -P)

do_compose=0
do_docker=0
do_host=0
edge_url=''
external_host=''
docker_network=''
container_prefix=''

while (($# > 0)); do
  case "$1" in
    --check-compose)
      do_compose=1
      shift
      ;;
    --check-docker)
      do_docker=1
      shift
      ;;
    --docker-network)
      (($# >= 2)) || fail '--docker-network requires a value.'
      docker_network="$2"
      shift 2
      ;;
    --container-prefix)
      (($# >= 2)) || fail '--container-prefix requires a value.'
      container_prefix="$2"
      shift 2
      ;;
    --check-host)
      do_host=1
      shift
      ;;
    --edge-url)
      (($# >= 2)) || fail '--edge-url requires a value.'
      edge_url="$2"
      shift 2
      ;;
    --external-host)
      (($# >= 2)) || fail '--external-host requires a value.'
      external_host="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "Unknown argument: $1"
      ;;
  esac
done

if ((do_compose == 0 && do_docker == 0 && do_host == 0)) && [[ -z "$edge_url" && -z "$external_host" ]]; then
  usage >&2
  exit 1
fi

command -v python3 >/dev/null 2>&1 || fail 'python3 is required.'

failures=0

record_pass() {
  printf 'PASS: %s\n' "$1"
}

record_fail() {
  printf 'FAIL: %s\n' "$1" >&2
  failures=$((failures + 1))
}

run_compose_check() {
  local app_compose="$repo_dir/cloud-setup/compose.yml"
  local mon_compose="$repo_dir/cloud-setup/monitoring/compose.yml"

  if python3 - "$app_compose" "$mon_compose" <<'PY'
import re
import sys
from pathlib import Path

def parse_compose_services_ports(path: Path) -> dict[str, list[str]]:
    text = path.read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore
        data = yaml.safe_load(text) or {}
        services = data.get("services") or {}
        result: dict[str, list[str]] = {}
        for svc_name, svc_cfg in services.items():
            raw_ports = (svc_cfg or {}).get("ports") or []
            parsed: list[str] = []
            for entry in raw_ports:
                if isinstance(entry, dict):
                    host_ip = str(entry.get("host_ip", ""))
                    published = str(entry.get("published", ""))
                    target = str(entry.get("target", ""))
                    parsed.append(f"{host_ip}:{published}:{target}")
                else:
                    parsed.append(str(entry).strip())
            result[str(svc_name)] = parsed
        return result
    except ImportError:
        pass

    # Deterministic stdlib fallback for Docker Compose services/ports blocks.
    services: dict[str, list[str]] = {}
    in_services = False
    services_indent = -1
    current_service: str | None = None
    service_indent = -1
    in_ports = False
    ports_indent = -1

    for raw_line in text.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))

        if not in_services:
            if re.match(r"^services\s*:\s*$", stripped):
                in_services = True
                services_indent = indent
            continue

        if indent <= services_indent:
            in_services = False
            current_service = None
            in_ports = False
            continue

        if current_service is None or indent <= service_indent:
            m_svc = re.match(r"^([A-Za-z0-9._-]+)\s*:\s*(?:#.*)?$", stripped)
            if m_svc:
                current_service = m_svc.group(1)
                service_indent = indent
                services[current_service] = []
                in_ports = False
                continue

        if current_service is not None:
            if in_ports and indent <= ports_indent:
                in_ports = False

            if not in_ports:
                m_ports = re.match(r"^ports\s*:\s*(.*)$", stripped)
                if m_ports:
                    rest = m_ports.group(1).split("#", 1)[0].strip()
                    if rest.startswith("[") and rest.endswith("]"):
                        inner = rest[1:-1].strip()
                        if inner:
                            for item in inner.split(","):
                                val = item.strip().strip('"').strip("'")
                                if val:
                                    services[current_service].append(val)
                    else:
                        in_ports = True
                        ports_indent = indent
                    continue
            else:
                if stripped.startswith("-"):
                    val = stripped[1:].split("#", 1)[0].strip().strip('"').strip("'")
                    if val:
                        services[current_service].append(val)

    return services

app_path = Path(sys.argv[1])
mon_path = Path(sys.argv[2])

errors: list[str] = []

for label, p in (("cloud-setup/compose.yml", app_path), ("cloud-setup/monitoring/compose.yml", mon_path)):
    if not p.is_file():
        errors.append(f"Missing compose file: {label}")

if not errors:
    app_services = parse_compose_services_ports(app_path)
    mon_services = parse_compose_services_ports(mon_path)

    for svc in ("postgres", "backend"):
        if svc not in app_services:
            errors.append(f"cloud-setup/compose.yml missing expected service '{svc}'")
        elif app_services[svc]:
            errors.append(f"cloud-setup/compose.yml service '{svc}' must have zero ports, found: {app_services[svc]}")

    if "frontend" not in app_services:
        errors.append("cloud-setup/compose.yml missing expected service 'frontend'")
    else:
        fe_ports = app_services["frontend"]
        if fe_ports != ["127.0.0.1:8080:8080"]:
            errors.append(
                f"cloud-setup/compose.yml service 'frontend' must bind only ['127.0.0.1:8080:8080'], found: {fe_ports}"
            )

    for svc in ("docker-socket-proxy", "postgres-exporter", "alloy"):
        if svc not in mon_services:
            errors.append(f"cloud-setup/monitoring/compose.yml missing expected service '{svc}'")
        elif mon_services[svc]:
            errors.append(
                f"cloud-setup/monitoring/compose.yml service '{svc}' must have zero ports, found: {mon_services[svc]}"
            )

if errors:
    for err in errors:
        sys.stderr.write(f"FAIL: compose audit: {err}\n")
    sys.exit(1)

print("PASS: compose audit: cloud-setup/compose.yml and cloud-setup/monitoring/compose.yml port bindings valid")
PY
  then
    :
  else
    failures=$((failures + 1))
  fi
}

run_docker_check() {
  if ! command -v docker >/dev/null 2>&1; then
    record_fail 'docker check: docker CLI not found'
    return 0
  fi

  local container_ids=()
  local id=''

  if [[ -n "$docker_network" ]]; then
    while IFS= read -r id; do
      [[ -n "$id" ]] && container_ids+=("$id")
    done < <(docker ps --filter "network=$docker_network" -q)
  elif [[ -n "$container_prefix" ]]; then
    while IFS= read -r id; do
      [[ -n "$id" ]] && container_ids+=("$id")
    done < <(docker ps --filter "name=^/?${container_prefix}" -q)
  else
    while IFS= read -r id; do
      [[ -n "$id" ]] && container_ids+=("$id")
    done < <(
      {
        docker ps --filter 'label=com.docker.compose.project=festival-cloud' -q
        docker ps --filter 'label=com.docker.compose.project=festival-monitoring' -q
      } | sort -u
    )
  fi

  if ((${#container_ids[@]} == 0)); then
    record_fail 'docker check: no matching running containers found'
    return 0
  fi

  local inspect_json=''
  if ! inspect_json=$(docker inspect "${container_ids[@]}"); then
    record_fail 'docker check: docker inspect failed'
    return 0
  fi

  if python3 - "$inspect_json" <<'PY'
import json
import sys

containers = json.loads(sys.argv[1])
allowed_loopback = {"127.0.0.1", "::1"}
violations: list[str] = []

for container in containers:
    name = str(container.get("Name", "")).lstrip("/")
    ports = (container.get("NetworkSettings") or {}).get("Ports") or {}
    for container_port, bindings in ports.items():
        if not bindings:
            continue
        for binding in bindings:
            host_ip = str((binding or {}).get("HostIp", "")).strip()
            host_port = str((binding or {}).get("HostPort", "")).strip()
            if host_ip not in allowed_loopback:
                violations.append(
                    f"container '{name}' publishes {container_port} on non-loopback HostIp '{host_ip or '*'}':{host_port}"
                )

if violations:
    for v in violations:
        sys.stderr.write(f"FAIL: docker check: {v}\n")
    sys.exit(1)

print(f"PASS: docker check: {len(containers)} running container(s) have zero non-loopback host bindings")
PY
  then
    :
  else
    failures=$((failures + 1))
  fi
}

run_host_check() {
  local ufw_defaults='/etc/default/ufw'
  if [[ -r "$ufw_defaults" ]] && grep -Eq '^[[:space:]]*IPV6=yes([[:space:]]*(#.*)?)?$' "$ufw_defaults"; then
    record_pass 'host check: /etc/default/ufw has IPV6=yes'
  else
    record_fail 'host check: /etc/default/ufw missing IPV6=yes or unreadable'
  fi

  if command -v ufw >/dev/null 2>&1; then
    local ufw_out=''
    if ufw_out=$(ufw status verbose 2>&1) && grep -Eq '^Status:[[:space:]]+active$' <<< "$ufw_out"; then
      record_pass 'host check: UFW status is active'
    else
      record_fail 'host check: UFW is not active (or insufficient privileges to inspect)'
    fi
  else
    record_fail 'host check: ufw command not found'
  fi

  if command -v iptables >/dev/null 2>&1; then
    local ipt_out=''
    if ipt_out=$(iptables -S DOCKER-USER 2>&1) && grep -Fq -- '-j DROP' <<< "$ipt_out"; then
      record_pass 'host check: iptables DOCKER-USER contains DROP rule'
    else
      record_fail 'host check: iptables DOCKER-USER missing DROP rule (or insufficient privileges)'
    fi
  else
    record_fail 'host check: iptables command not found'
  fi

  if command -v ip6tables >/dev/null 2>&1 && ip6tables -nL DOCKER-USER >/dev/null 2>&1; then
    local ip6t_out=''
    if ip6t_out=$(ip6tables -S DOCKER-USER 2>&1) && grep -Fq -- '-j DROP' <<< "$ip6t_out"; then
      record_pass 'host check: ip6tables DOCKER-USER contains DROP rule'
    else
      record_fail 'host check: ip6tables DOCKER-USER missing DROP rule (or insufficient privileges)'
    fi
  else
    record_pass 'host check: ip6tables DOCKER-USER not present (N/A)'
  fi

  if command -v ss >/dev/null 2>&1; then
    local ss_out=''
    if ! ss_out=$(ss -lntup 2>&1); then
      record_fail 'host check: ss -lntup failed'
      return 0
    fi

    if python3 - "$ss_out" <<'PY'
import sys

raw = sys.argv[1]
protected_ports = {"3000", "5432", "8080", "9187", "12345"}
wildcard_hosts = {"", "0.0.0.0", "::", "[::]", "*"}
violations: list[str] = []

for line in raw.splitlines():
    parts = line.split()
    if len(parts) < 5:
        continue
    if parts[0].lower() not in ("tcp", "udp"):
        continue
    local_addr = parts[4]
    if ":" not in local_addr:
        continue
    host, port = local_addr.rsplit(":", 1)
    if port not in protected_ports:
        continue
    host_clean = host.strip()
    if host_clean.startswith("[") and host_clean.endswith("]"):
        host_clean = host_clean[1:-1]
    if "%" in host_clean:
        host_clean = host_clean.split("%", 1)[0]
    if host_clean in wildcard_hosts:
        violations.append(f"port {port} is bound to wildcard address '{local_addr}'")

if violations:
    for v in violations:
        sys.stderr.write(f"FAIL: host check: ss -lntup: {v}\n")
    sys.exit(1)

print("PASS: host check: ss -lntup shows no wildcard listeners on ports 3000, 5432, 8080, 9187, 12345")
PY
    then
      :
    else
      failures=$((failures + 1))
    fi
  else
    record_fail 'host check: ss command not found'
  fi
}

run_edge_url_check() {
  local base_url="${edge_url%/}"
  if [[ ! "$base_url" =~ ^https?://[^[:space:]]+$ ]]; then
    record_fail 'edge check: --edge-url must start with http:// or https://'
    return 0
  fi

  if python3 - "$base_url" <<'PY'
import json
import sys
import urllib.error
import urllib.request

base_url = sys.argv[1].rstrip("/")

class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

opener = urllib.request.build_opener(NoRedirectHandler())

def fetch(path: str) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(
        f"{base_url}{path}",
        method="GET",
        headers={"User-Agent": "festival-edge-verifier/1.0"},
    )
    try:
        with opener.open(req, timeout=10) as resp:
            headers = {k.lower(): v for k, v in resp.headers.items()}
            return resp.status, headers, resp.read(65536)
    except urllib.error.HTTPError as err:
        headers = {k.lower(): v for k, v in err.headers.items()}
        body = err.read(65536) if err.fp else b""
        return err.code, headers, body

errors: list[str] = []

# 1. Verify /healthz
try:
    status, headers, body = fetch("/healthz")
except Exception as exc:
    errors.append(f"/healthz request error: {type(exc).__name__}")
else:
    if status != 200:
        errors.append(f"/healthz expected HTTP 200, got {status}")
    else:
        try:
            payload = json.loads(body.decode("utf-8"))
        except Exception:
            errors.append("/healthz response is not valid JSON")
        else:
            if not isinstance(payload, dict) or payload.get("status") != "ok":
                errors.append('/healthz JSON missing expected "status":"ok"')

        cc_tokens = [t.strip().lower() for t in headers.get("cache-control", "").split(",")]
        if "no-store" not in cc_tokens:
            errors.append("/healthz missing Cache-Control: no-store")

        if headers.get("x-content-type-options", "").strip().lower() != "nosniff":
            errors.append("/healthz missing X-Content-Type-Options: nosniff")

        if headers.get("x-frame-options", "").strip().upper() != "DENY":
            errors.append("/healthz missing X-Frame-Options: DENY")

        if not errors:
            print("PASS: edge check: /healthz returned 200 with required JSON and security headers")

# 2. Verify private/internal/nonexistent routes return 404
private_routes = [
    "/health",
    "/api/internal/ready",
    "/api/internal/diagnostics",
    "/api/internal/metrics",
    "/api/internal/operator/status",
    "/api/internal/reconcile/shopify-orders",
    "/api/internal/reconcile/firebase-claims",
    "/api/internal/events/shopify-orders-paid",
    "/metrics",
    "/ready",
    "/readiness",
    "/diagnostics",
    "/debug",
    "/api/nonexistent-route",
]

for route in private_routes:
    try:
        status, _, _ = fetch(route)
    except Exception as exc:
        errors.append(f"{route} request error: {type(exc).__name__}")
        continue

    if status == 404:
        print(f"PASS: edge check: {route} returned 404")
    else:
        errors.append(f"{route} expected HTTP 404, got {status}")

if errors:
    for err in errors:
        sys.stderr.write(f"FAIL: edge check: {err}\n")
    sys.exit(1)
PY
  then
    :
  else
    failures=$((failures + 1))
  fi
}

run_external_host_check() {
  if python3 - "$external_host" <<'PY'
import socket
import sys

host = sys.argv[1].strip()
if not host:
    sys.stderr.write("FAIL: external host check: host must not be empty\n")
    sys.exit(1)

# Confirm the host resolves before testing ports so DNS typos do not produce false PASSes.
try:
    socket.getaddrinfo(host, None)
except socket.gaierror:
    sys.stderr.write("FAIL: external host check: target host could not be resolved\n")
    sys.exit(1)

ports = (3000, 5432, 8080, 9187, 12345)
failed = False

for port in ports:
    try:
        with socket.create_connection((host, port), timeout=2.0):
            sys.stderr.write(f"FAIL: external host check: TCP port {port} is reachable externally\n")
            failed = True
    except OSError:
        print(f"PASS: external host check: TCP port {port} is not reachable externally")

if failed:
    sys.exit(1)
PY
  then
    :
  else
    failures=$((failures + 1))
  fi
}

if ((do_compose == 1)); then
  run_compose_check
fi

if ((do_docker == 1)); then
  run_docker_check
fi

if ((do_host == 1)); then
  run_host_check
fi

if [[ -n "$edge_url" ]]; then
  run_edge_url_check
fi

if [[ -n "$external_host" ]]; then
  run_external_host_check
fi

if ((failures > 0)); then
  printf 'Verification FAILED (%d check group(s) failed).\n' "$failures" >&2
  exit 1
fi

printf 'Verification PASSED.\n'
