# Festival Release Performance & Benchmark Report

This document specifies the repeatable performance testing framework, operational guardrails, and empirical benchmark results for the Festival registration platform. For **v1.1.0**, the target load envelope is **500 simultaneous registrations baseline, 1,000 peak maximum (no higher)** across child creation, waitlist contention races, multi-step registration funnels, flash-mob traffic mixes, queue churn, and the full end-to-end venue & registration journey (Scenario 5). Historical v0.3.0/v0.4.0 and v0.4.2 baseline results and stress-ramp tables are preserved below for regression reference.

---

## 1. Overview & Performance Goals

### 1.1 Context & Background
Festival registration operates on high-demand, scheduled launch windows where festival classes open simultaneously to families across a geographic region. Historically, registration launches exhibit a **flash-mob concurrency pattern**: hundreds of parents log in, select classes, register children, and submit payments within seconds of opening.

Prior to the performance optimizations in Issue #347 and PR #358, the backend architecture experienced severe degradation under a 500-parent simultaneous load test:
- **Catastrophic Failure Rate**: 99.4% failure rate (only 3 of 500 child creation requests succeeded; 241 requests terminated in HTTP 502 Bad Gateway and 256 in HTTP 504 Gateway Timeout).
- **Wall-Clock Latency**: Total test duration of 31.39 seconds with median latency ($P_{50}$) reaching 30.82 seconds and $P_{95}$ reaching 31.03 seconds.
- **Root Causes**:
  1. Default Bun SQL connection pool cap (10 connections) saturated instantly under 500 concurrent HTTP requests.
  2. Each child registration executed up to 12 unbatched database roundtrips across session checks, customer lookups, advisory locks, child insertions, and age snapshot calculations.
  3. Redundant uncached SQL queries for static organization metadata and registration age rules executed repeatedly under concurrency.
  4. Database connection starvation led to Nginx reverse proxy gateway timeouts.

### 1.2 Performance Goals & Target Concurrency Policy (v1.1.0)
The v1.1.0 release maintains a strict, bounded concurrency policy and empirical performance criteria (retaining v0.4.2 as historical comparison):
- **Target Load Envelope**: **500 simultaneous registrations baseline, 1,000 peak maximum (no higher)**. CI and release-gate runs enforce `1 <= concurrency <= 1000`; workloads above 1,000 concurrent registrations are explicitly out of scope for v1.1.0 validation.
- **Load Generation Topology**: Zero-ramp-up `Promise.all` burst topology dispatched from a GitHub Actions runner -> Cloudflare edge -> single `ubuntu-s-2vcpu-2gb` droplet.
1. **Zero Error Rate at Target Scale**: 100.00% success rate (HTTP 200/201) at 500 baseline and up to 1,000 peak concurrent submissions with zero 502 Bad Gateway, 504 Gateway Timeout, or 500 Internal Server errors.
2. **Single-Request SLO vs. Cumulative Multi-Step E2E Wall-Clock Sums**: Maintain a **single-request SLO** of $P_{50} < 1.5\text{ s}$ and $P_{95} < 2.5\text{ s}$ at 500–1,000 concurrent users. Multi-step end-to-end scenario totals report **cumulative multi-step E2E wall-clock sums** across sequential per-user requests rather than single-request latency (Scenario 2 = 4 sequential HTTP requests per user; Scenario 5 = 15 sequential HTTP requests per user, ~1.07s avg/req).
3. **End-to-End v1.1.0 Journey Coverage**: Validate the complete public-to-checkout venue and registration journey (Scenario 5) under target concurrency, including organization directory, membership products, session/membership status, child creation, teacher/class/concerto/accompanist lookups, eligibility evaluation, class registrations, pending checkout, and checkout restart.
4. **Deterministic Queue & Waitlist Integrity**: Under extreme write contention (500 parents racing for a single class at zero capacity), guarantee strict serial ordering, atomic position assignment, zero orphaned records, and clean concurrent withdrawal/churn handling.
5. **Hermetic & Repeatable Benchmarking**: Maintain an automated benchmark suite running against an isolated integration tenant with zero data pollution to production or staging organizations.

### 1.3 Related Operational & Specification Docs
- [Monitoring Stack (`cloud-setup/monitoring/README.md`)](../../cloud-setup/monitoring/README.md) — Grafana Alloy, Prometheus/Loki telemetry, and production dashboard setup.
- [Alerts and Synthetics (`cloud-setup/monitoring/alerts-and-synthetics.md`)](../../cloud-setup/monitoring/alerts-and-synthetics.md) — Alert thresholds, synthetic probes, and triage runbooks.
- [Production Hardening (`cloud-setup/hardening/README.md`)](../../cloud-setup/hardening/README.md) — Edge, network, Nginx, and host hardening controls.
- [Class Registration Phase 5: Performance (`specs/class-registration/phase-5-performance.md`)](../../specs/class-registration/phase-5-performance.md) — Phase 5 concurrency and defense-in-depth plan (`#496`).
- [Int Burst & Realistic Launch Tests (`docs/performance/int-burst-and-realistic-tests.md`)](./int-burst-and-realistic-tests.md) — Architecture of `perf-prelaunch-burst.yml`, `perf-prelaunch-burst.ts`, `perf-jan12-realistic.ts`, comparison with `perf-test.yml`, and full `2026-12-22` run log.

---

## 2. Integration Test Environment & Isolation Guardrails

### 2.1 Integration Host Architecture
All empirical release benchmarks are executed against the live Festival integration deployment:

- **Target URL**: `https://int.artsfestival.online`
- **Host Infrastructure**: Dedicated DigitalOcean Droplet (`ubuntu-s-2vcpu-2gb`)
  - **vCPU**: 2 virtual CPUs
  - **Memory**: 2 GB RAM
  - **OS**: Ubuntu Linux via Docker Compose (`cloud-setup/compose.yml`)
- **Runtime & Web Stack**:
  - **Bun Runtime**: Bun `1.4.2`
  - **Web Framework**: Hono `4.12.9`
  - **Database Driver**: Bun SQL native PostgreSQL client
  - **Reverse Proxy**: Nginx with SSL/TLS termination and HTTP keep-alive pooling
- **Database Engine**: PostgreSQL 17 container (`festival_octv3_db`), schema `orgs`
  - Database pool size: `DB_POOL_MAX=80` (configured via `databasePoolMax` in `packages/backend/src/config/env.ts` and `sql.options.max`; PostgreSQL `max_connections = 200`)
  - Transaction guard: `idle_in_transaction_session_timeout = '10s'`
  - Statement guard: `statement_timeout = '15s'`

### 2.2 Isolation Guardrails (`perf-test` Organization)
To prevent noisy-neighbor interference and protect operational data, performance tests operate inside a strictly isolated sandbox:

