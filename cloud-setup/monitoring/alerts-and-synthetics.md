# Grafana Cloud Alerts, Synthetics, and Dashboard Queries

Copy-paste reference for Grafana Cloud Alerting, Synthetic Monitoring, and core dashboard panels backed by the isolated `/opt/monitoring` Grafana Alloy stack.

> **Metric prefix note**: Grafana Alloy's `loki.process` `stage.metrics` with `prefix = "festival_"` exports `festival_http_requests_total` and `festival_http_request_duration_seconds_bucket` (or `loki_process_custom_festival_http_*` depending on Alloy version). Verify the exact series name in **Grafana Explore -> Metrics** after initial deployment and substitute if prefixed.

---

## 1. Alert Rules (Issue #459)

Configure these 12 alert rules in **Grafana Cloud -> Alerting -> Alert rules**:

| # | Alert Name | Condition | For (`Pending`) | Severity |
|---|------------|-----------|-----------------|----------|
| 1 | External Edge Health Probe Down | `/healthz != 200` (Nginx/TLS edge only) | `2m` | Critical |
| 2 | Landing API Dependency Probe Down | `/api/organizations/pafe/landing != 200` | `2m` | Critical |
| 3 | HTTP 5xx Error Ratio High | `5xx > 1%` (sustained traffic) | `5m` | Critical |
| 4 | Sparse / Low-Traffic HTTP 5xx Detected | `>= 1` 5xx in `10m` (new or incremented series) | `0m` | Warning |
| 5 | HTTP p95 Latency High | `p95 > 1.5s` | `5m` | Warning |
| 6 | PostgreSQL Connections High | `> 150 / 200` | `2m` | Warning |
| 7 | Shopify Webhook Failures | `failed > 0` | `1m` | Critical |
| 8 | Host Disk Usage High | `> 80%` | `5m` | Warning |
| 9 | Host Free RAM Low | `< 512 MiB` | `5m` | Warning |
| 10 | TLS Certificate Expiring Soon | `< 14d` | `1h` | Warning |
| 11 | `UpstreamDnsFailoverActive` | `> 5` failover events in `15m` | `0m` | Warning |
| 12 | `UpstreamDnsFailoverExhausted` | `> 0` lease exhaustions in `5m` | `0m` | Critical |

### Rule 1 — External Edge Health Probe Down (`/healthz != 200`, `2m`, Critical)

Monitors Nginx/TLS edge availability only (`/healthz` returns a static `200` directly from Nginx without reaching the backend or PostgreSQL).

```promql
probe_success{job="festival-healthz"} == 0
or
probe_http_status_code{job="festival-healthz"} != 200
```

### Rule 2 — Landing API Dependency Probe Down (`/api/organizations/pafe/landing != 200`, `2m`, Critical)

Exercises `Nginx -> Backend -> PostgreSQL` end-to-end so backend or database outages trigger an immediate Critical alert even when `/healthz` continues returning `200`.

```promql
probe_success{job="festival-pafe-landing"} == 0
or
probe_http_status_code{job="festival-pafe-landing"} != 200
```

### Rule 3 — HTTP 5xx Error Ratio High (`5xx > 1%`, `5m`, Critical)

Covers sustained traffic where 5xx responses exceed 1% of total requests over a 5-minute window.

```promql
(
  sum(rate(festival_http_requests_total{status_class="5xx"}[5m]))
  /
  clamp_min(sum(rate(festival_http_requests_total[5m])), 1e-9)
) > 0.01
```

*(If prefixed by Alloy, use `loki_process_custom_festival_http_requests_total`.)*

### Rule 4 — Sparse / Low-Traffic HTTP 5xx Detected (`>= 1` 5xx in `10m`, `0m`, Warning)

Complements Rule 3 for quiet routes where a single 5xx creates a brand-new counter series at `1` (where `rate()`/`increase()` alone would return `0` until a second increment arrives).

```promql
(
  sum(increase(festival_http_requests_total{status_class="5xx"}[10m])) >= 1
)
or
(
  sum(
    festival_http_requests_total{status_class="5xx"}
    unless
    (festival_http_requests_total{status_class="5xx"} offset 10m)
  ) >= 1
)
```

