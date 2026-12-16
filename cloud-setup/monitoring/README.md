# Festival Host Monitoring (Grafana Alloy + Grafana Cloud)

Isolated, low-footprint host, container, PostgreSQL 17, and bounded Nginx HTTP metrics stack running outside `/opt/Festival` under `/opt/monitoring`.

## Deployment Sequencing

Deploy or update this stack independently from application releases so monitoring changes are isolated from application rollouts and rollbacks.

## Architecture & Isolation Guarantees

- **Isolated runtime directory**: Deployed into `/opt/monitoring` as an independent Docker Compose project attached read-only to the existing `festival-cloud_default` network.
- **Zero host ports**: All 3 containers (`docker-socket-proxy`, `postgres-exporter`, `alloy`) publish `0` host ports. Telemetry flows outbound only over HTTPS `remote_write` to Grafana Cloud.
- **Scoped Docker discovery**: `docker-socket-proxy` exposes read-only container and network endpoints (`CONTAINERS: 1`, `NETWORKS: 1`) required by Alloy Docker discovery without mounting the raw Docker socket into Alloy.
- **PostgreSQL 17 exporter compatibility**: Runs `prometheuscommunity/postgres-exporter:v0.17.1` with `--extend.query-path` and `--collector.stat_checkpointer` for PostgreSQL 17 compatibility.
- **Low RAM footprint & bounded buffering**: Designed for low memory overhead on a 2 GB host (232 MiB combined container memory ceiling: `16m` proxy, `24m` postgres-exporter, `192m` alloy; `COMPOSE_PARALLEL_LIMIT=1` serial image pulls). `config.alloy` configures bounded `wal` and `queue_config` limits to protect the 192 MiB Alloy memory cap during `remote_write` interruptions.
- **Privacy & PII boundary**: Zero log lines, zero client IP addresses, and zero user/order PII leave the host, matching `PrivacyPolicyPage.tsx`. Nginx access logs are parsed locally in Alloy into bounded counters/histograms (`method`, `route_group`, `status_class`) and dropped (`forward_to = []`).
- **Least-privilege Postgres role & credential scoping**: `festival_monitor` holds `pg_monitor` plus `EXECUTE` on two `SECURITY DEFINER` functions in a dedicated `monitoring` schema: `monitoring.operational_counts()` and `monitoring.security_counts()` (added in PR `#521`). It has zero direct access to `orgs.*` tables and does not affect `--schema=orgs` parity checks. `FESTIVAL_MONITOR_PASSWORD` is passed only to `postgres-exporter` (never to `alloy` or `docker-socket-proxy`), and `01-postgres-monitor-role.sql` never echoes the password during provisioning or rotation.
- **Zero impact on `/opt/Festival`**: Installing or running `/opt/monitoring` never modifies `/opt/Festival` (`git diff --quiet` stays clean) and never alters `cloud-setup/.env` or `cloud-setup/02-validate-env.sh`.

## Integration Verification & Resource Budget

Representative CI baseline measured end-to-end via `.github/workflows/monitoring-verify.yml` (baseline Run `46668114602` on `ubuntu-latest`) using pinned `grafana/alloy:v1.5.1`, `tecnativa/docker-socket-proxy:0.3.0`, `prometheuscommunity/postgres-exporter:v0.17.1`, and `postgres:17-alpine` (17.12.0):

| Container | Steady Memory | 45s HTTP 503 Outage | Memory Cap | CPU | Notes |
| --- | --- | --- | --- | --- | --- |
| `alloy` | `57.73 MiB` | `59.35 MiB` | `<= 192 MiB` | `0.24%-0.44%` | ~132.6 MiB headroom, `188.0 KiB` WAL disk, `RestartCount=0`, `OOMKilled=false` |
| `postgres-exporter` | `7.77 MiB` | `8.14 MiB` | `<= 24 MiB` | `0.00%` | - |
| `docker-socket-proxy` | `3.35 MiB` | `3.60 MiB` | `<= 16 MiB` | `0.01%-0.02%` | - |
| **Combined stack** | **`~68.9 MiB`** | **`~71.1 MiB`** | **`<= 232 MiB`** | - | All containers healthy, `0` host ports |

- **60-second PostgreSQL query overhead**: `SELECT * FROM monitoring.operational_counts();` under representative seeded load (2,000 `orgs.shopify_webhook_deliveries` rows + 10 `orgs.schema_migrations` rows) measured `0.041 ms` planning time and `4.050 ms` execution time (`shared hit=584`).
- **Remote-write queue headroom**: Bounded `wal` (`30m` truncate/max keepalive) and `queue_config` (`capacity=2500`, `max_shards=2`, `max_samples_per_send=500`, `max_backoff=30s`, `retry_on_http_429=true`) survived a 45s HTTP 503 `remote_write` interruption (`rejected=6`) and drained buffered samples cleanly on recovery (`forwarded=12 -> 19`).

## Run in Order

### 1. Create Grafana Cloud Stack & Write-Only Token

1. Create or open your **Grafana Cloud Free** stack.
2. In **My Account -> Access Policies**, create a dedicated token scoped strictly to `metrics:write` (no read, logs, or admin scopes).
3. Copy the Prometheus **Remote Write Endpoint URL** (`https://prometheus-.../api/prom/push`) and **Username** (numeric ID).

### 2. Install Monitoring Stack to `/opt/monitoring`