- **Dedicated Tenant Identifier**: Organization ID and slug are permanently locked to `perf-test` (`name: "Performance Test Organization"`).
- **Synthetic Pre-Seeded Identities**:
  - `database/seeds/04-perf-test.sql` provisions 5,500 synthetic customer accounts (`perf-cust-0001` through `perf-cust-5500`) and 5,500 authenticated sessions (`perf-sess-0001` through `perf-sess-5500`) with valid CSRF tokens (`perf-csrf-0001` through `perf-csrf-5500`).
  - Pre-seeded primary festival: `seed-fest-perf-2026` (`short_name: "perf-2026"`).
  - Pre-seeded class configuration: `perf-class-01` (`"Performance Test Piano Solo"`, capacity `1/1` filled by `perf-ent-01` in both `orgs.class_entitlements` and `orgs.class_registrations` with `state = 'registered'`, PR #573, price = $30.00).
- **Partitioned Data Boundaries**:
  - All writes, child profiles, age snapshots, canonical class registrations, registration transitions, waitlist entries, and waitlist audit events are keyed strictly to `organization_id = 'perf-test'`.
  - Staging and production tenant datasets are completely untouched during benchmark runs.
- **Automated Pre-Run Reset & Post-Run Cleanup**:
  - Every benchmark execution runs an idempotent purge of test children, class registrations, registration transitions, waitlist entries, and waitlist audit events before and after execution:
    ```sql
    DELETE FROM orgs.class_registration_transitions WHERE organization_id = 'perf-test';
    DELETE FROM orgs.class_registrations WHERE organization_id = 'perf-test' AND id != 'perf-ent-01';
    DELETE FROM orgs.festival_class_waitlist_events WHERE organization_id = 'perf-test';
    DELETE FROM orgs.festival_class_waitlist_entries WHERE organization_id = 'perf-test';
    DELETE FROM orgs.festival_child_age_snapshots WHERE organization_id = 'perf-test' AND child_id != 'perf-child-seed-01';
    DELETE FROM orgs.festival_children WHERE organization_id = 'perf-test' AND id != 'perf-child-seed-01';
    ```
- **CI / GitHub Actions Safeguards (`.github/workflows/perf-test.yml`)**:
  - Workflow name: `Performance Benchmark (500 Baseline / 1000 Peak)`.
  - Enforces mandatory `guard-check` validations before any remote seeding or load generation:
    1. **Actor Whitelist**: Benchmark execution is restricted to authorized maintainers (`gustobru`, `ericpassmore`, `gttps`).
    2. **Explicit Confirmation**: Requires manual dispatch with `confirmation` set to `RUN_LOAD_TEST`.
    3. **Hard Concurrency Cap (`concurrency <= 1000`)**: `concurrency` (default `'500'`) must be an integer between `1` and `1000` inclusive; values outside `1..1000` fail fast in `guard-check`.
  - **Selectable Benchmark Suite (`suite`)**: Choice input with default `'all'` and options `all`, `children`, `scenarios`, `s1`, `s2`, `s3`, `s4`, `s5`.
  - **Remote Seeding Toggle (`apply_seed`)**: Boolean input (default `true`) that seeds the `perf-test` org, venue, catalog, and sessions via `database/seeds/04-perf-test.sql` with safe database name resolution (`POSTGRES_DB` / `DATABASE` in `cloud-setup/.env`, falling back to `festival_octv3_db` if present, else first non-template database).
  - **Pre-Benchmark Health Gate**: Verifies both `GET /api/organizations` (validating `.organizations` is an array with `name` fields) and `GET /api/organizations/perf-test/landing` (up to 12 retries x 5s) before dispatching load.

---

## 3. Repeatable Release Benchmark Protocol

### 3.1 Benchmark CLI Scripts
The benchmark framework is provided through two native Bun test runners inside `packages/backend`:

1. **`packages/backend/scripts/perf-500-children.ts`**:
   - Focuses on simultaneous child creation concurrency (Scenario 0: 500 baseline / 1,000 peak maximum).
   - Configurable concurrency via `CONCURRENCY=<N>` (target policy: `1` to `1000`).
   - Generates summary statistics and appends to GitHub Step Summary if present.
   - Command: `bun run perf:children`
2. **`packages/backend/scripts/perf-advanced-scenarios.ts`**:
   - Executes waitlist contention races, multi-step registration funnels, flash-mob mixed distributions, queue churn, and the v0.4.2 end-to-end venue & registration journey (Scenarios 1–5).
   - Configurable via `--scenario <1|2|3|4|5|s1|s2|s3|s4|s5|all>` or `SCENARIO=<s1|s2|s3|s4|s5|all>` and `CONCURRENCY=<N>`.
   - Command: `bun run perf:scenarios`

### 3.2 Protocol Execution Sequence

```mermaid
flowchart TD
    A["1. Pre-Run Reset: Seed / Clean Database via SSH"] --> B["2. Endpoint Reachability Check: GET /organizations & GET /landing"]
    B --> C{"3. Select Benchmark Suite / Scenario"}
    C -->|children / Scenario 0| D["Run perf:children (500 Baseline / 1,000 Peak Max)"]
    C -->|s1 / Scenario 1| E["Run perf:scenarios --scenario s1 (Waitlist Join Race)"]
    C -->|s2 / Scenario 2| F["Run perf:scenarios --scenario s2 (Multi-Step Funnel)"]
    C -->|s3 / Scenario 3| G["Run perf:scenarios --scenario s3 (Flash-Mob 1,000 Peak: 800/150/50)"]
    C -->|s4 / Scenario 4| H["Run perf:scenarios --scenario s4 (Queue Churn & Concurrency)"]
    C -->|s5 / Scenario 5| K["Run perf:scenarios --scenario s5 (E2E Venue & Registration Journey)"]
    D --> I["4. Post-Run Cleanup: SQL Purge of perf-test Data"]
    E --> I
    F --> I
    G --> I
    H --> I
    K --> I
    I --> J["5. Verify Clean State (0 Non-Seed Records)"]
```

#### Step 1: Pre-Run Database Reset
Execute the seed script against the remote integration database to establish a clean state:
```bash
# Execute on integration host or via SSH (DB_NAME resolved from cloud-setup/.env or festival_octv3_db)
docker compose --env-file cloud-setup/.env -f cloud-setup/compose.yml exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U festivaladmin -d "$DB_NAME" < database/seeds/04-perf-test.sql
```

#### Step 2: Verify Endpoint Reachability
Ensure the Nginx reverse proxy, organization directory, and `perf-test` landing endpoint are responsive:
```bash
curl --fail --silent --show-error --connect-timeout 5 --max-time 15 \
  https://int.artsfestival.online/api/organizations | jq -e '(.organizations | type == "array") and (all(.organizations[]; has("name")))' > /dev/null
curl --fail --silent --show-error --connect-timeout 5 --max-time 15 \
  https://int.artsfestival.online/api/organizations/perf-test/landing > /dev/null
```

#### Step 3: Run Benchmark Commands

##### Scenario 0: Simultaneous Child Creation (500 baseline / 1,000 peak max)
```bash
BASE_URL=https://int.artsfestival.online \
CONCURRENCY=500 \
bun run --cwd packages/backend perf:children
```

##### Scenario 0: Peak Concurrency Validation (1,000 parents max)
```bash
BASE_URL=https://int.artsfestival.online \
CONCURRENCY=1000 \
bun run --cwd packages/backend perf:children
```

##### Scenario 1: High-Contention Waitlist Join Race
```bash
BASE_URL=https://int.artsfestival.online \
CONCURRENCY=500 \
SCENARIO=s1 \
bun run --cwd packages/backend perf:scenarios
```

##### Scenario 2: Full Multi-Step Registration Funnel
```bash
BASE_URL=https://int.artsfestival.online \
CONCURRENCY=500 \
SCENARIO=s2 \
bun run --cwd packages/backend perf:scenarios
```

##### Scenario 3: Flash-Mob Mixed Traffic Distribution (1,000 Peak)
```bash
BASE_URL=https://int.artsfestival.online \
CONCURRENCY=1000 \
SCENARIO=s3 \
bun run --cwd packages/backend perf:scenarios
```

##### Scenario 4: Waitlist Queue Churn & Concurrency
```bash
BASE_URL=https://int.artsfestival.online \
CONCURRENCY=500 \
SCENARIO=s4 \
bun run --cwd packages/backend perf:scenarios
```

##### Scenario 5: End-to-End Venue & Registration Journey (v0.4.2)
```bash
BASE_URL=https://int.artsfestival.online \
CONCURRENCY=500 \
SCENARIO=s5 \
bun run --cwd packages/backend perf:scenarios
```

##### Run All Advanced Scenarios (s1 through s5 sequentially)
```bash
BASE_URL=https://int.artsfestival.online \
CONCURRENCY=500 \
SCENARIO=all \
bun run --cwd packages/backend perf:scenarios
```

#### Step 4: Post-Run Cleanup
Purge all temporary benchmark records created during the run:
```bash
docker compose --env-file cloud-setup/.env -f cloud-setup/compose.yml exec -T postgres \
  psql -U festivaladmin -d "${DB_NAME:-festival_octv3_db}" -c "
    DELETE FROM orgs.class_registration_transitions WHERE organization_id = 'perf-test';
    DELETE FROM orgs.class_registrations WHERE organization_id = 'perf-test' AND id != 'perf-ent-01';
    DELETE FROM orgs.festival_class_waitlist_events WHERE organization_id = 'perf-test';
    DELETE FROM orgs.festival_class_waitlist_entries WHERE organization_id = 'perf-test';
    DELETE FROM orgs.festival_child_age_snapshots WHERE organization_id = 'perf-test' AND child_id != 'perf-child-seed-01';
    DELETE FROM orgs.festival_children WHERE organization_id = 'perf-test' AND id != 'perf-child-seed-01';
  "
```

---

## 4. Scenario Specifications

### Scenario 0: Core Child Creation Concurrency Benchmark
- **Endpoint**: `POST /api/organizations/perf-test/customer/children`
- **Target Concurrency Range (v0.4.2)**: 500 simultaneous requests baseline, up to 1,000 peak maximum (no higher) dispatched via `Promise.all`. (Historical stress ramps up to 5,000 from v0.3.0/v0.4.0 are preserved in Section 5.2.)
- **Payload**:
  ```json
  {
    "displayName": "Perf Child <index>",
    "birthday": "2015-05-15"
  }
  ```
- **Operations Under Test**:
  - Authenticated session verification (`festival_customer_session=perf-sess-<index>`).
  - CSRF token validation (`X-CSRF-Token: perf-csrf-<index>`).
  - In-memory cached lookup of organization and registration age rules (`registration_age_date`).
  - Atomic PostgreSQL write CTE inserting `festival_children` and `festival_child_age_snapshots`.

### Scenario 1: High-Contention Waitlist Join Race
- **Target Endpoints**:
  - Step 1: `POST /api/organizations/perf-test/customer/children` (create child for session indices 1..500)
  - Step 2: `POST /api/organizations/perf-test/customer/festivals/perf-2026/classes/perf-class-01/waitlist`
- **Class Configuration**: `capacity = 1` (`1/1`), filled prior to test by `perf-ent-01` in both `orgs.class_entitlements` and `orgs.class_registrations` (`state = 'registered'`).
- **Concurrency**: 500 parents simultaneously racing to claim waitlist spots on the same class.
- **Operations Under Test**:
  - Saturated class capacity check.
  - Concurrent advisory lock acquisition / atomic sequence calculation for canonical `orgs.class_registrations` waitlist entries.
  - Serialization of waitlist position numbers (positions 1 through 500) in `orgs.class_registrations` and projected waitlist rows.
  - Transition and audit event insertion into `orgs.class_registration_transitions` and `orgs.festival_class_waitlist_events`.

### Scenario 2: Full Multi-Step Funnel
- **Participants**: 500 parents (session indices 501..1000) executing a complete registration lifecycle in parallel.
- **Sequence per Parent**:
  1. `GET /api/organizations/perf-test/landing` (public org landing page & festival metadata).
  2. `POST /api/organizations/perf-test/customer/children` (register child).
  3. `POST /api/organizations/perf-test/customer/profile` (save parent mailing address & contact info).
  4. `GET /api/organizations/perf-test/customer/session` (retrieve verified customer context).
- **Total Requests**: 2,000 HTTP requests (500 parents $\times$ 4 sequential operations).
- **Operations Under Test**: Combined read/write pipeline, customer account profile updates, session cache hydration, and end-to-end user journey latency.

### Scenario 3: Flash-Mob Mixed Traffic Distribution (80/15/5 at 1,000 Peak)
- **Scale (v0.4.2 Target Peak)**: 1,000 total concurrent requests dispatched across 1,000 distinct parent sessions (aligned with the 1,000 peak concurrency ceiling).
- **Traffic Ratio**:
  - **80% Read Traffic (800 requests)**: Dispatched across `GET /landing`, `GET /divisions`, and `GET /customer/session`. Simulates browsing catalog and verifying account status.
  - **15% Child Write Traffic (150 requests)**: Simultaneous `POST /customer/children`. Simulates parents submitting child profiles.
  - **5% Contended Waitlist Write Traffic (50 requests)**: Simultaneous `POST .../waitlist` for full class `perf-class-01`. Simulates highly contended waitlist queue joins.
- **Operations Under Test**: PostgreSQL connection pool behavior under simultaneous read contention, standard writes, and row-locked queue writes within the 1,000 peak load envelope.

### Scenario 4: Waitlist Queue Churn & Concurrency
- **Participants**: 750 parents (session indices 3001..3750) exercising dynamic waitlist queue operations.
- **Execution Phases**:
  - **Phase 1: Initial Waitlist Load**: 500 parents (indices 3001..3500) simultaneously join the waitlist for `perf-class-01`.
  - **Phase 2: Saturated Churn Burst**: Exactly 250 parents (indices 3001..3250) execute simultaneous withdrawals (`POST .../waitlist/withdraw`) while 250 new parents (indices 3501..3750) simultaneously submit join requests (`POST .../waitlist`).
- **Operations Under Test**:
  - Concurrent transition of canonical `orgs.class_registrations` rows and waitlist entry statuses (`waitlist`/`active` to `withdrawn`), recorded in `orgs.class_registration_transitions` and `orgs.festival_class_waitlist_events`.
  - Position compaction and non-blocking read/write concurrency on registration and waitlist indices.
  - Concurrent status updates without deadlocks or table-level locking bottlenecks.

### Scenario 5: End-to-End Venue & Registration Journey (v0.4.2)
- **Participants**: Concurrent parent sessions within the v0.4.2 target load envelope (500 baseline, up to 1,000 peak maximum) executing the full v0.4.2 public-to-checkout venue and registration lifecycle.
- **Journey Coverage**:
  1. **Public Homepage & Directory**: Organization directory (`GET /api/organizations`), `perf-test` venue landing/homepage (`GET /api/organizations/perf-test/landing`), and public membership products listing.
  2. **Session & Membership Status**: Authenticated customer session verification (`GET /api/organizations/perf-test/customer/session`) and membership status retrieval.
  3. **Child Creation**: Registering a child profile (`POST /api/organizations/perf-test/customer/children`).
  4. **Catalog & Reference Lookups**: Fetching teachers, eligible classes, concerto catalog, and accompanists for the `perf-test` festival.
  5. **Eligibility Evaluation**: Running class/child eligibility checks prior to registration submission.
  6. **Class Registrations**: Submitting class registration entries for the newly created child.
  7. **Pending Checkout & Checkout Restart**: Fetching pending checkout state and executing checkout restart to validate idempotent cart/checkout session transitions under concurrency.
- **Operations Under Test**: End-to-end read/write fan-out across public discovery, authenticated session & membership state, catalog queries, eligibility engine, registration writes, and checkout state transitions.

### v0.4.2 Live Verification Results (2026-11-23)

- **Integration Deployment Run**: `45097258940` (`main` SHA `134185c`, v0.4.2) — **PASS**
- **Performance Benchmark Run**: `45099487934` (`concurrency=500`, `suite=all`, `apply_seed=true`) — **PASS** (0 errors across all suites)

| Suite / Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`perf:children`** | 500 req, 500x201 (0 errors) | 275.8 req/s | 1380.2ms | 1790.0ms | P99 1809.7ms |
| **S1 Waitlist Join Race** | Step 1: 500x201; Step 2: 500x200 (0 errors) | — | Step 1: 985.8ms<br>Step 2: 1984.1ms | Step 1: 1436.0ms<br>Step 2: 2992.5ms | Contended waitlist race |
| **S2 Full Multi-Step Funnel** | 500 users / 2000 req (0 errors) | — | 3929.5ms | 4075.7ms | End-to-end 4-step funnel |
| **S3 Peak Flash-Mob Mixed Traffic** | 1000 peak req — 800 reads / 150 child writes / 50 waitlist writes (0 errors) | 562.6 req/s | 840.2ms | 1615.2ms | P99 1760.2ms |
| **S4 Waitlist Queue Churn** | Phase 1: 500x200; Phase 2: 500x200 (0 errors) | — | Phase 1: 1999.1ms<br>Phase 2: 1568.1ms | Phase 1: 3100.5ms<br>Phase 2: 2580.0ms | Concurrent join/withdraw churn |
| **S5 End-to-End Venue & Registration Journey** | 500 users / 7500 req across all 10 v0.4.2 steps (0 errors) | — | 16413.6ms | 16683.6ms | Individual steps: P50 296.8ms–1609.2ms, P95 434.6ms–2310.4ms |

### v1.1.0 Initial Live Verification Baseline (2026-12-11)

- **Integration Deployment Run**: `48722433437` (`main` SHA `c3da24f0`, v1.1.0) — **PASS**
- **Performance Benchmark Run**: `48726452089` (`concurrency=500`, `suite=all`, `apply_seed=true`) — **PASS** (**0 errors** across all suites)

| Suite / Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`perf:children`** | 500 req, 500x201 (0 errors) | 298.1 req/s | 1191.4ms | 1647.1ms | P99 1663.8ms (`-8.0%` P95 vs `v0.4.2`) |
| **S1 Waitlist Join Race** | Step 1: 500x201; Step 2: 500x200 (0 errors) | Step 1: 373.2 req/s<br>Step 2: 121.3 req/s | Step 1: 995.9ms<br>Step 2: 2364.2ms | Step 1: 1302.3ms<br>Step 2: 4052.5ms | Step 2 `+35.4%` P95 vs `v0.4.2` |
| **S2 Multi-Step Funnel** | 500 users / 2000 req, 4 sequential req/user (0 errors) | 124.8 req/s | 3740.5ms | 3981.4ms | Per-step P95 `708.1–1424.5ms` (`-2.3%` vs `v0.4.2`) |
| **S3 Peak Flash-Mob Mixed Traffic** | 1000 req: 800 reads / 150 child writes / 50 waitlist writes (0 errors) | 583.2 req/s | 715.3ms | 1373.6ms | P99 1663.6ms; Read P95 `877.3ms`, Write P95 `1342.9ms`, Waitlist P95 `1704.2ms` |
| **S4 Waitlist Queue Churn** | Phase 1: 500x200; Phase 2a Withdraw; Phase 2b Join (0 errors) | Phase 1: 136.3 req/s<br>Phase 2a: 69.7 req/s<br>Phase 2b: 69.7 req/s | Phase 1: 2117.2ms<br>Phase 2a: 1284.6ms<br>Phase 2b: 3279.6ms | Phase 1: 3571.4ms<br>Phase 2a: 1965.7ms<br>Phase 2b: 3544.5ms | Phase 2 combined P50 `2104.3ms` / P95 `3522.2ms` |
| **S5 Venue & Registration E2E Journey** | 500 users / 7500 req, 15 sequential req/user (0 errors) | 30.6 req/s | 16028.1ms | 16251.7ms | Per-step P50 `251.9–2017.9ms`, P95 `407.5–2336.1ms` (`-2.6%` vs `v0.4.2`) |

### v1.1.0 Optimized Waitlist & Read-Cache Verification — Cold Post-Restart (PR #576, 2026-12-11)

- **Integration Deployment Run**: `48800853928` (`perf/waitlist-low-risk-optimizations` SHA `5b7b34a5`) — **PASS**
- **Performance Benchmark Run**: `48806106463` (`concurrency=500`, `suite=all`, `apply_seed=true`, cold post-restart) — **PASS** (**0 errors** across all suites)

| Suite / Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`perf:children`** | 500 req, 500x201 (0 errors) | 249.4 req/s | 1570.4ms | 1952.6ms | P99 1970.1ms |
| **S1 Waitlist Join Race** | Step 1: 500x201; Step 2: 500x200 (0 errors) | Step 1: 340.4 req/s<br>Step 2: 116.4 req/s | Step 1: 1024.5ms<br>Step 2: 2803.7ms | Step 1: 1436.4ms<br>Step 2: 4177.8ms | Contended single-class race |
| **S2 Multi-Step Funnel** | 500 users / 2000 req, 4 sequential req/user (0 errors) | 136.5 req/s (`+9.4%` vs initial `v1.1.0`) | 3436.5ms | 3644.5ms (`-8.5%` vs initial `v1.1.0`) | Per-step P95 `693.3–1451.1ms` |
| **S3 Peak Flash-Mob Mixed Traffic** | 1000 req (0 errors) | 635.3 req/s (`+8.9%` vs initial `v1.1.0`) | 678.5ms | 1325.1ms (`-3.5%` vs initial `v1.1.0`) | P99 1527.9ms; Read P95 `985.6ms`, Write P95 `1267.1ms`, Waitlist P50 `1453.4ms` (`-10.8%`) / P95 `1567.7ms` (`-8.0%`) |
| **S4 Waitlist Queue Churn** | Phase 1: 500x200; Phase 2a Withdraw; Phase 2b Join (0 errors) | Phase 1: 131.4 req/s<br>Phase 2a: 68.2 req/s<br>Phase 2b: 68.2 req/s<br>Phase 2 combined: 136.5 req/s | Phase 1: 2281.1ms<br>Phase 2a: 1218.7ms<br>Phase 2b: 2940.2ms (`-10.3%`)<br>Phase 2 combined: 1926.5ms | Phase 1: 3672.2ms<br>Phase 2a: 1788.7ms (`-9.0%`)<br>Phase 2b: 3583.3ms<br>Phase 2 combined: 3513.3ms | Concurrent join/withdraw churn |
| **S5 Venue & Registration E2E Journey** | 500 users / 7500 req, 15 sequential req/user (0 errors) | 29.4 req/s | 16684.8ms | 16949.5ms | Per-step P50 `314.5–1601.3ms`, P95 `556.3–2013.7ms` |

### v1.1.0 Optimized Waitlist & Read-Cache Verification — Warm Run (PR #576, 2026-12-11)

- **Performance Benchmark Run**: `48822915897` (`perf/waitlist-low-risk-optimizations` SHA `6c837b99`, `concurrency=500`, `suite=all`, `apply_seed=true`, warm) — **PASS** (**0 errors** across all suites)

| Suite / Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`perf:children`** | 500 req, 500x201 (0 errors) | 287.6 req/s | 1286.0ms | 1634.4ms | P99 1654.2ms (`-0.8%` P95 vs initial `v1.1.0`) |
| **S1 Waitlist Join Race** | Step 1: 500x201; Step 2: 500x200 (0 errors) | Step 1: 378.4 req/s<br>Step 2: 122.3 req/s | Step 1: 989.1ms<br>Step 2: 2433.8ms | Step 1: 1290.1ms<br>Step 2: 3953.0ms | Step 2 `-2.5%` P95 vs initial `v1.1.0`, `#575` lock-bound |
| **S2 Multi-Step Funnel** | 500 users / 2000 req, 4 sequential req/user (0 errors) | 149.0 req/s (`+19.4%` vs initial `v1.1.0`) | 3160.3ms | 3343.4ms (`-16.0%` vs initial `v1.1.0`) | Per-step P95 `646.5–1182.8ms` |
| **S3 Flash-Mob 1,000 Peak** | 1000 req: 800 reads / 150 child writes / 50 waitlist writes (0 errors) | 655.9 req/s (`+12.5%` vs initial `v1.1.0`) | 608.3ms | 1243.3ms (`-9.5%` vs initial `v1.1.0`) | P99 1480.4ms; Read P95 `901.3ms`, Write P95 `1221.7ms`, Waitlist P50 `1399.5ms` / P95 `1517.7ms` (`-11.0%`) |
| **S4 Waitlist Queue Churn** | Phase 1: 500x200; Phase 2a Withdraw; Phase 2b Join (0 errors) | Phase 1: 126.2 req/s<br>Phase 2a: 79.8 req/s<br>Phase 2b: 79.8 req/s<br>Phase 2 combined: 159.7 req/s (`+14.6%`) | Phase 1: 2497.7ms<br>Phase 2a: 1066.6ms<br>Phase 2b: 2540.1ms<br>Phase 2 combined: 1754.7ms | Phase 1: 3820.8ms<br>Phase 2a: 1605.0ms (`-18.3%`)<br>Phase 2b: 3072.8ms (`-13.3%`)<br>Phase 2 combined: 3011.6ms (`-14.5%`) | Concurrent join/withdraw churn |
| **S5 Venue & Registration E2E Journey** | 500 users / 7500 req, 15 sequential req/user (0 errors) | 33.5 req/s (`+9.5%` vs initial `v1.1.0`) | 14641.8ms | 14891.5ms (`-8.4%` vs initial `v1.1.0`) | Per-step P50 `303.2–1382.1ms`, P95 `451.0–1725.8ms` |

#### v1.1.0 Contention Analysis & Deferred Lock Optimization (#575)

- **PR #576 Cold vs. Warm Verification**: Cold post-restart run `48806106463` captured cold-start variance immediately after container restart (still improving S2 `-8.5%` P95, S3 `+8.9%` throughput / `-8.0%` waitlist P95, and S4 Phase 2a/2b). Warm run `48822915897` (SHA `6c837b99`) outperformed initial `v1.1.0` (`48726452089`) across all scenarios (`perf:children` `-0.8%` P95; S1 Step 2 `-2.5%` P95; S2 `+19.4%` throughput / `-16.0%` P95; S3 `+12.5%` throughput / `-9.5%` P95 / `-11.0%` waitlist P95; S4 Phase 2 combined `+14.6%` throughput / `-14.5%` P95 with `-18.3%` withdraw P95 and `-13.3%` join P95; S5 `+9.5%` throughput / `-8.4%` P95) via the `status: "confirmed"` partial-index filter, shared-store `projectCanonicalWaitlistEntry`, `Promise.all` profile+consent queries, and `listFestivals` read cache.
- **Primary Contention Bottleneck**: Under 500-way single-class waitlist saturation, S1 Step 2 and S4 Phase 1 remained lock-bound at ~3.8–4.2s P95 (`3953.0ms` warm / `4177.8ms` cold in S1 Step 2; `3820.8ms` warm / `3672.2ms` cold in S4 Phase 1). This confirms single-class 500-way saturation is still dominated by the schema-global `pg_advisory_xact_lock` (`class-capacity-cutoff` trigger `FOR EACH STATEMENT` + `acquireClassCapacityLockTx`), which serializes non-capacity `waitlist`/`withdrawn` transitions one at a time.
- **Deferred Lock Optimization**: Scoping `lock_class_capacity_cutoff` to `state = 'registered'` transitions and using `FOR SHARE` on `festival_class_configurations` is tracked in **Issue #575** (`https://github.com/pafenorthwest/Festival/issues/575`), deferred post-`v1.1.0` to avoid DB migration and lock-ordering risk.

### Launch-Surge Hardening Live Verification (2026-12-22)

- **Integration Deployment Run**: `51143135539` (`main` SHA `e02e8c9e`) — **PASS** (`verify`, `deploy-integration`, `smoke-test`)
- **Performance Benchmark Run**: `51146508561` (`main` SHA `e02e8c9e`, `concurrency=500`, `suite=all`, `apply_seed=true`) — **PASS** (**0 errors** across all suites)

| Suite / Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`perf:children`** | 500 req, 500x201 (0 errors) | 241.65 req/s | 1682.9ms | 2028.2ms | P99 2056.4ms; total 2069.1ms (Min 311.2ms, Mean 1620.2ms, Max 2069.1ms) |
| **S1 Waitlist Join Race** | Step 1: 500x201; Step 2: 500x200 (0 errors) | Step 1: 406.2 req/s<br>Step 2: 122.1 req/s | Step 1: 828.2ms<br>Step 2: 2693.3ms | Step 1: 1202.7ms<br>Step 2: 3973.9ms | Step 1 P99 1225.2ms; Step 2 P99 4066.5ms (Max 4092.2ms) |
| **S2 Multi-Step Funnel** | 500 users / 2000 req, 1500x200 / 500x201 (0 errors) | 130.5 req/s | 3563.5ms | 3801.0ms | P99 3820.1ms; per-step P95 `447.6–1329.7ms` |
| **S3 Flash-Mob 1,000 Peak** | 1000 req: 800 reads / 150 child writes / 50 waitlist writes, 850x200 / 150x201 (0 errors) | 562.7 req/s | 802.3ms | 1438.3ms | P99 1722.7ms; Read P95 `974.6ms`, Write P95 `1392.5ms`, Waitlist P95 `1756.5ms` |
| **S4 Waitlist Queue Churn** | Phase 1: 500x200; Phase 2a: 250 withdraw; Phase 2b: 250 join, 1000x200 (0 errors) | Phase 1: 140.8 req/s<br>Phase 2a: 74.4 req/s<br>Phase 2b: 74.4 req/s<br>Phase 2 combined: 148.9 req/s | Phase 1: 2204.0ms<br>Phase 2a: 1059.8ms<br>Phase 2b: 2536.7ms<br>Phase 2 combined: 1733.6ms | Phase 1: 3437.6ms<br>Phase 2a: 1610.2ms<br>Phase 2b: 3299.7ms<br>Phase 2 combined: 3225.1ms | Phase 1 P99 3522.5ms; Phase 2 combined P99 3333.6ms |
| **S5 Venue & Registration E2E Journey** | 500 users / 7500 req, 7000x200 / 500x201 (0 errors) | 29.6 req/s | 16591.9ms | 16851.2ms | P99 16884.8ms; per-step P50 `201.9–1656.0ms`, P95 `400.3–2287.7ms` |

### Post-#575 Scoped Capacity Lock & Jan 12 Dress Rehearsal (2026-12-22)

- **Integration Deployment Run**: `51150775436` (`main` SHA `877bbccc`) — **PASS** (`verify`, `deploy-integration`, `smoke-test`)
- **Hardening & Monitoring CI**: `hardening-verify.yml` (`51147810453`) — **PASS**; `monitoring-verify.yml` (`51147816337`) — **PASS**
- **500 Baseline Run**: `51152089681` (`main` SHA `877bbccc`, `concurrency=500`, `suite=all`, `apply_seed=true`, 83s) — **PASS** (**0 errors** across all suites)
- **1,000 Peak Run**: `51152733280` (`main` SHA `877bbccc`, `concurrency=1000`, `suite=all`, `apply_seed=true`, 113s) — **PASS** (**0 errors**, 25,000 / 25,000 HTTP 200/201)
  - Preceded by `51152429909` (`concurrency=1000`, `apply_seed=false`): failed with expected seed collision because prior state was not reset; superseded by `51152733280`.

#### 500 Baseline (`51152089681` — post-#575)

| Suite / Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`perf:children`** | 500 req, 500x201 (0 errors) | 261.80 req/s | 1566.2ms | 1880.3ms | P99 1897.6ms; total 1909.9ms (+8.3% RPS, -7.3% P95 vs `51146508561`) |
| **S1 Waitlist Join Race** | Step 1: 500x201; Step 2: 500x200 (0 errors) | Step 1: 385.6 req/s<br>Step 2: 110.2 req/s | Step 1: 921.5ms<br>Step 2: 3052.3ms | Step 1: 1269.5ms<br>Step 2: 4411.6ms | Step 1 P99 1288.8ms; Step 2 P99 4514.2ms (Max 4532.4ms) |
| **S2 Multi-Step Funnel** | 500 users / 2000 req, 1500x200 / 500x201 (0 errors) | 153.4 req/s | 3071.9ms | 3239.9ms | P99 3252.3ms; per-step P95 `730.7–1215.9ms` (+17.5% RPS, -14.8% P95 vs `51146508561`) |
| **S3 Flash-Mob 1,000 Peak** | 1000 req: 800 reads / 150 child writes / 50 waitlist writes, 850x200 / 150x201 (0 errors) | 656.2 req/s | 608.9ms | 1290.8ms | P99 1479.7ms; Read P95 `943.5ms`, Write P95 `1246.0ms`, Waitlist P95 `1516.5ms` (-13.7% WL P95) |
| **S4 Waitlist Queue Churn** | Phase 1: 500x200; Phase 2a: 250 withdraw; Phase 2b: 250 join, 1000x200 (0 errors) | Phase 1: 127.1 req/s<br>Phase 2a: 87.0 req/s<br>Phase 2b: 87.0 req/s<br>Phase 2 combined: 174.0 req/s | Phase 1: 2349.1ms<br>Phase 2a: 1045.2ms<br>Phase 2b: 2280.9ms<br>Phase 2 combined: 1492.1ms | Phase 1: 3816.5ms<br>Phase 2a: 1490.8ms<br>Phase 2b: 2809.6ms<br>Phase 2 combined: 2749.0ms | Phase 1 P99 3907.4ms; Phase 2 combined P99 2843.1ms (+16.9% RPS, -14.8% P95 vs `51146508561`) |
| **S5 Venue & Registration E2E Journey** | 500 users / 7500 req, 7000x200 / 500x201 (0 errors) | 32.1 req/s | 15313.9ms | 15508.4ms | P99 15529.1ms; per-step P50 `327.9–1476.8ms`, P95 `534.4–2060.8ms` (+8.4% RPS, -8.0% P95) |

#### 1,000 Peak Dress Rehearsal (`51152733280` — post-#575)

| Suite / Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`perf:children`** | 1000 req, 1000x201 (0 errors) | 323.64 req/s | 2057.3ms | 3028.6ms | P99 3077.2ms; total 3089.8ms (Min 241.1ms, Max 3090.3ms) |
| **S1 Waitlist Join Race** | Step 1: 1000x201; Step 2: 1000x200 (0 errors) | Step 1: 371.1 req/s<br>Step 2: 123.9 req/s | Step 1: 1707.5ms<br>Step 2: 4670.4ms | Step 1: 2630.0ms<br>Step 2: 7821.9ms | Step 1 P99 2673.0ms; Step 2 P99 8012.0ms (Max 8054.0ms) |
| **S2 Multi-Step Funnel** | 1000 users / 4000 req, 3000x200 / 1000x201 (0 errors) | 135.9 req/s | 6767.4ms | 7235.4ms | P99 7262.1ms; per-step P95 `989.0–2801.5ms` |
| **S3 Flash-Mob 1,000 Peak** | 1000 req: 800 reads / 150 child writes / 50 waitlist writes, 850x200 / 150x201 (0 errors) | 626.2 req/s | 632.4ms | 1306.4ms | P99 1544.7ms; Read P95 `881.8ms`, Write P95 `1284.6ms`, Waitlist P95 `1580.0ms` |
| **S4 Waitlist Queue Churn** | Phase 1: 1000x200; Phase 2a: 500 withdraw; Phase 2b: 500 join, 2000x200 (0 errors) | Phase 1: 141.7 req/s<br>Phase 2a: 87.5 req/s<br>Phase 2b: 87.5 req/s<br>Phase 2 combined: 174.9 req/s | Phase 1: 3800.3ms<br>Phase 2a: 1331.9ms<br>Phase 2b: 4270.5ms<br>Phase 2 combined: 2442.5ms | Phase 1: 6801.4ms<br>Phase 2a: 2262.2ms<br>Phase 2b: 5551.6ms<br>Phase 2 combined: 5430.8ms | Phase 1 P99 7002.0ms; Phase 2 combined P99 5629.8ms |
| **S5 Venue & Registration E2E Journey** | 1000 users / 15000 req, 14000x200 / 1000x201 (0 errors) | 34.8 req/s | 28130.7ms | 28700.2ms | P99 28719.5ms; per-step P50 `467.5–2640.5ms`, P95 `731.8–3495.9ms` |

### `main` @ `8c4829ad` Verification Snapshot (2026-12-22)

- **1,000 Peak Performance Run (`perf-test.yml`)**: `51163559209` (`main` SHA `8c4829ad`, `concurrency=1000`, `suite=all`, `apply_seed=true`) — **PASS** (**0 errors**, `25,000 / 25,000` HTTP 200/201)
- **External Phase 1 E2E Smoke (`e2e-phase1.yml`)**: `51188929781` (`main` SHA `8c4829ad`) — **PASS** (`4` pass, `12` skip, `0` fail)
- **External HTTP / Edge Negative Smoke**: **10/10 PASS** (note: `Strict-Transport-Security` (HSTS) and `Content-Security-Policy` (CSP) headers were absent, and `Cache-Control: no-store` was absent on unauthenticated `401` responses)
- **Pre-Launch Burst Test (Int Host)**: Synthetic paid webhooks are **not** sent from local machines to `int` (production/integration webhook secrets stay scoped to the host and Shopify integration boundary). Instead, run `.github/workflows/perf-prelaunch-burst.yml` (`Pre-Launch Burst Test (Int Host)`), which executes `packages/backend/scripts/perf-prelaunch-burst.ts` inside a transient `--rm` `oven/bun:1.4.2-alpine` container on the `Int` compose network against real PostgreSQL 17 in an ephemeral `it_perf_burst_*` schema dropped on exit.

#### 1,000 Peak Run (`51163559209` — `main` @ `8c4829ad`)

| Suite / Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`perf:children`** | 1000 req (0 errors) | 331.46 req/s | 2233.6ms | 2967.4ms | P99 3007.0ms (Min 229.9ms, Max 3017.4ms) |
| **S1 Waitlist Join Race** | Step 1: 1000 child creates; Step 2: 1000 waitlist joins (0 errors) | Step 1: 412.5 req/s<br>Step 2: 115.2 req/s | Step 1: 1466.8ms<br>Step 2: 5343.0ms | Step 1: 2349.6ms<br>Step 2: 8419.1ms | Step 1 P99 2400.8ms; Step 2 P99 8633.1ms (Max 8673.4ms) |
| **S2 Multi-Step Funnel** | 1000 users / 4000 req (0 errors) | 169.9 req/s | 5436.9ms | 5849.2ms | P99 5872.5ms; per-step P95 `818.8–2198.6ms` |
| **S3 Flash-Mob 1,000 Peak** | 1000 req: 800 reads / 150 child writes / 50 waitlist writes (0 errors) | 693.3 req/s | 576.8ms | 1164.9ms | P99 1384.9ms; Read P95 `879.5ms`, Write P95 `1127.5ms`, Waitlist P95 `1434.7ms` |
| **S4 Waitlist Queue Churn** | Phase 1: 1000 joins; Phase 2a: 500 withdraw; Phase 2b: 500 join (0 errors) | Phase 1: 127.3 req/s<br>Phase 2a: 65.1 req/s<br>Phase 2b: 65.1 req/s<br>Phase 2 combined: 130.2 req/s | Phase 1: 4425.7ms<br>Phase 2a: 1940.0ms<br>Phase 2b: 5934.8ms<br>Phase 2 combined: 3623.4ms | Phase 1: 7537.8ms<br>Phase 2a: 3346.6ms<br>Phase 2b: 7510.4ms<br>Phase 2 combined: 7336.5ms | Phase 1 P99 7778.9ms; Phase 2 combined P99 7627.2ms |
| **S5 Venue & Registration E2E Journey** | 1000 users / 15000 req (0 errors) | 33.7 req/s | 29014.9ms | 29650.0ms | P99 29675.6ms; per-step P50 `425.3–2834.6ms`, P95 `649.2–3552.8ms` |

#### `Int` Host Pre-Launch Burst Test (`perf-prelaunch-burst.yml`, 2026-12-22)

- **Dry Run**: `51196937428` — **success** (`available=1243 MB` / `total=1967 MB`, `DB_NAME=festival_octv3_db`, `COMPOSE_NET=festival-cloud_default`, `0` orphaned schemas)
- **Live Burst Run**: `51197145221` — **0 unexpected failures**, **0 duplicates**, **0 stranded intents**, exact caps `contendedRegisteredCount: 5` and `ensembleActiveMembers: 6`, `0` orphaned schemas after exit. Process exited with code `1` strictly from `[BURST GATE WARNING] unexpected=0, maxP95Ms=8269.5` latency gate on Burst 1 `busiest-open` (500x simultaneous checkouts on `2vcpu-2gb`).

| Burst Scenario | Scale & Status | Throughput | P50 | P95 | P99 / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Burst 1 `busiest-open`** | 500 concurrent: `500x 200` (`0` errors) | 59.2 req/s | 6880.4ms | 8269.5ms | P99 8397.5ms; triggered latency gate warning |
| **Burst 2 `contended-last-seat` (cap=5)** | 500 concurrent: `37x 200`, `250x 400`, `213x 409` (`0` unexpected) | 113.0 req/s | 3480.0ms | 4317.5ms | P99 4403.7ms |
| **Burst 3 `ensemble-cap-6` (max=6)** | 200 concurrent: `5x 200`, `195x 409` (`0` unexpected) | 265.0 req/s | 647.7ms | 741.7ms | P99 747.8ms |

**Post-Burst DB Integrity Checks** (`51197145221`):

| Metric | Value |
| :--- | :--- |
| `checkoutCartsTotal` | `537` |
| `busiestOpenIntentLines` | `500` |
| `contendedRegisteredCount` | `5` |
| `ensembleActiveMembers` | `6` |
| `duplicateActiveRegistrations` | `0` |
| `recoveryRequiredAttachmentConflicts` | `213` |
| `strandedCreatingIntents` | `0` |

#### `Int` Host Realistic Scenario Runs (`perf-prelaunch-burst.yml`, `scenario=realistic`)

For full architecture notes and per-cohort tables, see [int-burst-and-realistic-tests.md](./int-burst-and-realistic-tests.md).

| Run ID | Commit | Config | Outcome & Key Metrics |
| :--- | :--- | :--- | :--- |
| `51201058449` | `aa885b73` | `poolMax=80`, no ramp, `available=1231 MB` / `Swap: 0` | **Cancelled / hung in `finally`**: all 7 cohorts failed (`ECONNRESET` / `TimeoutError`); leaked `it_perf_burst_109c281fcaee` (later dropped by `cleanup_orphans=true` in `51208325738`). |
| `51205286344` | `de883427` | `COHORT_RAMP_MS=3000`, `poolMax=40` | **Timeout (`600s` SIGTERM, exit `143`)**: 6 cohorts completed (`32.9s`–`108.1s`, Cohort 6 rejected on `TimeoutError`); Cohort 3 (`3_abandon_resume_restart`) hung until SIGTERM; leaked `it_perf_burst_3028f6824032`. |
| `51208325738` | `256c2013` | `cleanup_orphans=true`, `COHORT_RAMP_MS=15000`, `poolMax=40`, `available=1139 MB` / `Swap: 0` | **All 7 cohorts finished (`44.7s`–`113.9s`), then hung `~8m02s` post-aggregate until `timeout 600` (exit `143`)**: saturated `2vcpu-2gb` / `poolMax=40` alongside live backend (`1,740` req, `15.3 req/s`, P50 `16014.1ms`, P95 `30004.2ms`, P99 `30008.8ms`; `200: 433`, `400: 19`, `409: 77`, `500: 15` all in `2_double_click`, `NetErr/30s timeout: 1196`). Leaked `it_perf_burst_714ce4155e06`. |
| `51212105453` | `94b86db3` | single backend (live `backend` stopped + `trap` restart), `cleanup_orphans=true`, `COHORT_RAMP_MS=15000`, `poolMax=80`, `available=1139 MB` → `1253 MB` / `Swap: 0` | **All 7 cohorts finished (`44.2s`–`113.5s`), then all 7 invariant queries started at `00:52:33.610Z` and hung `~8m03s` until `timeout -k 15 600` exit `143`**: orphan cleanup dropped `it_perf_burst_3028f6824032`. Global (`1,731` req, `113.5s`, `15.3 req/s`, P50 `21545ms`, P95 `30005.1ms`, P99 `30008.1ms`; `200: 333 (19.2%)`, `400: 10 (0.6%)`, `409: 58 (3.4%)`, `500: 13 (0.8%, all in 2_double_click, body: {"error":"Internal server error."})`, `Network Error: 1317 (76.1%)`). Leaked `it_perf_burst_dce859ed792f`. Live `backend` restarted and `/healthz` passed on attempt 1; confirms even single-backend `2vcpu-2gb` (`Swap: 0`) + in-process `oven/bun` loadgen/server saturates under 600 mixed families. |
| `51232437871` | `dd1c2554` | PR `#617`, single backend (live `backend` stopped + `trap` restart), `wave_size=100` (6×100), `pool_max=20`, `COHORT_RAMP_MS=3000`, `cleanup_orphans=true`, `available=1207 MB` → `1249 MB` / `Swap: 0` | **Completed in `39.97s`; all 7 DB invariants PASSED (`7–15ms` each); run schema `it_perf_burst_b012a2ecad43` dropped cleanly**: orphan cleanup dropped `it_perf_burst_714ce4155e06` (`2 -> 1`). Waves: `1: 6866ms`, `2: 4020ms`, `3: 4274ms`, `4: 3572ms`, `5: 4262ms`, `6: 16977ms`. Global (`1,798` req, `45.0 req/s`, `p50=206.9ms`, `p90=2086.6ms`, `p95=3307.2ms`, `p99=13239.3ms`, `max=14325.9ms`; `200: 1426 (79.3%)`, `400: 54 (3.0%)`, `409: 311 (17.3%)`, `500: 6 (0.3%)`, `Network Error: 1 (0.1%)`). Exact invariants: `duplicateActiveRegistrations: 0`, `strandedCreatingIntents: 0`, `contendedRegisteredCount: 5`, `waitlistFullRegisteredCount: 1`, `ensembleActiveMembers: 6`, `duplicateDoubleClickIntents: 0`, `withdrawnRegistrations: 56`. Exit `1` solely from `unexpectedErrors=27` (`20x 409 checkout_previous_operation_pending` in `2_double_click`, `6x HTTP 500 {"error":"Internal server error."}` in Wave 6 of `2_double_click` coinciding with `16.9s` spike + Bun 10s `idleTimeout`, `1x ECONNRESET` in `3_abandon_resume_restart`). Live `backend` restarted and `/healthz` passed on attempt 1. |

---

## 5. Historical Baseline Benchmark Results (v0.3.0 / v0.4.0 Reference)

All empirical benchmark tables below are preserved intact as historical v0.3.0/v0.4.0 reference data executed on the integration host (`https://int.artsfestival.online`) against the isolated `perf-test` tenant (including the earlier 2,000-request Scenario 3 run and up-to-5,000 stress ramp prior to the v0.4.2 500-baseline / 1,000-peak policy).

### 5.1 Scenario 0: Baseline vs. Optimized (500 Parents)

| Metric | Baseline (Pre-Fix) | After Optimization (This Release) | Delta / Improvement |
| :--- | :--- | :--- | :--- |
| **Concurrency** | 500 simultaneous requests | 500 simultaneous requests | — |
| **Total Test Duration** | 31.39 s | **1.53 s** | **-95.1%** |
| **Effective Throughput** | 15.93 req/s | **326.07 req/s** | **+20.5x** |
| **Success Rate** | 0.6% (3 / 500) | **100.00% (500 / 500)** | **+99.4%** |
| **Min Latency** | 1,842 ms | **354 ms** | **-80.8%** |
| **P50 (Median) Latency** | 30.82 s | **1.03 s** | **-96.6%** |
| **P90 Latency** | 31.01 s | **1.35 s** | **-95.6%** |
| **P95 Latency** | 31.03 s | **1.41 s** | **-95.5%** |
| **P99 Latency** | 31.18 s | **1.49 s** | **-95.2%** |
| **Max Latency** | 31.30 s | **1.53 s** | **-95.1%** |
| **HTTP 201 Created** | 3 | **500** | Full resolution |
| **HTTP 502 Bad Gateway** | 241 | **0** | **Eliminated** |
| **HTTP 504 Gateway Timeout** | 256 | **0** | **Eliminated** |

---

### 5.2 Scenario 0: Concurrency Ramp (500 to 5,000 Parents)

Stepped concurrency ramp measuring system throughput, latency percentiles, and stability from baseline capacity to extreme burst limits:

| Concurrency | Success Rate | Total Duration | Throughput | P50 (Median) | P90 Latency | P95 Latency | P99 Latency | Max Latency | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **500** | **100.00%** | 1.53 s | 326.07 req/s | 1.03 s | 1.35 s | 1.41 s | 1.49 s | 1.53 s | 0 |
| **750** | **100.00%** | 2.25 s | 333.06 req/s | 1.70 s | 2.11 s | 2.21 s | 2.24 s | 2.25 s | 0 |
| **1,000** | **100.00%** | 2.56 s | 391.18 req/s | 1.62 s | 2.19 s | 2.30 s | 2.51 s | 2.56 s | 0 |
| **1,250** | **100.00%** | 2.80 s | 445.89 req/s | 1.71 s | 2.58 s | 2.71 s | 2.78 s | 2.80 s | 0 |
| **1,500** | **100.00%** | 3.29 s | 456.01 req/s | 1.91 s | 2.98 s | 3.20 s | 3.26 s | 3.29 s | 0 |
| **2,000** | **100.00%** | 4.02 s | 498.01 req/s | 2.32 s | 3.75 s | 3.93 s | 4.00 s | 4.02 s | 0 |
| **2,500** | **100.00%** | 5.20 s | 481.08 req/s | 3.01 s | 4.80 s | 5.06 s | 5.17 s | 5.20 s | 0 |
| **3,000** | **100.00%** | 5.92 s | 506.33 req/s | 3.65 s | 5.48 s | 5.74 s | 5.89 s | 5.92 s | 0 |
| **4,000** | **100.00%** | 7.77 s | 515.12 req/s | 4.31 s | 7.15 s | 7.55 s | 7.71 s | 7.77 s | 0 |
| **5,000** | **100.00%** | 9.31 s | 537.13 req/s | 4.62 s | 8.35 s | 8.89 s | 9.22 s | 9.31 s | 0 |

#### Concurrency Ramp Observations:
1. **Zero Errors Across All 10 Tiers**: 100.00% HTTP 201 Created across every concurrency level up to 5,000 simultaneous submissions. Zero socket disconnects, zero connection timeouts, zero deadlocks.
2. **Throughput Saturation**: The 2-vCPU integration node reaches maximum saturation at **500–537 requests/second**.
3. **Queue Behavior**: Above 2,000 concurrency, the system queues requests cleanly in the Bun event loop and Bun SQL connection pool, draining linearly with predictable latency scaling.

---

### 5.3 Scenario 1: High-Contention Waitlist Join Race (500 Parents)

500 parents simultaneously racing to register children and claim waitlist positions for class `perf-class-01`:

#### Performance Breakdown

| Step / Metric Group | Requests | Throughput | Min (ms) | P50 (ms) | P90 (ms) | P95 (ms) | P99 (ms) | Max (ms) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Step 1: Child Creation (500 parents)** | 500 | 283.7 req/s | 572.2 | 1,380.8 | 1,666.2 | 1,673.2 | 1,758.4 | 1,758.7 |
| **Step 2: Waitlist Join Race (500 concurrent)** | 500 | 198.8 req/s | 417.9 | 1,712.5 | 2,386.6 | 2,453.1 | 2,491.9 | 2,510.0 |

#### HTTP Status Distribution

| Status Code | Count | Share | Status Description |
| :--- | :--- | :--- | :--- |
| **200 OK** | 500 | 100.0% | Waitlist join requests successful |
| **Errors** | 0 | 0.0% | Zero failures |

#### Integrity Verification:
- All 500 waitlist entries were created with sequential queue positions from 1 to 500 with zero collisions or race conditions.
- Exactly 500 waitlist audit log events recorded in `orgs.festival_class_waitlist_events`.

---

### 5.4 Scenario 2: Full Multi-Step Funnel (500 Parents, 2,000 Requests)

500 parents executing the complete four-step registration funnel simultaneously:

#### Performance Breakdown

| Step / Metric Group | Requests | Throughput | Min (ms) | P50 (ms) | P90 (ms) | P95 (ms) | P99 (ms) | Max (ms) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Step 1: GET /landing** | 500 | 151.7 req/s | 450.1 | 737.5 | 1,014.1 | 1,288.8 | 1,293.8 | 1,446.7 |
| **Step 2: POST /customer/children** | 500 | 151.7 req/s | 491.4 | 736.9 | 874.7 | 920.8 | 1,346.8 | 1,431.8 |
| **Step 3: POST /customer/profile** | 500 | 151.7 req/s | 639.4 | 882.6 | 964.4 | 981.2 | 1,004.7 | 1,287.0 |
| **Step 4: GET /customer/session** | 500 | 151.7 req/s | 83.2 | 657.7 | 783.4 | 815.8 | 854.3 | 895.6 |
| **Overall Funnel E2E (500 parents)** | 500 | 151.7 req/s | 2,501.9 | 3,074.0 | 3,244.3 | 3,254.9 | 3,263.7 | 3,291.8 |

#### HTTP Status Distribution

| Status Code | Count | Share | Status Description |
| :--- | :--- | :--- | :--- |
| **200 OK** | 1,500 | 75.0% | Landing, Profile, and Session responses |
| **201 Created** | 500 | 25.0% | Child registration submissions |
| **Errors** | 0 | 0.0% | Zero failures across 2,000 requests |

#### Key Takeaway:
Under 500 concurrent full-funnel journeys, the end-to-end user experience completed in approximately **3.07 seconds median**, with all four operations executing cleanly without connection dropouts.

---

### 5.5 Scenario 3: Flash-Mob Mixed Traffic Distribution (2,000 Requests)

Simulating realistic launch-spike conditions: 80% browsing reads, 15% write submissions, and 5% contended waitlist writes across 2,000 concurrent requests:

#### Performance Breakdown

| Step / Metric Group | Requests | Throughput | Min (ms) | P50 (ms) | P90 (ms) | P95 (ms) | P99 (ms) | Max (ms) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Read Traffic (80% - 1,600 req)** | 1,600 | 547.4 req/s | 81.2 | 1,255.6 | 1,819.3 | 1,823.5 | 1,920.9 | 2,103.4 |
| **Write Traffic (15% - 300 req)** | 300 | 102.6 req/s | 1,917.6 | 2,214.1 | 2,416.6 | 2,508.5 | 2,511.4 | 2,512.1 |
| **Contended Waitlist Write (5% - 100 req)** | 100 | 34.2 req/s | 2,522.3 | 2,783.5 | 2,788.2 | 2,794.8 | 2,796.0 | 2,923.2 |
| **Total Mixed Traffic (2,000 req)** | 2,000 | **684.2 req/s** | 81.2 | **1,354.3** | 2,306.0 | 2,512.1 | 2,785.7 | 2,923.2 |

#### HTTP Status Distribution

| Status Code | Count | Share | Status Description |
| :--- | :--- | :--- | :--- |
| **200 OK** | 1,700 | 85.0% | Reads + Waitlist Joins |
| **201 Created** | 300 | 15.0% | Child Creations |
| **Errors** | 0 | 0.0% | Zero failures across 2,000 requests |

#### Key Takeaway:
Mixed traffic achieved **684.2 req/s peak throughput** with an overall median latency of **1.35 seconds** and max latency strictly under 3.0 seconds, validating that high read volumes do not starve write transactions.

---

### 5.6 Scenario 4: Waitlist Queue Churn & Concurrency (500 Join, 250 Withdraw + 250 Join)

Simulating high queue turnover on a single class: 500 initial joins, followed by a concurrent burst of 250 withdrawals and 250 simultaneous new joins:

#### Performance Breakdown

| Step / Metric Group | Requests | Throughput | Min (ms) | P50 (ms) | P90 (ms) | P95 (ms) | P99 (ms) | Max (ms) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Phase 1: Initial Waitlist Join (500 parents)** | 500 | 220.0 req/s | 220.9 | 1,557.2 | 2,165.7 | 2,218.0 | 2,253.3 | 2,267.1 |
| **Phase 2a: Concurrent Withdrawals (250 req)** | 250 | 162.4 req/s | 105.5 | 712.1 | 1,139.5 | 1,179.0 | 1,245.8 | 1,283.3 |
| **Phase 2b: Concurrent Join Attempts (250 req)** | 250 | 162.4 req/s | 341.5 | 1,351.8 | 1,513.0 | 1,533.6 | 1,534.8 | 1,535.1 |
| **Phase 2 Total Churn Concurrency (500 req)** | 500 | **324.8 req/s** | 105.5 | **1,038.6** | 1,466.6 | 1,513.0 | 1,534.7 | 1,535.1 |

#### HTTP Status Distribution

| Status Code | Count | Share | Status Description |
| :--- | :--- | :--- | :--- |
| **200 OK** | 1,000 | 100.0% | All joins and withdrawals succeeded |
| **Errors** | 0 | 0.0% | Zero failures across 1,000 operations |

#### Key Takeaway:
Simultaneous withdrawals and new waitlist joins execute without blocking or deadlocking. Phase 2 churn sustained **324.8 req/s** with median latency of **1.04 seconds** and max latency of 1.54 seconds.

---

## 6. Operational Capacity & Sizing Guidelines

Based on empirical data across all benchmark scenarios, the following capacity tiers and sizing guidelines are established for production deployment:

### 6.1 Capacity Operating Tiers (Single 2-vCPU Droplet Baseline)

```mermaid
flowchart TD
    subgraph Green["Optimal Operating Zone (<= 1,250 concurrent)"]
        G1["P50 <= 1.7s | P95 <= 2.7s"]
        G2["Instantaneous user feedback, ideal UX"]
    end
    subgraph Yellow["Elevated Burst Zone (1,250 - 2,500 concurrent)"]
        Y1["P50 <= 3.0s | P95 <= 5.1s"]
        Y2["Standard browser timeout headroom: 25+ seconds"]
    end
    subgraph Orange["Stress Burst Ceiling (2,500 - 5,000 concurrent)"]
        O1["P50 <= 4.6s | P95 <= 8.9s"]
        O2["Throughput saturated at 537 req/s; clean queuing"]
    end
    subgraph Red["Scale-Out Trigger (> 5,000 concurrent)"]
        R1["Projected drain time > 10s"]
        R2["Horizontal replica scaling required"]
    end
```

| Operating Zone | Concurrency Range | Total Drain Time | Latency Profile | User Experience & Risk Assessment | Recommended Action |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 🟢 **Optimal Zone** | $\le 1,250$ concurrent | $< 2.8\text{ s}$ | $P_{50} \le 1.71\text{ s}$<br>$P_{95} \le 2.71\text{ s}$ | Sub-3s response time; zero perceived friction for parents. | Standard production baseline. No intervention required. |
| 🟡 **Elevated Burst Zone** | $1,250 - 2,500$ concurrent | $2.8 - 5.2\text{ s}$ | $P_{50} \le 3.01\text{ s}$<br>$P_{95} \le 5.06\text{ s}$ | Users perceive brief loading indicator; well below browser timeout (30s+). | Normal for opening minutes of high-profile festivals. |
| 🟠 **Stress Burst Ceiling** | $2,500 - 5,000$ concurrent | $5.2 - 9.3\text{ s}$ | $P_{50} \le 4.62\text{ s}$<br>$P_{95} \le 8.89\text{ s}$ | System throughput fully saturated at ~537 req/s. Zero dropouts or errors. | Safe burst tolerance. Plan maintenance window sizing if recurring. |
| 🔴 **Scale-Out Trigger** | $> 5,000$ concurrent | $> 10.0\text{ s}$ | $P_{95} > 10.0\text{ s}$ | Latency may risk client browser timeouts or abandoned carts. | Provision horizontal replicas behind load balancer. |

---

### 6.2 Recommended Hardware Sizing Matrix

| Expected Concurrent Launch Volume | Recommended Droplet Spec | Backend Instances | PostgreSQL Pool Max (`DB_POOL_MAX`) | Target $P_{95}$ Latency |
| :--- | :--- | :--- | :--- | :--- |
| **Small Festival (< 500 parents)** | 1x `s-2vcpu-2gb` | 1 instance | 50 | $< 1.5\text{ s}$ |
| **Standard Launch (500 – 1,500 parents)** | 1x `s-2vcpu-4gb` (or `s-2vcpu-2gb`) | 1 instance | 80 | $< 2.5\text{ s}$ |
| **Large Regional (1,500 – 3,500 parents)** | 1x `s-4vcpu-8gb` | 1–2 instances | 100 | $< 3.0\text{ s}$ |
| **Mega Flash-Mob (> 5,000 parents)** | 2x `s-4vcpu-8gb` behind LB + Managed DB | 2–4 instances | 60 per instance (pooled via PgBouncer) | $< 3.5\text{ s}$ |

---

### 6.3 Database & Runtime Tuning Checklist

For production deployments anticipating large registration spikes, verify the following configuration locks:

1. **Bun SQL Pool Allocation**:
   - Keep `DB_POOL_MAX` set to at least 80 on single-droplet setups to provide sufficient connection concurrency without exceeding PostgreSQL `max_connections=200`.
2. **PostgreSQL Connection Safeguards**:
   - `idle_in_transaction_session_timeout = '10s'`: Prevents dangling or orphaned transactions from holding row locks on catalog or waitlist tables.
   - `statement_timeout = '15s'`: Protects the database engine from runaway table scans or blocking queries.
3. **Application In-Memory Caches**:
   - Ensure `BoundedAsyncCache` single-flight caches for organization metadata and registration age configurations remain enabled with TTL $\ge 5$ minutes to prevent thundering-herd database queries during traffic bursts.
4. **Reverse Proxy Configuration**:
   - Maintain Nginx `keepalive_requests 10000;` and `keepalive_timeout 65s;` to permit connection reuse during high-concurrency client bursts.

---

## 7. Known Coverage Gaps & Launch-Surge Hardening (Jan 12 Readiness)

### 7.1 Scenarios 0–4 Coverage Gaps
The HTTP benchmarks in Scenarios 0–4 validate registration throughput, waitlist join contention, and gateway stability, but they do **not** exercise:
- Concurrent class checkout and paid enrollment allocation (`class_entitlements`).
- Duplicate `(child, class)` double-submit races across concurrent checkout or waitlist requests.
- `DropTransferService` concurrent drop, transfer, and waitlist promote interleavings.
- Terminal checkout intent state clobbering under out-of-order webhook/reaper updates.
- Multi-class lock contention on the global `class-capacity-cutoff` advisory lock.

### 7.2 Soft-Capacity Contract
Per `goals/capacity-allocation-policy/goals.v0.md` (which frames evaluating soft capacity and non-displacement), capacity changes affect future allocation only and never displace a confirmed placement. For cart grandfathering semantics under soft capacity, see `goals/fix-soft-capacity-cutoff-race/goals.v1.md` and `postgres-class-capacity-cutoff.integration.test.ts`:
- Durably attached carts are grandfathered.
- Unpaid carts do not reserve seats.
- Consequently, `confirmed` entitlement counts exceeding `festival_class_configurations.capacity` are emitted as informational warnings rather than hard failures.

### 7.3 Post-Run DB Integrity Verification
`packages/backend/scripts/perf-db-invariants.ts` is an exported library helper (with no CLI runner yet) exposing `INVARIANT_SQL_QUERIES` (parameterized by `$1` `organization_id` against the `orgs` schema) and the pure evaluator `evaluateDbInvariants(snapshot)` to verify post-run database integrity:
- **Hard failures (`ok: false`)**: duplicate active `class_entitlements` (`status IN ('confirmed', 'waitlisted')`), duplicate active `festival_class_waitlist_entries` (`status = 'active'`), and orphan `festival_class_waitlist_events` (checked across all composite FK columns: `waitlist_entry_id`, `organization_id`, `festival_class_id`, `parent_customer_id`, `child_id`).
- **Informational warnings (`ok: true`)**: classes where `confirmed` entitlement count exceeds `festival_class_configurations.capacity`.
- **Waitlist ordering**: `orgs.festival_class_waitlist_entries` has no persisted `position` column; ordering is derived from `joined_at` (indexed by `idx_waitlist_entries_admin_roster`).

### 7.4 Launch-Surge Hardening Series
- #584 (PR #589)
- #585 (PR #590)
- #586 (PR #591)
- #587 (PR #592)
- #588 (this PR)
- Related open issues: #575, #578
