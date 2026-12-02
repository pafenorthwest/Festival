#!/usr/bin/env bash
# Configure host UFW (IPv4 + IPv6) and persistent DOCKER-USER forwarding rules.
# Default mode is --dry-run (prints planned changes without modifying the host).
set -Eeuo pipefail

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
Usage: 01-configure-firewall.sh --management-cidr <CIDR> [options]

Options:
  --dry-run                  Print exact commands and unit files without mutating the host (default).
  --apply                    Apply firewall rules and install systemd persistence (requires root).
  --management-cidr <CIDR>   Required IPv4 or IPv6 CIDR allowed to reach SSH (22/tcp).
                             Rejects 0.0.0.0/0, ::/0, prefix length 0, and placeholder values.
  --wan-iface <iface>        Optional WAN network interface name.
                             Defaults to auto-detected default route interface, or eth0 in dry-run.
  --edge-cidr <CIDR>         Optional repeatable allowlist CIDR for 80/tcp and 443/tcp.
                             If omitted, 80/tcp and 443/tcp are allowed from any source.
  -h, --help                 Show this help text.
EOF
}

validate_cidr() {
  local raw="$1"
  local label="$2"
  command -v python3 >/dev/null 2>&1 || fail 'python3 is required to validate CIDR arguments.'

  python3 - "$raw" "$label" <<'PY'
import ipaddress
import re
import sys

raw = sys.argv[1].strip()
label = sys.argv[2]

if not raw:
    sys.stderr.write(f"Error: {label} must not be empty.\n")
    sys.exit(1)

placeholder_re = re.compile(r"(replace|change|your|example|todo|tbd|placeholder|cidr|<|>)", re.IGNORECASE)
if placeholder_re.search(raw):
    sys.stderr.write(f"Error: {label} appears to be a placeholder value.\n")
    sys.exit(1)

try:
    net = ipaddress.ip_network(raw, strict=False)
except ValueError:
    sys.stderr.write(f"Error: {label} is not a valid IPv4 or IPv6 CIDR: {raw}\n")
    sys.exit(1)

if net.prefixlen == 0 or str(net) in ("0.0.0.0/0", "::/0"):
    sys.stderr.write(f"Error: {label} must not be a wildcard /0 network ({net}).\n")
    sys.exit(1)

print(str(net))
PY
}

validate_iface() {
  local iface="$1"
  [[ -n "$iface" ]] || fail '--wan-iface must not be empty.'
  [[ "$iface" =~ ^[a-zA-Z0-9._:@-]+$ ]] ||
    fail "--wan-iface contains invalid characters: $iface"
}

detect_wan_iface() {
  local detected=''
  if command -v ip >/dev/null 2>&1; then
    detected=$(ip -o -4 route show to default 2>/dev/null | awk 'NR==1 {for (i=1; i<=NF; i++) if ($i == "dev") {print $(i+1); exit}}' || true)
    if [[ -z "$detected" ]]; then
      detected=$(ip -o -6 route show to default 2>/dev/null | awk 'NR==1 {for (i=1; i<=NF; i++) if ($i == "dev") {print $(i+1); exit}}' || true)
    fi
  fi
  printf '%s' "$detected"
}

run_cmd() {
  if [[ "$mode" == 'dry-run' ]]; then
    printf '[dry-run]'
    printf ' %q' "$@"
    printf '\n'
  else
    "$@"
  fi
}

render_docker_user_script() {
  local iface="$1"
  printf '#!/usr/bin/env bash\n'
  printf '# Managed by cloud-setup/hardening/01-configure-firewall.sh\n'
  printf 'set -Eeuo pipefail\n\n'
  printf "WAN_IFACE='%s'\n\n" "$iface"
  cat <<'EOF'
apply_chain() {
  local bin="$1"
  "$bin" -F DOCKER-USER
  "$bin" -A DOCKER-USER -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  "$bin" -A DOCKER-USER -i lo -j ACCEPT
  "$bin" -A DOCKER-USER -i docker0 -j ACCEPT
  "$bin" -A DOCKER-USER -i br-+ -j ACCEPT
  "$bin" -A DOCKER-USER -i "$WAN_IFACE" -j DROP
  "$bin" -A DOCKER-USER -j RETURN
}

if ! command -v iptables >/dev/null 2>&1; then
  printf 'Error: iptables not found.\n' >&2
  exit 1
fi

if ! iptables -nL DOCKER-USER >/dev/null 2>&1; then
  printf 'Error: iptables DOCKER-USER chain does not exist; ensure docker.service is running.\n' >&2
  exit 1
fi

apply_chain iptables

if command -v ip6tables >/dev/null 2>&1 && ip6tables -nL DOCKER-USER >/dev/null 2>&1; then
  apply_chain ip6tables
fi
EOF
}

render_systemd_unit() {
  cat <<'EOF'
[Unit]
Description=Festival DOCKER-USER firewall protection
After=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/festival-docker-user-firewall.sh

[Install]
WantedBy=multi-user.target docker.service
EOF
}