Run from the host as `webadmin` (or a user with permissions to create `/opt/monitoring`):

```bash
bash /opt/Festival/cloud-setup/monitoring/01-install-monitoring.sh
```

This copies the stack files into `/opt/monitoring` with safe permissions (`0644` for container-mounted configs `config.alloy` and `queries.yaml`, `0640` for other configs/SQL/docs, `0750` for scripts) and never overwrites an existing `/opt/monitoring/.env`.

### 3. Create & Validate `/opt/monitoring/.env`

```bash
cp /opt/monitoring/.env.example /opt/monitoring/.env
chmod 600 /opt/monitoring/.env
```

Edit `/opt/monitoring/.env` and set all 5 required variables:

- `FESTIVAL_MONITOR_PASSWORD` (unique random password, >= 20 chars, no whitespace/`$`/`#`/quotes/`\`)
- `GRAFANA_CLOUD_PROM_URL` (`https://.../api/prom/push`)
- `GRAFANA_CLOUD_PROM_USER` (Grafana Cloud Prometheus username)
- `GRAFANA_CLOUD_METRICS_TOKEN` (`metrics:write`-only token, >= 20 chars, distinct from `FESTIVAL_MONITOR_PASSWORD`)
- `MONITORING_INSTANCE_LABEL` (e.g., `festival-prod-01`)

Validate without printing secrets:

```bash
bash /opt/monitoring/02-validate-env.sh
```

### 4. Provision Least-Privilege Postgres 17 Role

```bash
bash /opt/monitoring/03-apply-postgres-role.sh
```

This applies `01-postgres-monitor-role.sql` against `festival-cloud-postgres-1` (`festival_octv3_db`), then verifies that `festival_monitor`:

1. Succeeds calling `SELECT * FROM monitoring.operational_counts();` and `SELECT * FROM monitoring.security_counts();`
2. Fails with `permission denied` on `SELECT 1 FROM orgs.organizations LIMIT 1;`

### 5. Deploy & Verify Stack

```bash
bash /opt/monitoring/04-deploy-and-verify.sh
```

This validates `/opt/monitoring/.env`, checks the `festival-cloud_default` network, pulls pinned images serially, starts all 3 containers, waits 5 seconds, verifies all 3 are `running` (`Restarting=false`, `RestartCount=0`) with `0` host-published ports, and confirms `/opt/Festival` has a clean Git working tree.

### 6. Configure Alerts, Synthetics, Dashboard, and Triage Runbooks

Follow [`alerts-and-synthetics.md`](alerts-and-synthetics.md) to configure the 10 operational alert rules, 2 Synthetic Monitoring HTTP probes, security alert rules, and Section 5 alert triage runbooks (PR `#529`). Shipped assets in this directory include:

- [`dashboards/festival-production-overview.json`](dashboards/festival-production-overview.json) — importable Grafana production overview dashboard (PR `#526`/`#530`).
- [`security-alert-rules.yml`](security-alert-rules.yml) and [`security-alert-rules.test.yml`](security-alert-rules.test.yml) — versioned PromQL security alert rules and `promtool` unit tests (PR `#521`).
- [`alerts-and-synthetics.md`](alerts-and-synthetics.md) — PromQL queries, synthetic checks, security alerting procedures, and Section 5 alert triage runbooks (PR `#529`).

## Credential Rotation

### Rotate Grafana Cloud `metrics:write` Token

1. Generate a new `metrics:write` token in Grafana Cloud.
2. Update `GRAFANA_CLOUD_METRICS_TOKEN` in `/opt/monitoring/.env`.
3. Re-validate and recreate Alloy:
   ```bash
   bash /opt/monitoring/02-validate-env.sh
   docker compose --env-file /opt/monitoring/.env -f /opt/monitoring/compose.yml up -d --force-recreate alloy
   ```
4. Revoke the old token in Grafana Cloud.

### Rotate `FESTIVAL_MONITOR_PASSWORD`

1. Update `FESTIVAL_MONITOR_PASSWORD` in `/opt/monitoring/.env`.
2. Re-apply the Postgres role password and recreate `postgres-exporter`:
   ```bash
   bash /opt/monitoring/03-apply-postgres-role.sh
   docker compose --env-file /opt/monitoring/.env -f /opt/monitoring/compose.yml up -d --force-recreate postgres-exporter
   ```

## Teardown

Stop and remove the monitoring containers without touching Festival services or data volumes:

```bash
docker compose --env-file /opt/monitoring/.env -f /opt/monitoring/compose.yml down --remove-orphans
```

To also remove the Postgres monitoring schema and role:

```bash
docker exec -i festival-cloud-postgres-1 psql -U festivaladmin -d festival_octv3_db -v ON_ERROR_STOP=1 <<'SQL'
DROP SCHEMA IF EXISTS monitoring CASCADE;
DROP ROLE IF EXISTS festival_monitor;
SQL
```

## Related Documentation

- [Cloud Host Preparation (`cloud-setup/README.md`)](../README.md)
- [Production Edge and Network Hardening (`cloud-setup/hardening/README.md`)](../hardening/README.md)
- [Credential Rotation Runbook (`cloud-setup/hardening/credential-rotation-runbook.md`)](../hardening/credential-rotation-runbook.md)
- [Hardening Verification Workflow (`.github/workflows/hardening-verify.yml`)](../../.github/workflows/hardening-verify.yml)
- [Security Policy (`SECURITY.md`)](../../SECURITY.md)
