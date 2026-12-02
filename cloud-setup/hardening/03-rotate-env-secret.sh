#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

usage() {
  cat <<'EOF'
Usage: 03-rotate-env-secret.sh --env-file <path> --key <KEY> [--dry-run | --apply] [--validator <path>]

Safely rotates one allowlisted secret in an env file without printing or logging secret values.

Allowlisted keys:
  DB_PASSWORD
  FESTIVAL_MONITOR_PASSWORD
  FESTIVAL_RECONCILIATION_TOKEN
  FESTIVAL_RUNTIME_TOKEN
  FESTIVAL_OPERATOR_TOKEN
  FESTIVAL_EVENT_BUS_TOKEN

Options:
  --env-file <path>    Path to the target .env file (required)
  --key <KEY>          Allowlisted secret key to rotate (required)
  --dry-run            Validate target and simulate rotation without modifying files (default)
  --apply              Atomically replace target file with chmod 600 permissions
  --validator <path>   Optional validator script (e.g. 02-validate-env.sh) to validate staged file before --apply
  -h, --help           Show this help message
EOF
}

env_file=""
key=""
mode="dry-run"
mode_set=0
validator=""
tmp_file=""

cleanup() {
  if [[ -n "$tmp_file" && -e "$tmp_file" ]]; then
    rm -f -- "$tmp_file"
  fi
}
trap cleanup EXIT

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --env-file requires a path argument." >&2
        exit 1
      fi
      env_file="$2"
      shift 2
      ;;
    --key)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --key requires a key name argument." >&2
        exit 1
      fi
      key="$2"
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
    --validator)
      if [[ $# -lt 2 ]]; then
        echo "ERROR: --validator requires a script path argument." >&2
        exit 1
      fi
      validator="$2"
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

if [[ -z "$env_file" ]]; then
  echo "ERROR: --env-file is required." >&2
  exit 1
fi

if [[ -z "$key" ]]; then
  echo "ERROR: --key is required." >&2
  exit 1
fi

case "$key" in
  DB_PASSWORD|\
  FESTIVAL_MONITOR_PASSWORD|\
  FESTIVAL_RECONCILIATION_TOKEN|\
  FESTIVAL_RUNTIME_TOKEN|\
  FESTIVAL_OPERATOR_TOKEN|\
  FESTIVAL_EVENT_BUS_TOKEN)
    ;;
  *)
    echo "ERROR: Key '$key' is not in the rotation allowlist." >&2
    exit 1
    ;;
esac

if ! command -v python3 >/dev/null 2>&1; then
  echo "ERROR: python3 is required." >&2
  exit 1
fi

if [[ ! -f "$env_file" ]]; then
  echo "ERROR: Env file not found: $env_file" >&2
  exit 1
fi

if [[ -n "$validator" && ! -f "$validator" ]]; then
  echo "ERROR: Validator script not found: $validator" >&2
  exit 1
fi

rotate_python() {
  local src_path="$1"
  local target_key="$2"
  local out_path="$3"

  python3 - "$src_path" "$target_key" "$out_path" <<'PY'
from pathlib import Path
import re
import secrets
import sys

src_path = Path(sys.argv[1])
target_key = sys.argv[2]
out_path = sys.argv[3]

lines = src_path.read_text(encoding="utf-8").splitlines()
existing_values = set()
match_indices = []

for idx, raw_line in enumerate(lines):
    stripped = raw_line.strip()
    if not stripped or stripped.startswith("#"):
        continue
    match = re.fullmatch(r"([A-Za-z_][A-Za-z0-9_]*)=(.*)", stripped)
    if not match:
        continue
    name, val = match.groups()
    unquoted = val.strip()
    if len(unquoted) >= 2 and unquoted[0] == unquoted[-1] and unquoted[0] in "\"'":
        unquoted = unquoted[1:-1]
    if unquoted:
        existing_values.add(unquoted)
    if name == target_key:
        match_indices.append(idx)

if len(match_indices) == 0:
    sys.stderr.write(f"ERROR: Key {target_key} not found in {src_path}.\n")
    sys.exit(1)

if len(match_indices) > 1:
    sys.stderr.write(f"ERROR: Duplicate key {target_key} found in {src_path}.\n")
    sys.exit(1)

candidate = ""
for _ in range(32):
    token = secrets.token_urlsafe(36)
    if (
        len(token) >= 40
        and re.fullmatch(r"[A-Za-z0-9_-]+", token) is not None
        and token not in existing_values
    ):
        candidate = token
        break

if not candidate:
    sys.stderr.write("ERROR: Failed to generate a compliant distinct secret.\n")
    sys.exit(1)

if out_path:
    updated_lines = list(lines)
    updated_lines[match_indices[0]] = f"{target_key}={candidate}"
    with open(out_path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write("\n".join(updated_lines) + "\n")

sys.stdout.write(str(len(candidate)))
PY
}

if [[ "$mode" == "dry-run" ]]; then
  secret_len="$(rotate_python "$env_file" "$key" "")"
  validation_status="skipped"
  echo "key=${key} mode=dry-run length=${secret_len} validation=${validation_status}"
  exit 0
fi

env_dir="$(cd -- "$(dirname -- "$env_file")" && pwd)"
tmp_file="$(mktemp "${env_dir}/.rotate-env.XXXXXX")"
chmod 600 -- "$tmp_file"

secret_len="$(rotate_python "$env_file" "$key" "$tmp_file")"
chmod 600 -- "$tmp_file"

validation_status="not-configured"
if [[ -n "$validator" ]]; then
  if bash "$validator" "$tmp_file" >/dev/null; then
    validation_status="passed"
  else
    echo "key=${key} mode=failed length=${secret_len} validation=failed" >&2
    exit 1
  fi
fi

mv -f -- "$tmp_file" "$env_file"
tmp_file=""

python3 - "$env_file" <<'PY'
import os
import stat
import sys

mode = stat.S_IMODE(os.stat(sys.argv[1]).st_mode)
if mode != 0o600:
    sys.stderr.write(
        f"ERROR: Expected permissions 600 on {sys.argv[1]}, found {oct(mode)}.\n"
    )
    sys.exit(1)
PY

echo "key=${key} mode=applied length=${secret_len} validation=${validation_status}"