With `max_idle_duration = "24h"` configured in `config.alloy`, the `unless ... offset 10m` clause catches a newly created 5xx series immediately while `increase(...[10m]) >= 1` catches subsequent increments on existing series. The alert resolves cleanly after 10 minutes with no further 5xx responses.

*(If prefixed by Alloy, use `loki_process_custom_festival_http_requests_total`.)*

### Rule 5 — HTTP Latency (`p95 > 1.5s`, `5m`, Warning)

```promql
histogram_quantile(
  0.95,
  sum by (le) (rate(festival_http_request_duration_seconds_bucket[5m]))
) > 1.5
```

*(If prefixed by Alloy, use `loki_process_custom_festival_http_request_duration_seconds_bucket`.)*

### Rule 6 — Postgres Connections (`> 150 / 200`, `2m`, Warning)

```promql
sum(pg_stat_database_numbackends) > 150
or
(sum(pg_stat_database_numbackends) / max(pg_settings_max_connections)) > 0.75
```

### Rule 7 — Shopify Webhook Failures (`failed shopify_webhook_deliveries > 0`, `1m`, Critical)

```promql
festival_operational_failed_shopify_webhooks > 0
```

### Rule 8 — Host Disk Usage (`> 80%`, `5m`, Warning)

```promql
(
  1 - (
    node_filesystem_avail_bytes{mountpoint="/",fstype!~"tmpfs|overlay"}
    /
    node_filesystem_size_bytes{mountpoint="/",fstype!~"tmpfs|overlay"}
  )
) * 100 > 80
```

### Rule 9 — Host Free RAM (`< 512 MiB`, `5m`, Warning)

```promql
node_memory_MemAvailable_bytes < 512 * 1024 * 1024
```

### Rule 10 — TLS Certificate Expiry (`< 14d`, `1h`, Warning)

```promql
(probe_ssl_earliest_cert_expiry{job="festival-healthz"} - time()) < 14 * 86400
```

### Rule 11 — `UpstreamDnsFailoverActive` (`> 5` failover events in `15m`, `0m`, Warning)

Versioned in `cloud-setup/monitoring/upstream-dns-alert-rules.yml`. Surfaces silent IPv6/Anycast upstream degradation where DNS failover is actively masking transport failures.

```promql
sum(increase(festival_upstream_dns_failover_total[15m])) > 5
```

### Rule 12 — `UpstreamDnsFailoverExhausted` (`> 0` lease exhaustions in `5m`, `0m`, Critical)

Versioned in `cloud-setup/monitoring/upstream-dns-alert-rules.yml`. Fires immediately when all candidate upstream DNS addresses/leases are exhausted and requests cannot reach the upstream service.

```promql
sum(increase(festival_upstream_dns_lease_exhausted_total[5m])) > 0
```

---

## 2. Grafana Cloud Synthetic Monitoring Checks

Configure two HTTP checks in **Grafana Cloud -> Testing & synthetics -> Synthetics -> Checks**:

1. **Health Endpoint (`festival-healthz`)**
   - **Type**: HTTP (`GET`)
   - **Target**: `https://artsfestival.online/healthz`
   - **Job**: `festival-healthz`
   - **Frequency**: `60s`
   - **Timeout**: `5s`
   - **Valid Status Codes**: `200`
   - **TLS**: Validate SSL certificate enabled (emits `probe_ssl_earliest_cert_expiry`)
   - **Probes**: 2–3 North America probes

2. **Public Landing API (`festival-pafe-landing`)**
   - **Type**: HTTP (`GET`)
   - **Target**: `https://artsfestival.online/api/organizations/pafe/landing`
   - **Job**: `festival-pafe-landing`
   - **Frequency**: `60s`
   - **Timeout**: `10s`
   - **Valid Status Codes**: `200`
   - **TLS**: Validate SSL certificate enabled
   - **Probes**: 2 North America probes

### Auto-Provisioned Default Rule (`ProbeFailedExecutionsTooHigh [5m]`)

