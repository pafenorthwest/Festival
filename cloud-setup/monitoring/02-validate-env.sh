#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
env_file="${1:-$script_dir/.env}"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Python 3 is required to validate $env_file." >&2
  exit 1
fi

python3 - "$env_file" <<'PY'
from pathlib import Path
import re
import stat
import sys
from urllib.parse import urlsplit

path = Path(sys.argv[1])
errors = []

if not path.is_file():
    sys.exit(f"Missing {path}. Copy .env.example, set chmod 600, and fill in real values.")

mode = stat.S_IMODE(path.stat().st_mode)
if mode & 0o077:
    errors.append(f"{path} is readable by group or others; run chmod 600 {path}")

allowed = {
    "FESTIVAL_MONITOR_PASSWORD",
    "GRAFANA_CLOUD_PROM_URL",
    "GRAFANA_CLOUD_PROM_USER",
    "GRAFANA_CLOUD_METRICS_TOKEN",
    "MONITORING_INSTANCE_LABEL",
}

values = {}
for line_number, raw_line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
    line = raw_line.strip()
    if not line or line.startswith("#"):
        continue
    match = re.fullmatch(r"([A-Za-z_][A-Za-z0-9_]*)=(.*)", line)
    if not match:
        errors.append(f"line {line_number}: expected KEY=value on one line")
        continue
    name, value = match.groups()
    if name not in allowed:
        errors.append(f"line {line_number}: unsupported variable {name}")
        continue
    if name in values:
        errors.append(f"line {line_number}: duplicate {name}")
        continue
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        value = value[1:-1]
    values[name] = value

for name in sorted(allowed):
    value = values.get(name, "").strip()
    if not value:
        errors.append(f"{name} is required and must be non-empty")
    elif "REPLACE_WITH" in value:
        errors.append(f"{name} still contains a placeholder value")

password = values.get("FESTIVAL_MONITOR_PASSWORD", "")
if password and (len(password) < 20 or re.search(r"[\s$#'\"\\]", password)):
    errors.append(
        "FESTIVAL_MONITOR_PASSWORD must have at least 20 characters and avoid whitespace, $, #, quotes, and backslashes"
    )

prom_url = values.get("GRAFANA_CLOUD_PROM_URL", "").strip()
if prom_url:
    valid_url = False
    if prom_url.startswith("https://") and not re.search(r"\s", prom_url):
        try:
            parsed = urlsplit(prom_url)
            valid_url = (
                parsed.scheme == "https"
                and bool(parsed.hostname)
                and bool(parsed.path)
                and parsed.path != "/"
            )
        except ValueError:
            valid_url = False
    if not valid_url:
        errors.append(
            "GRAFANA_CLOUD_PROM_URL must be a valid https:// URL with a non-empty hostname and path"
        )

prom_user = values.get("GRAFANA_CLOUD_PROM_USER", "").strip()
if prom_user and not re.fullmatch(r"[A-Za-z0-9]+", prom_user):
    errors.append(
        "GRAFANA_CLOUD_PROM_USER must be a non-empty numeric or alphanumeric Grafana Cloud Prometheus username without whitespace"
    )

metrics_token = values.get("GRAFANA_CLOUD_METRICS_TOKEN", "")
if metrics_token:
    if len(metrics_token) < 20 or re.search(r"\s", metrics_token):
        errors.append(
            "GRAFANA_CLOUD_METRICS_TOKEN must have at least 20 characters and contain no whitespace"
        )
    elif password and metrics_token == password:
        errors.append(
            "GRAFANA_CLOUD_METRICS_TOKEN must be distinct from FESTIVAL_MONITOR_PASSWORD"
        )

instance_label = values.get("MONITORING_INSTANCE_LABEL", "").strip()
if instance_label and not re.fullmatch(r"[a-z0-9][a-z0-9._-]{1,62}", instance_label):
    errors.append(
        "MONITORING_INSTANCE_LABEL must match ^[a-z0-9][a-z0-9._-]{1,62}$"
    )

if errors:
    for error in errors:
        print(f"ERROR: {error}", file=sys.stderr)
    sys.exit(1)

print(f"{path} validation passed.")
PY
