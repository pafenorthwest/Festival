# Festival Host Monitoring (Grafana Alloy + Grafana Cloud)

Isolated, low-footprint host, container, PostgreSQL 17, and bounded Nginx HTTP metrics stack running outside `/opt/Festival` under `/opt/monitoring`.

## Deployment Sequencing

Deploy this stack **after Stage 4 (`v0.4.3` production rollout) stabilization**. Do not combine initial monitoring installation with an application release.

## Architecture & Isolation Guarantees

- **Isolated runtime directory**: Deployed into `/opt/monitoring` as an independent Docker Compose project attached read-only to the existing `festival-cloud_default` network.
- **Zero host ports**: All 3 containers (`docker-socket-proxy`, `postgres-exporter`, `alloy`) publish `0` host ports. Telemetry flows outbound only over HTTPS `remote_write` to Grafana Cloud.
- **Low RAM footprint**: Designed for low memory overhead on a 2 GB host (136 MB combined container memory ceiling: `16m` proxy, `24m` postgres-exporter, `96m` alloy; `COMPOSE_PARALLEL_LIMIT=1` serial image pulls).
- **Privacy & PII boundary**: Zero log lines, zero client IP addresses, and zero user/order PII leave the host, matching `PrivacyPolicyPage.tsx`. Nginx access logs are parsed locally in Alloy into bounded counters/histograms (`method`, `route_group`, `status_class`) and dropped (`forward_to = []`).
- **Least-privilege Postgres role**: `festival_monitor` holds `pg_monitor` plus `EXECUTE` on a single `SECURITY DEFINER` function `monitoring.operational_counts()` in a dedicated `monitoring` schema. It has zero direct access to `orgs.*` tables and does not affect `--schema=orgs` parity checks.
- **Zero impact on `/opt/Festival`**: Installing or running `/opt/monitoring` never modifies `/opt/Festival` (`git diff --quiet` stays clean) and never alters `cloud-setup/.env` or `cloud-setup/02-validate-env.sh`.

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

1. Succeeds calling `SELECT * FROM monitoring.operational_counts();`
2. Fails with `permission denied` on `SELECT 1 FROM orgs.organizations LIMIT 1;`

### 5. Deploy & Verify Stack

```bash
bash /opt/monitoring/04-deploy-and-verify.sh
```

This validates `/opt/monitoring/.env`, checks the `festival-cloud_default` network, pulls pinned images serially, starts all 3 containers, waits 5 seconds, verifies all 3 are `running` (`Restarting=false`, `RestartCount=0`) with `0` host-published ports, and confirms `/opt/Festival` has a clean Git working tree.

### 6. Configure Alerts, Synthetics, and Dashboard

Follow [`alerts-and-synthetics.md`](alerts-and-synthetics.md) to configure the 8 alert rules, 2 Synthetic Monitoring HTTP probes, and core Grafana dashboard panels.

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