Grafana Cloud Synthetic Monitoring auto-provisions a default alert rule named `ProbeFailedExecutionsTooHigh [5m]` in the `Grafana Synthetic Monitoring` folder. Because it fires on a single probe failure within 5 minutes, transient single-region probe hiccups or Cloudflare edge blips cause noisy Firing/Resolved bursts even when custom Rules 1 & 2 (`for: 2m`) remain `Normal`. Either tune the rule to require multi-probe failures or `>= 2–3` failures in the window, or unroute/mute it from Telegram and email contact points in favor of custom Rules 1 & 2.

---

## 3. Core Grafana Dashboard Panel Queries

An importable Grafana dashboard JSON containing all panels below is available at `dashboards/festival-production-overview.json`.

### Host Resources

- **CPU Usage (%)**:
  ```promql
  100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)
  ```
- **Available RAM (Bytes)**:
  ```promql
  node_memory_MemAvailable_bytes
  ```
- **Root Disk Used (%)**:
  ```promql
  (1 - (node_filesystem_avail_bytes{mountpoint="/",fstype!~"tmpfs|overlay"} / node_filesystem_size_bytes{mountpoint="/",fstype!~"tmpfs|overlay"})) * 100
  ```

### Container Resources (cAdvisor)

- **Container CPU Usage (cores)**:
  ```promql
  sum by (name) (rate(container_cpu_usage_seconds_total{name!=""}[5m]))
  ```
- **Container Working Set Memory (Bytes)**:
  ```promql
  container_memory_working_set_bytes{name!=""}
  ```

### Frontend Nginx HTTP Metrics

- **Requests per Second (RPS) by Route Group**:
  ```promql
  sum by (route_group) (rate(festival_http_requests_total[5m]))
  ```
- **Latency Quantiles (p50 / p95 / p99)**:
  ```promql
  histogram_quantile(0.50, sum by (le) (rate(festival_http_request_duration_seconds_bucket[5m])))
  histogram_quantile(0.95, sum by (le) (rate(festival_http_request_duration_seconds_bucket[5m])))
  histogram_quantile(0.99, sum by (le) (rate(festival_http_request_duration_seconds_bucket[5m])))
  ```
- **4xx / 5xx Error Rate (RPS)**:
  ```promql
  sum by (status_class) (rate(festival_http_requests_total{status_class=~"4xx|5xx"}[5m]))
  ```

### PostgreSQL & Operational Gauges

- **Active Connections vs `max_connections`**:
  ```promql
  sum(pg_stat_database_numbackends)
  max(pg_settings_max_connections)
  ```
- **Applied SQL Migrations**:
  ```promql
  festival_operational_applied_migrations
  ```
- **Failed Shopify Webhooks**:
  ```promql
  festival_operational_failed_shopify_webhooks
  ```
- **Pending Shopify Webhooks**:
  ```promql
  festival_operational_pending_shopify_webhooks
  ```
- **Running Class Checkouts**:
  ```promql
  festival_operational_running_class_checkouts
  ```
- **Recovery-Required Class Checkouts**:
  ```promql
  festival_operational_recovery_required_class_checkouts
  ```

### Upstream DNS Failover & Customer/Checkout Correlation

- **Upstream DNS Failover Events (15m)**:
  ```promql
  sum by (family, code, outcome) (increase(festival_upstream_dns_failover_total[15m]))
  ```
- **Upstream DNS Lease Exhaustions (5m)**:
  ```promql
  sum by (policy) (increase(festival_upstream_dns_lease_exhausted_total[5m]))
  ```
- **Customer & Checkout 4xx / 5xx Rate (RPS)**:
  ```promql
  sum by (route_group, status_class) (rate(festival_http_requests_total{route_group=~"/api/customer|/api/checkout", status_class=~"4xx|5xx"}[5m]))
  ```

---

## 4. Security Alerting & Synthetic Verification (Issue #95)

Security alert rules are versioned in `cloud-setup/monitoring/security-alert-rules.yml` and unit-tested with `promtool test rules` via `cloud-setup/monitoring/security-alert-rules.test.yml`. All rules carry `owner: platform-security-ops` and route responders to the [`cloud-setup/hardening/`](../hardening/README.md) runbooks.

