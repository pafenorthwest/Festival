# Operator Hardening Verification Record (Redacted Template)

> **WARNING — PROTECTED OPERATOR STORAGE ONLY**
>
> Store completed copies of this record **only** in protected operator storage (for example, an access-controlled vault or private incident/operations repository).
> **NEVER** paste real IP addresses, hostnames, SSH ports or management CIDRs, credentials, tokens, webhook secrets, database passwords, or raw host/application logs into GitHub issues, pull requests, commit messages, or public tickets.

## Record Metadata

- **Date (UTC)**: `YYYY-MM-DD`
- **Operator**: `<operator-handle>`
- **Environment**: `production` / `staging`
- **Git Commit / Release Tag**: `<commit-sha-or-tag>`
- **Change Ticket / Reference**: `<ticket-id>`
- **Overall Result**: `PASS` / `FAIL`

---

## 1. Canonical Topology Confirmation

- [ ] Confirmed production uses `cloud-setup/compose.yml` + `docker/nginx.festival.conf` (and not `nginx/festival.conf` as container ingress).
- [ ] Confirmed external HTTPS reverse proxy / managed edge terminates TLS on public `80/tcp` and `443/tcp` and forwards only to host loopback `127.0.0.1:8080`.
- [ ] Executed `bash cloud-setup/hardening/02-verify-edge-and-ports.sh --check-compose` -> `PASS`.
- [ ] Executed `bash cloud-setup/hardening/02-verify-edge-and-ports.sh --check-docker` -> `PASS`.

**Redacted Summary**:
- `frontend` host binding: `127.0.0.1:8080->8080/tcp` only.
- `backend`, `postgres`, `docker-socket-proxy`, `postgres-exporter`, `alloy`: zero host-published ports.

---

## 2. Host Firewall (UFW IPv4/IPv6) and `DOCKER-USER` Persistence

- [ ] Executed `01-configure-firewall.sh --dry-run --management-cidr <REDACTED_MGMT_CIDR>` and reviewed planned rules.
- [ ] Applied with `01-configure-firewall.sh --apply --management-cidr <REDACTED_MGMT_CIDR>` (with `--edge-cidr <REDACTED_EDGE_CIDR>` if behind a managed edge/CDN).
- [ ] Confirmed `/etc/default/ufw` contains `IPV6=yes` and `ufw status verbose` reports `Status: active`, default `deny (incoming)`, `allow (outgoing)`, `deny (routed)`.
- [ ] Confirmed `festival-docker-user-firewall.service` is enabled and active.
- [ ] Verified persistence across `systemctl restart docker`:
  - Ran `sudo systemctl restart docker`
  - Ran `bash cloud-setup/hardening/02-verify-edge-and-ports.sh --check-host` -> `PASS`.
- [ ] Verified persistence across host reboot:
  - Rebooted host during maintenance window
  - Ran `bash cloud-setup/hardening/02-verify-edge-and-ports.sh --check-host` -> `PASS`.

**Redacted Summary**:
- `DOCKER-USER` IPv4 DROP rule present: `YES` / `NO`
- `DOCKER-USER` IPv6 DROP rule present (if IPv6 chain exists): `YES` / `N/A`
- Wildcard listeners on `3000`, `5432`, `8080`, `9187`, `12345`: `NONE`

---

## 3. External Reachability and Edge Route Verification

Run from an external host outside the production VPC/network:

- [ ] Executed `bash cloud-setup/hardening/02-verify-edge-and-ports.sh --edge-url https://<REDACTED_DOMAIN>` -> `PASS`.
  - `/healthz` returned HTTP `200`, `{"status":"ok"}`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`.
  - All 14 private/internal/diagnostic/nonexistent routes returned HTTP `404`.
- [ ] Executed `bash cloud-setup/hardening/02-verify-edge-and-ports.sh --external-host <REDACTED_HOST>` -> `PASS`.
  - TCP `3000`: unreachable (`PASS`)
  - TCP `5432`: unreachable (`PASS`)
  - TCP `8080`: unreachable (`PASS`)
  - TCP `9187`: unreachable (`PASS`)
  - TCP `12345`: unreachable (`PASS`)

---

## 4. Synthetic Security Alert Firing and Response Path Verification

Reference: [`../monitoring/alerts-and-synthetics.md`](../monitoring/alerts-and-synthetics.md)

- [ ] Triggered controlled synthetic probe/alert test for security/availability monitoring.
- [ ] Confirmed alert transitioned to firing state within expected evaluation window.
- [ ] Confirmed notification delivered to the designated on-call/operator channel (redact channel IDs/webhooks).
- [ ] Confirmed alert auto-resolved after synthetic condition cleared.

**Redacted Summary**:
- Alert rule tested: `<alert-rule-name>`
- Time to fire: `<duration>`
- Notification received: `YES` / `NO`
- Time to resolve: `<duration>`

---

## 5. Credential Rotation Drill

Reference: [`credential-rotation-runbook.md`](credential-rotation-runbook.md)

- [ ] Executed controlled secret rotation using `03-rotate-env-secret.sh` on a non-disruptive or scheduled window.
- [ ] Verified `cloud-setup/02-validate-env.sh` passed after rotation (and `/opt/monitoring/02-validate-env.sh` for monitoring secret drills).
- [ ] Verified affected services restarted cleanly and `/healthz` returned `200`.
- [ ] Verified old secret was invalidated and no secret values appeared in terminal output, shell history, or logs.

**Redacted Summary**:
- Rotated secret class (key name only, never value): `<ENV_KEY_NAME>`
- Downtime observed: `<duration-or-none>`
- Old credential revoked: `YES` / `NO`

---

## 6. Single-Tenant Disable Isolation Drill

Reference: [`tenant-disable-runbook.md`](tenant-disable-runbook.md)

- [ ] Executed `04-disable-tenant-integration.sh` against a designated test/drill tenant (never expose real tenant secrets or PII).
- [ ] Confirmed target tenant integration requests were blocked/disabled as expected.
- [ ] Confirmed unaffected sibling tenant continued normal operation without interruption.
- [ ] Confirmed rollback/re-enable procedure restored the drill tenant cleanly.

**Redacted Summary**:
- Drill tenant identifier (redacted/synthetic): `<DRILL_TENANT_ID>`
- Isolation verified: `YES` / `NO`
- Sibling tenant unaffected: `YES` / `NO`
- Re-enable verified: `YES` / `NO`

---

## Sign-Off

- **Verified By**: `<operator-handle>`
- **Reviewed By**: `<reviewer-handle>`
- **Next Scheduled Re-Verification**: `YYYY-MM-DD`