ensure_ufw_ipv6() {
  local ufw_defaults='/etc/default/ufw'
  if [[ "$mode" == 'dry-run' ]]; then
    printf '[dry-run] Ensure IPV6=yes in %s\n' "$ufw_defaults"
    return 0
  fi

  [[ -f "$ufw_defaults" ]] || fail "$ufw_defaults not found. Install ufw first."
  if grep -Eq '^[[:space:]]*IPV6=' "$ufw_defaults"; then
    sed -i -E 's/^[[:space:]]*IPV6=.*/IPV6=yes/' "$ufw_defaults"
  else
    printf '\nIPV6=yes\n' >> "$ufw_defaults"
  fi
}

mode='dry-run'
dry_run_set=0
apply_set=0
management_cidr_raw=''
wan_iface=''
edge_cidrs_raw=()

while (($# > 0)); do
  case "$1" in
    --dry-run)
      dry_run_set=1
      mode='dry-run'
      shift
      ;;
    --apply)
      apply_set=1
      mode='apply'
      shift
      ;;
    --management-cidr)
      (($# >= 2)) || fail '--management-cidr requires a value.'
      management_cidr_raw="$2"
      shift 2
      ;;
    --wan-iface)
      (($# >= 2)) || fail '--wan-iface requires a value.'
      wan_iface="$2"
      shift 2
      ;;
    --edge-cidr)
      (($# >= 2)) || fail '--edge-cidr requires a value.'
      edge_cidrs_raw+=("$2")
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

if ((dry_run_set == 1 && apply_set == 1)); then
  fail 'Specify either --dry-run or --apply, not both.'
fi

[[ -n "$management_cidr_raw" ]] || fail '--management-cidr <CIDR> is required.'
management_cidr=$(validate_cidr "$management_cidr_raw" '--management-cidr')

edge_cidrs=()
for raw_edge in "${edge_cidrs_raw[@]}"; do
  edge_cidrs+=("$(validate_cidr "$raw_edge" '--edge-cidr')")
done

if [[ -z "$wan_iface" ]]; then
  wan_iface=$(detect_wan_iface)
  if [[ -z "$wan_iface" ]]; then
    if [[ "$mode" == 'dry-run' ]]; then
      wan_iface='eth0'
    else
      fail 'Could not auto-detect default route interface. Pass --wan-iface <iface>.'
    fi
  fi
fi
validate_iface "$wan_iface"

if [[ "$mode" == 'apply' ]]; then
  [[ $(id -u) -eq 0 ]] || fail '--apply requires root privileges.'
  command -v ufw >/dev/null 2>&1 || fail 'ufw is not installed.'
  command -v systemctl >/dev/null 2>&1 || fail 'systemctl is not available.'
fi

printf 'Mode: %s\n' "$mode"
printf 'Management SSH CIDR: %s\n' "$management_cidr"
printf 'WAN interface: %s\n' "$wan_iface"
if ((${#edge_cidrs[@]} > 0)); then
  printf 'Edge allowlist CIDRs (80/443): %s\n' "${edge_cidrs[*]}"
else
  printf 'Edge allowlist CIDRs (80/443): public (any)\n'
fi

ensure_ufw_ipv6

run_cmd ufw default deny incoming
run_cmd ufw default allow outgoing
run_cmd ufw default deny routed

run_cmd ufw allow in from "$management_cidr" to any port 22 proto tcp comment 'Festival management SSH'

if ((${#edge_cidrs[@]} > 0)); then
  for edge_cidr in "${edge_cidrs[@]}"; do
    run_cmd ufw allow in from "$edge_cidr" to any port 80 proto tcp comment 'Festival edge HTTP'
    run_cmd ufw allow in from "$edge_cidr" to any port 443 proto tcp comment 'Festival edge HTTPS'
  done
else
  run_cmd ufw allow 80/tcp comment 'Festival public HTTP'
  run_cmd ufw allow 443/tcp comment 'Festival public HTTPS'
fi

for blocked_port in 3000 5432 8080 9187 12345; do
  run_cmd ufw deny "${blocked_port}/tcp" comment 'Festival internal service blocked'
done

run_cmd ufw --force enable

helper_path='/usr/local/sbin/festival-docker-user-firewall.sh'
unit_path='/etc/systemd/system/festival-docker-user-firewall.service'

if [[ "$mode" == 'dry-run' ]]; then
  printf '\n[dry-run] Would install %s (mode 0750):\n' "$helper_path"
  render_docker_user_script "$wan_iface"
  printf '\n[dry-run] Would install %s (mode 0644):\n' "$unit_path"
  render_systemd_unit
  printf '\n'
  run_cmd systemctl daemon-reload
  run_cmd systemctl enable --now festival-docker-user-firewall.service
  printf '\nDry run complete. Re-run as root with --apply to enforce.\n'
else
  tmp_helper=$(mktemp)
  tmp_unit=$(mktemp)
  trap 'rm -f -- "$tmp_helper" "$tmp_unit"' EXIT

  render_docker_user_script "$wan_iface" > "$tmp_helper"
  install -m 0750 -o root -g root "$tmp_helper" "$helper_path"

  render_systemd_unit > "$tmp_unit"
  install -m 0644 -o root -g root "$tmp_unit" "$unit_path"

  rm -f -- "$tmp_helper" "$tmp_unit"
  trap - EXIT

  systemctl daemon-reload
  systemctl enable --now festival-docker-user-firewall.service

  printf '\nFirewall configuration applied and DOCKER-USER persistence enabled.\n'
fi