> **Privacy & cardinality invariant**: `loki.process "nginx_security_metrics"` in `config.alloy` never captures `$remote_addr`, drops non-security (`security_event="none"`) log lines, and emits only bounded `route_group` and `security_event` labels on `festival_http_security_events_total` (or `loki_process_custom_festival_http_security_events_total` if prefixed by Alloy). Zero log lines leave the host.

### Security Alert Rules (`festival_security_alerts`)

| # | Alert Name | Signal Source | Trigger Condition | For | Severity | Owner & Runbook |
|---|------------|---------------|-------------------|-----|----------|-----------------|
| 1 | `AuthFailureBurstDetected` | Nginx (`festival_http_security_events_total`) | `>= 10` HTTP `401` on `/api/*` in `5m` | `1m` | Warning | `platform-security-ops` -> [Hardening README](../hardening/README.md), [Credential Rotation](../hardening/credential-rotation-runbook.md) |
| 2 | `CsrfOrCrossTenantDenialBurstDetected` | Nginx + Postgres (`monitoring.security_counts()`) | `>= 5` HTTP `403` on `/api/*` in `5m` or `shopify_ownership_conflict_tenants > 0` | `1m` | Critical | `platform-security-ops` -> [Hardening README](../hardening/README.md), [Tenant Disable](../hardening/tenant-disable-runbook.md) |
| 3 | `WebhookHmacFailureDetected` | Nginx (`festival_http_security_events_total`) | `>= 1` HTTP `401` on `/api/shopify/webhooks/*` in `10m` | `0m` | Critical | `platform-security-ops` -> [Credential Rotation](../hardening/credential-rotation-runbook.md), [Tenant Disable](../hardening/tenant-disable-runbook.md) |
| 4 | `WebhookReplayOrConflictDetected` | Nginx + Postgres (`monitoring.security_counts()`) | `>= 1` HTTP `409` on `/api/shopify/webhooks/*` in `10m` or `delta(webhook_replayed_deliveries[15m]) >= 1` | `0m` | Warning | `platform-security-ops` -> [Hardening README](../hardening/README.md), [Tenant Disable](../hardening/tenant-disable-runbook.md) |
| 5 | `ShopifyScopeDriftDetected` | Postgres (`monitoring.security_counts()`) | `shopify_scope_drift_tenants > 0` | `2m` | Critical | `platform-security-ops` -> [Tenant Disable](../hardening/tenant-disable-runbook.md), [Credential Rotation](../hardening/credential-rotation-runbook.md) |
| 6 | `CustomerTokenRefreshFailureDetected` | Postgres (`monitoring.security_counts()`) | `customer_account_failed_integrations > 0` or `recent_revoked_customer_sessions_15m >= 5` | `2m` | Warning | `platform-security-ops` -> [Credential Rotation](../hardening/credential-rotation-runbook.md), [Tenant Disable](../hardening/tenant-disable-runbook.md) |
| 7 | `UnusualFinancialActivityDetected` | Postgres (`security_counts()` + `operational_counts()`) | `suspicious_financial_decisions_24h > 0`, `recovery_required_class_checkouts > 0`, `failed_refund_events > 0`, or `recent_billing_adjustments_1h >= 5` | `1m` | Critical | `platform-security-ops` -> [Tenant Disable](../hardening/tenant-disable-runbook.md), [Credential Rotation](../hardening/credential-rotation-runbook.md) |
| 8 | `ReconciliationMismatchOrFailureDetected` | Postgres (`monitoring.security_counts()`) | `failed_reconciliation_runs_24h > 0` or `reconciliation_needs_review_decisions > 0` | `2m` | Warning | `platform-security-ops` -> [Hardening README](../hardening/README.md), [Credential Rotation](../hardening/credential-rotation-runbook.md) |

### Safe Synthetic Verification Procedures

1. **Deterministic PromQL Rule Unit Tests (Offline / CI)**:
   Run `promtool test rules` against `security-alert-rules.yml` and `security-alert-rules.test.yml` using the pinned Prometheus image:
   ```bash
   docker run --rm --entrypoint /bin/promtool \
     -v "$PWD/cloud-setup/monitoring:/rules:ro" \
     prom/prometheus:v3.1.0 \
     test rules /rules/security-alert-rules.test.yml
   ```
   Confirms zero false positives on healthy baseline series and exact firing thresholds/durations for all 8 alerts.

