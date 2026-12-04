# Production Edge and Network Hardening

This directory contains the production network boundary scripts, verification probes, and operational runbooks for Festival. All production deployments follow a single canonical edge topology and enforce defense-in-depth at the host firewall, Docker forwarding chain, and container Nginx layers.

## Canonical Production Topology

```text
Internet (TCP 80 / 443 only)
  -> External HTTPS reverse proxy / managed edge (TLS termination, HTTP->HTTPS redirect)
    -> Host loopback 127.0.0.1:8080
      -> festival-cloud-frontend-1 (Nginx using docker/nginx.festival.conf, 127.0.0.1:8080:8080)
        -> Private Docker network: festival-cloud_default (IPv4 + IPv6 enabled)
          -> backend:3000 (zero host-published ports)
          -> postgres:5432 (zero host-published ports)

Sidecar monitoring stack: festival-monitoring (zero host-published ports)
  -> docker-socket-proxy (monitoring_internal only, read-only Docker socket)
  -> postgres-exporter (monitoring_internal + festival-cloud_default, scrapes postgres:5432)
  -> alloy (monitoring_internal only, HTTP UI bound to container loopback 127.0.0.1:12345)
```

### Canonical vs. Reference Configuration

- **Canonical production stack**: [`../compose.yml`](../compose.yml) paired with [`../../docker/nginx.festival.conf`](../../docker/nginx.festival.conf) is the single source of truth for production container ingress. `frontend` publishes only `127.0.0.1:8080:8080`; `backend` and `postgres` publish no host ports.
- **Host-Nginx reference only**: [`../../nginx/festival.conf`](../../nginx/festival.conf) is a host-level Nginx reference configuration and is **not** used by the containerized `festival-cloud` stack. Do not deploy both in conflict or assume edits to `nginx/festival.conf` affect `festival-cloud-frontend-1`.
- **Monitoring boundary**: [`../monitoring/compose.yml`](../monitoring/compose.yml) publishes zero host ports. None of `3000`, `5432`, `8080`, `9187`, or `12345` may be reachable on any public or wildcard interface.

## Script Execution Order

Run the hardening and operational scripts in the following order:

1. **`01-configure-firewall.sh`** — Configure host UFW (IPv4 + IPv6, default deny incoming/routed, restricted SSH management CIDR, public or edge-allowlisted 80/443, explicit denies for internal ports) and install persistent `DOCKER-USER` iptables/ip6tables forwarding protection via systemd so rules survive host reboots and `systemctl restart docker`.
   - Default mode is `--dry-run` (safe preview, no host mutation).
   - Apply as `root` with `--apply --management-cidr <CIDR>`.
2. **`02-verify-edge-and-ports.sh`** — Modular verification harness covering:
   - `--check-compose`: static audit of `cloud-setup/compose.yml` and `cloud-setup/monitoring/compose.yml` port bindings.
   - `--check-docker`: live inspection of `festival-cloud` and `festival-monitoring` container port bindings.
   - `--check-host`: host UFW IPv6/active status, `DOCKER-USER` DROP enforcement, and `ss -lntup` socket audit.
   - `--edge-url <url>`: external edge probe verifying `/healthz` security headers/status and `404` on all private/internal/diagnostic routes.
   - `--external-host <host>`: external TCP reachability check confirming ports `3000`, `5432`, `8080`, `9187`, and `12345` are unreachable.
3. **`03-rotate-env-secret.sh`** — Controlled rotation workflow for secrets stored in `cloud-setup/.env` and `/opt/monitoring/.env` with safe backups, validation, and service recreation. See [`credential-rotation-runbook.md`](credential-rotation-runbook.md).
4. **`04-disable-tenant-integration.sh`** — Rapid single-tenant isolation script to disable a compromised or misconfigured organization's external integration without affecting other tenants. See [`tenant-disable-runbook.md`](tenant-disable-runbook.md).

## Related Documentation

- [Cloud Host Preparation](../README.md)
- [Host Monitoring Stack](../monitoring/README.md)
- [Credential Rotation Runbook](credential-rotation-runbook.md)
- [Tenant Disable Runbook](tenant-disable-runbook.md)
- [Operator Evidence Template](operator-evidence-template.md)
- [Monitoring Alerts and Synthetics](../monitoring/alerts-and-synthetics.md)
- [Hardening Verification Workflow](../../.github/workflows/hardening-verify.yml)
- [Security Policy and Network Boundary](../../SECURITY.md)
