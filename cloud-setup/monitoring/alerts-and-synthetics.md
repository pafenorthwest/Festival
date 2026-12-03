# Grafana Cloud Alerts, Synthetics, and Dashboard Queries

Copy-paste reference for Grafana Cloud Alerting, Synthetic Monitoring, and core dashboard panels backed by the isolated `/opt/monitoring` Grafana Alloy stack.

> **Metric prefix note**: Grafana Alloy's `loki.process` `stage.metrics` with `prefix = "festival_"` exports `festival_http_requests_total` and `festival_http_request_duration_seconds_bucket` (or `loki_process_custom_festival_http_*` depending on Alloy version). Verify the exact series name in **Grafana Explore -> Metrics** after initial deployment and substitute if prefixed.

---

## 1. Alert Rules (Issue #459)

Configure these 10 alert rules in **Grafana Cloud -> Alerting -> Alert rules**:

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

---

## 4. Security Alerting & Synthetic Verification (Issue #95)

Security alert rules are versioned in `cloud-setup/monitoring/security-alert-rules.yml` and unit-tested with `promtool test rules` via `cloud-setup/monitoring/security-alert-rules.test.yml`. All rules carry `owner: platform-security-ops` and route responders to `cloud-setup/hardening/` runbooks.

> **Privacy & cardinality invariant**: `loki.process "nginx_security_metrics"` in `config.alloy` never captures `$remote_addr`, drops non-security (`security_event="none"`) log lines, and emits only bounded `route_group` and `security_event` labels on `festival_http_security_events_total` (or `loki_process_custom_festival_http_security_events_total` if prefixed by Alloy). Zero log lines leave the host.

### Security Alert Rules (`festival_security_alerts`)

| # | Alert Name | Signal Source | Trigger Condition | For | Severity | Owner & Runbook |
|---|------------|---------------|-------------------|-----|----------|-----------------|
| 1 | `AuthFailureBurstDetected` | Nginx (`festival_http_security_events_total`) | `>= 10` HTTP `401` on `/api/*` in `5m` | `1m` | Warning | `platform-security-ops` -> `cloud-setup/hardening/` |
| 2 | `CsrfOrCrossTenantDenialBurstDetected` | Nginx + Postgres (`monitoring.security_counts()`) | `>= 5` HTTP `403` on `/api/*` in `5m` or `shopify_ownership_conflict_tenants > 0` | `1m` | Critical | `platform-security-ops` -> `cloud-setup/hardening/` |
| 3 | `WebhookHmacFailureDetected` | Nginx (`festival_http_security_events_total`) | `>= 1` HTTP `401` on `/api/shopify/webhooks/*` in `10m` | `0m` | Critical | `platform-security-ops` -> `cloud-setup/hardening/` |
| 4 | `WebhookReplayOrConflictDetected` | Nginx + Postgres (`monitoring.security_counts()`) | `>= 1` HTTP `409` on `/api/shopify/webhooks/*` in `10m` or `delta(webhook_replayed_deliveries[15m]) >= 1` | `0m` | Warning | `platform-security-ops` -> `cloud-setup/hardening/` |
| 5 | `ShopifyScopeDriftDetected` | Postgres (`monitoring.security_counts()`) | `shopify_scope_drift_tenants > 0` | `2m` | Critical | `platform-security-ops` -> `cloud-setup/hardening/` |
| 6 | `CustomerTokenRefreshFailureDetected` | Postgres (`monitoring.security_counts()`) | `customer_account_failed_integrations > 0` or `recent_revoked_customer_sessions_15m >= 5` | `2m` | Warning | `platform-security-ops` -> `cloud-setup/hardening/` |
| 7 | `UnusualFinancialActivityDetected` | Postgres (`security_counts()` + `operational_counts()`) | `suspicious_financial_decisions_24h > 0`, `recovery_required_class_checkouts > 0`, `failed_refund_events > 0`, or `recent_billing_adjustments_1h >= 5` | `1m` | Critical | `platform-security-ops` -> `cloud-setup/hardening/` |
| 8 | `ReconciliationMismatchOrFailureDetected` | Postgres (`monitoring.security_counts()`) | `failed_reconciliation_runs_24h > 0` or `reconciliation_needs_review_decisions > 0` | `2m` | Warning | `platform-security-ops` -> `cloud-setup/hardening/` |

### Safe Synthetic Verification Procedures

1. **Deterministic PromQL Rule Unit Tests (Offline / CI)**:
   Run `promtool test rules` against `security-alert-rules.yml` and `security-alert-rules.test.yml` using the pinned Prometheus image:
   ```bash
   docker run --rm --entrypoint promtool \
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