2. **Staging Edge Security Counter Verification (Non-Destructive)**:
   - Against a staging host only, send a single signed-invalid request to `/api/shopify/webhooks/orders-paid` (expects HTTP `401`) and verify `festival_http_security_events_total{route_group="/api/shopify/webhooks",security_event="webhook_hmac_failure"}` increments without logging client IP labels.
   - Confirm `WebhookHmacFailureDetected` transitions to `Firing` and auto-resolves after the `10m` window with no further `401` events.

3. **PostgreSQL Security Exporter Verification (Read-Only)**:
   - Execute `SELECT * FROM monitoring.security_counts();` as `festival_monitor` and verify all 10 `festival_security_*` gauges appear on `postgres-exporter:9187/metrics` with zero `orgs.*` direct table grants.
   - Never inject synthetic production rows into financial, refund, or billing tables; validate DB-backed alert firing exclusively via `promtool test rules` or isolated staging fixtures.

---

## 5. Alert Triage & Resolution Runbook

### Auto-Resolution vs Manual Controls

- **Auto-resolution**: Alerts automatically clear and send a `[RESOLVED]` notification once the evaluated metric returns to healthy for the configured window.
- **Silence**: Open **Alerting -> Silences -> New silence** in Grafana Cloud to mute notifications temporarily during planned maintenance or active incident triage while keeping evaluation running.
- **Pause rule evaluation**: Open **Alerting -> Alert rules -> `<rule>` -> Pause evaluation** to stop a rule from evaluating if its metric source is noisy, misconfigured, or broken.
- **Sticky operational gauges**: Rule 7 (`festival_operational_failed_shopify_webhooks`) reads persistent database state and remains firing until every failed row in `orgs.shopify_webhook_deliveries` is reconciled and updated out of `status = 'failed'`.

### Runbook 1: External Edge Health Probe Down

- **Likely cause**: The external HTTPS reverse proxy / managed TLS edge is down or failing TLS/config reload, `festival-cloud-frontend-1` (internal HTTP Nginx listening only on loopback `127.0.0.1:8080`) is stopped, crashed, or failing internal proxy/config reload, host firewall/port 443 is blocked, or a DNS/upstream network outage occurred.
- **Check commands**:
  ```bash
  docker ps -a --filter name=festival-cloud-frontend-1
  docker logs --tail 100 festival-cloud-frontend-1
  curl -i --max-time 5 http://127.0.0.1:8080/healthz
  curl -i --max-time 5 https://artsfestival.online/healthz
  ```
- **Resolution / recovery steps**: Validate internal Nginx configuration (`docker exec festival-cloud-frontend-1 nginx -t`) and reload or restart `festival-cloud-frontend-1` if `127.0.0.1:8080/healthz` is unhealthy. If loopback is healthy but HTTPS fails, inspect and reload the external reverse proxy / managed TLS edge and verify TLS certificates and host firewall rules allow HTTPS traffic.

### Runbook 2: Landing API Dependency Probe Down

- **Likely cause**: `festival-cloud-backend-1` crashed, hung, or lost connectivity to `festival-cloud-postgres-1`, or a bad deployment broke `/api/organizations/pafe/landing`.
- **Check commands**:
  ```bash
  docker ps -a --filter name=festival-cloud-
  docker logs --tail 150 festival-cloud-backend-1
  docker exec festival-cloud-postgres-1 pg_isready -U festivaladmin -d festival_octv3_db
  curl -i --max-time 10 https://artsfestival.online/api/organizations/pafe/landing
  ```
- **Resolution / recovery steps**: Inspect backend stack traces and Postgres readiness. Restart `festival-cloud-backend-1` (or `festival-cloud-postgres-1` if down), or roll back the latest release if a regression introduced the failure.

### Single-Region / Cloudflare Edge Timeout Triage

When `ProbeFailedExecutionsTooHigh [5m]` fires or a single probe region times out while other regions stay healthy (or custom Rules 1 & 2 remain `Normal`), verify whether requests reached origin or stalled on the probe/Cloudflare edge path:

