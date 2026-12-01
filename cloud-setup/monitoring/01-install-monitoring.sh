#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
target_dir="${MONITORING_DIR:-/opt/monitoring}"

container_config_files=(
  "config.alloy"
  "queries.yaml"
)

config_files=(
  "compose.yml"
  "01-postgres-monitor-role.sql"
  ".env.example"
  "README.md"
  "alerts-and-synthetics.md"
)

script_files=(
  "02-validate-env.sh"
  "03-apply-postgres-role.sh"
  "04-deploy-and-verify.sh"
)

for file in "${container_config_files[@]}" "${config_files[@]}" "${script_files[@]}"; do
  if [ ! -f "$script_dir/$file" ]; then
    echo "ERROR: Missing source file: $script_dir/$file" >&2
    exit 1
  fi
done

install -d -m 0750 "$target_dir"

for file in "${container_config_files[@]}"; do
  install -m 0644 "$script_dir/$file" "$target_dir/$file"
done

for file in "${config_files[@]}"; do
  install -m 0640 "$script_dir/$file" "$target_dir/$file"
done

for file in "${script_files[@]}"; do
  install -m 0750 "$script_dir/$file" "$target_dir/$file"
done

echo "Monitoring stack files installed to $target_dir."

if [ -f "$target_dir/.env" ]; then
  echo "Existing $target_dir/.env preserved (not overwritten)."
else
  cat <<EOF

Next steps to configure $target_dir/.env:
  cp "$target_dir/.env.example" "$target_dir/.env"
  chmod 600 "$target_dir/.env"
  # Edit $target_dir/.env with real credentials (never commit to Git)
  bash "$target_dir/02-validate-env.sh"
EOF
fi