- **Loki synthetic logs**: Query synthetic probe logs with `probe_success="0"` and inspect `probe` location, `err`, and phase timings (`dnsDone`, `connectDone`, `tlsDone`, `responseStart`) to identify which stage timed out and whether failures are isolated to one region.
- **Origin correlation**:
  ```
  docker logs --since 15m festival-cloud-frontend-1 | grep -E '/healthz|/api/organizations/pafe/landing'
  stat -c '%y %n' /var/log/nginx/error.log
  ```
  If `festival-cloud-frontend-1` has no errors or elevated latency at the probe failure timestamp and host `/var/log/nginx/error.log` mtime did not change, the request stalled between the synthetic probe and Cloudflare edge rather than at origin.

### Runbook 3: HTTP 5xx Error Ratio High

- **Likely cause**: Sustained backend exceptions, database query failures or pool exhaustion, or upstream `502`/`504` timeouts from `festival-cloud-frontend-1` to `festival-cloud-backend-1`.
- **Check commands**:
  ```bash
  docker logs --tail 200 festival-cloud-backend-1
  docker logs --tail 200 festival-cloud-frontend-1 | grep -E ' 5[0-9]{2} '
  docker stats --no-stream festival-cloud-frontend-1 festival-cloud-backend-1 festival-cloud-postgres-1
  ```
- **Resolution / recovery steps**: Identify the failing route and root exception in backend logs, check Postgres health/locks, roll back any recent bad deploy, and confirm 5xx rate drops below 1% so the alert auto-resolves.

### Runbook 4: Sparse HTTP 5xx Detected

- **Likely cause**: Isolated backend error on a low-traffic route, transient upstream timeout, or malformed edge request causing an unhandled exception.
- **Check commands**:
  ```bash
  docker logs --since 15m festival-cloud-frontend-1 | grep -E ' 5[0-9]{2} '
  docker logs --since 15m festival-cloud-backend-1
  ```
- **Resolution / recovery steps**: Correlate the timestamp and route from Nginx logs with the matching stack trace in `festival-cloud-backend-1`. File a bug or deploy a targeted fix; if no further 5xx responses occur, the alert auto-resolves after 10 minutes.

### Runbook 5: HTTP p95 Latency High

- **Likely cause**: Slow or unindexed PostgreSQL queries, lock contention, CPU/memory pressure on `festival-cloud-backend-1`, or slow third-party API calls (e.g., Shopify).
- **Check commands**:
  ```bash
  docker stats --no-stream festival-cloud-frontend-1 festival-cloud-backend-1 festival-cloud-postgres-1
  docker exec festival-cloud-postgres-1 psql -U festivaladmin -d festival_octv3_db -c "SELECT pid, now() - query_start AS duration, state, left(query, 120) FROM pg_stat_activity WHERE state <> 'idle' ORDER BY duration DESC LIMIT 10;"
  ```
- **Resolution / recovery steps**: Terminate runaway queries (`pg_cancel_backend(pid)`) if blocking traffic, inspect slow endpoints in Grafana dashboards, and address missing indexes, pool limits, or upstream timeouts.

### Runbook 6: PostgreSQL Connections High

- **Likely cause**: Connection leak in `festival-cloud-backend-1`, traffic spike exceeding pool sizing, or idle-in-transaction sessions accumulating toward `max_connections` (`200`).
- **Check commands**:
  ```bash
  docker exec festival-cloud-postgres-1 psql -U festivaladmin -d festival_octv3_db -c "SELECT state, count(*) FROM pg_stat_activity GROUP BY state ORDER BY count DESC;"
  docker exec festival-cloud-postgres-1 psql -U festivaladmin -d festival_octv3_db -c "SELECT pid, usename, application_name, state, now() - state_change AS age FROM pg_stat_activity WHERE state = 'idle in transaction' ORDER BY age DESC LIMIT 10;"
  ```
- **Resolution / recovery steps**: Cancel or terminate stuck `idle in transaction` sessions, verify backend connection pool caps, and restart `festival-cloud-backend-1` if connections remain leaked.

### Runbook 7: Shopify Webhook Failures

- **Likely cause**: Processing error, schema mismatch, transient database error, or payload issue recorded as `status = 'failed'` in `orgs.shopify_webhook_deliveries`.
- **Check commands**:
  ```bash
  docker exec festival-cloud-postgres-1 psql -U festivaladmin -d festival_octv3_db -c "SELECT id, topic, status, attempt_count, last_error, updated_at FROM orgs.shopify_webhook_deliveries WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 20;"
  docker logs --tail 200 festival-cloud-backend-1 | grep -i shopify
  ```
- **Resolution / recovery steps**: Inspect `last_error` and backend logs, fix the root cause, and replay or manually reconcile the affected order/event. Update the reconciled row out of `status = 'failed'` so the sticky gauge returns to `0` and auto-resolves.

### Runbook 8: Host Disk Usage High

- **Likely cause**: Unpruned Docker images/build cache/volumes, large container logs, or accumulated database backups on `/`.
- **Check commands**:
  ```bash
  df -h /
  docker system df
  du -xh --max-depth=2 /var/lib/docker /opt 2>/dev/null | sort -hr | head -n 20
  ```
- **Resolution / recovery steps**: Reclaim space safely with `docker image prune -f` and `docker builder prune -f` (never prune active Postgres volumes), rotate or trim oversized logs/backups, and confirm root filesystem usage drops below 80%.

### Runbook 9: Host Free RAM Low

- **Likely cause**: Memory growth or leak in `festival-cloud-backend-1`, oversized Postgres `shared_buffers`/`work_mem`, or runaway host/monitoring process.
- **Check commands**:
  ```bash
  free -h
  docker stats --no-stream --format "table {{.Name}}\t{{.MemUsage}}\t{{.MemPerc}}"
  ps aux --sort=-%mem | head -n 15
  ```
- **Resolution / recovery steps**: Identify the top memory consumer, capture diagnostics/logs if `festival-cloud-backend-1` is leaking, restart the offending container if needed, and tune container memory limits or Postgres memory settings to prevent OOM kills.

### Runbook 10: TLS Certificate Expiring Soon

- **Likely cause**: Certbot/ACME automated renewal timer failed, port 80 challenge blocked, or the external reverse proxy / managed TLS edge did not reload after certificate renewal (`festival-cloud-frontend-1` listens only on loopback HTTP `127.0.0.1:8080` and does not terminate TLS).
- **Check commands**:
  ```bash
  openssl s_client -servername artsfestival.online -connect artsfestival.online:443 </dev/null 2>/dev/null | openssl x509 -noout -dates -subject
  systemctl status certbot.timer --no-pager
  ```
- **Resolution / recovery steps**: Run a renewal check (`certbot renew --dry-run`), execute `certbot renew` once the challenge succeeds, reload the external reverse proxy / managed TLS edge so it serves the renewed certificate (only reload `festival-cloud-frontend-1` via `docker exec festival-cloud-frontend-1 nginx -s reload` if internal HTTP proxy configuration changed), and confirm the served certificate expiry date is refreshed.

### Runbook 11: Upstream DNS Failover Active

- **Alert threshold & why it matters**: Fires (`Warning`) when `sum(increase(festival_upstream_dns_failover_total[15m])) > 5` (rule defined in `cloud-setup/monitoring/upstream-dns-alert-rules.yml`). Even when automatic failover keeps requests succeeding, sustained failover activity signals silent IPv6 or Cloudflare/Shopify Anycast edge degradation and triggers Eric's revisit conditions (re-evaluating host egress routing, IPv6 configuration, or the failover policy before failover masks a larger outage or triggers WAF/IP-affinity issues).
- **Check commands**:
  ```bash
  # Inspect live backend upstreamDnsFailover counters (recovered, exhausted, leaseEvicted)
  docker exec festival-cloud-backend-1 sh -c 'curl -sS -H "X-Festival-Runtime-Token: $FESTIVAL_RUNTIME_TOKEN" http://127.0.0.1:3000/api/internal/metrics' | jq '.upstreamDnsFailover'

  # Inspect recent backend failover log events
  docker logs --since 20m festival-cloud-backend-1 | grep -iE 'dns|failover|upstream'

  # Correlate with Nginx 4xx/5xx on /api/customer and /api/checkout (detect Shopify/Cloudflare WAF blocks or IP-affinity regressions)
  docker logs --since 20m festival-cloud-frontend-1 | grep -E ' /api/(customer|checkout)' | grep -E ' [45][0-9]{2} '
  ```
- **Resolution / recovery steps**:
  1. Check `upstreamDnsFailover` counters from `/api/internal/metrics`: review `recovered`, `exhausted`, and `leaseEvicted` alongside the Grafana **Upstream DNS Failover & Customer/Checkout Correlation** row to see whether failures are concentrated on IPv6 (`family="6"`) or specific socket error codes (`code`).
  2. Correlate failover spikes against **Customer & Checkout 4xx / 5xx Rate (RPS)**. A simultaneous rise in `403`/`429` or `5xx` on `/api/customer` or `/api/checkout` indicates Shopify/Cloudflare WAF blocking or IP-affinity regressions caused by switching upstream edge IPs.
  3. **Emergency rollback / kill-switch**: If failover itself is causing IP-affinity or WAF regressions, set `CUSTOMER_DNS_FAILOVER_POLICY=none` in the backend environment configuration and recreate `festival-cloud-backend-1` (`docker compose up -d --force-recreate backend`) to immediately disable failover.
  4. If failover is cleanly mitigating an upstream IPv6/Anycast blip without 4xx/5xx impact, monitor for auto-resolution and log the incident against Eric's revisit criteria if it recurs.

### Runbook 12: Upstream DNS Failover Exhausted

- **Alert threshold & why it matters**: Fires (`Critical`, `0m`) when `sum(increase(festival_upstream_dns_lease_exhausted_total[5m])) > 0` (rule defined in `cloud-setup/monitoring/upstream-dns-alert-rules.yml`). Lease exhaustion means every candidate upstream IP/address family failed or was evicted and requests are facing total upstream unreachability (immediate user-facing failures on customer/checkout flows).
- **Check commands**:
  ```bash
  # Inspect backend upstreamDnsFailover counters (exhausted, leaseEvicted, recovered)
  docker exec festival-cloud-backend-1 sh -c 'curl -sS -H "X-Festival-Runtime-Token: $FESTIVAL_RUNTIME_TOKEN" http://127.0.0.1:3000/api/internal/metrics' | jq '.upstreamDnsFailover'

  # Check backend logs for upstream connection errors and DNS resolution failures
  docker logs --since 15m festival-cloud-backend-1 | grep -iE 'dns|failover|exhausted|ECONN|ETIMEDOUT|ENOTFOUND'

  # Correlate with Nginx 4xx/5xx on /api/customer and /api/checkout
  docker logs --since 15m festival-cloud-frontend-1 | grep -E ' /api/(customer|checkout)' | grep -E ' [45][0-9]{2} '

  # Verify host/container DNS resolution and direct egress connectivity
  docker exec festival-cloud-backend-1 getent ahosts shopify.com
  ```
- **Resolution / recovery steps**:
  1. Confirm from `/api/internal/metrics` (`upstreamDnsFailover.exhausted`, `leaseEvicted`, `recovered`) and backend logs whether the failure is host DNS resolver outage, egress firewall/network outage, or upstream Shopify/Cloudflare outage.
  2. Correlate with **Customer & Checkout 4xx / 5xx Rate (RPS)** in Grafana and Nginx logs to assess customer impact and check for WAF/IP-affinity rejection patterns.
  3. **Emergency rollback / kill-switch**: If aggressive lease eviction or failover state is wedging traffic or causing IP-affinity/WAF blocks, set `CUSTOMER_DNS_FAILOVER_POLICY=none` in the backend environment and recreate `festival-cloud-backend-1` (`docker compose up -d --force-recreate backend`) to restore default Node/OS DNS resolution and clear in-memory lease state.
  4. If upstream connectivity remains down after rollback, escalate as a host network/DNS or upstream provider incident and verify `/api/customer` and `/api/checkout` error rates return to baseline before closing.

---

## Related Documentation

- [Host Monitoring Stack (`cloud-setup/monitoring/README.md`)](README.md)
- [Production Edge and Network Hardening (`cloud-setup/hardening/README.md`)](../hardening/README.md)
- [Security Policy (`SECURITY.md`)](../../SECURITY.md)
