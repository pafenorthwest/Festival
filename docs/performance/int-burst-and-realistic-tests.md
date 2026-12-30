# Integration Host Burst & Realistic Launch Tests

This document describes the architecture, safety controls, teardown guarantees, and empirical `2026-12-22` run log for the in-process Integration (`Int`) host performance workflows (`.github/workflows/perf-prelaunch-burst.yml`), covering both `perf-prelaunch-burst.ts` and `perf-jan12-realistic.ts`, and compares them against the external `perf-test.yml` suite.

For the full historical benchmark archive and v0.3.0–v1.1.0 tables, see [release-benchmarks.md](./release-benchmarks.md).

---

## 1. How `.github/workflows/perf-prelaunch-burst.yml` Works

`.github/workflows/perf-prelaunch-burst.yml` (`Pre-Launch Burst Test (Int Host)`) runs high-contention, webhook-confirmed registration scenarios directly against the real PostgreSQL 17 instance on the `Int` host (`ubuntu-s-2vcpu-2gb`) without exposing webhook secrets externally or touching the live `festival_db` / `orgs` schema data.

### Safety Guards & Inputs

- **Job `guard-check`** runs before any SSH connection:
  - Restricts `github.actor` to authorized maintainers (`gustobru`, `ericpassmore`, `gttps`).
  - Requires `confirmation == 'RUN_BURST_TEST'`.
- **Workflow inputs**:
  - `confirmation`: literal string `'RUN_BURST_TEST'`.
  - `dry_run`: boolean (default `false`); runs RAM check, DB/network resolution, `pg_isready`, and schema count check, then exits cleanly without launching a Bun container.
  - `scenario`: choice (`burst` | `realistic`, default `burst`). Remote script validates `SCENARIO` with a strict `case` statement and exits `1` on any other value.
  - `cleanup_orphans`: boolean (default `false`); drops orphaned schemas matching the exact regex `^it_perf_burst_[0-9a-f]{12}$` before running, printing the exact dropped schema names and before/after counts.
- **Concurrency**: `group: perf-prelaunch-burst-int`, `cancel-in-progress: false` so two burst runs never overlap on the `2vcpu-2gb` droplet.

### Host Checks & Container Isolation

1. **Git checkout**: Fetches and checks out the exact `DEPLOY_SHA` (`github.sha`) in `/opt/Festival` (detached HEAD).
2. **Memory safety check**: Runs `free -m` and aborts if available RAM (`Mem:` column 7) is below **300 MB**.
3. **Database & network resolution**:
   - Reads `POSTGRES_DB` (or `DATABASE`) from `cloud-setup/.env`, falling back to `festival_octv3_db` if present, else the first non-template DB.
   - Resolves the running Postgres container ID via `docker compose ps -q postgres` and inspects its Docker Compose network (`COMPOSE_NET`).
   - Runs `pg_isready` and logs the count of pre-existing `it_perf_burst_*` schemas.
4. **Transient container execution**:
   - Runs `docker run --rm --network "$COMPOSE_NET"` with `oven/bun:1.4.2-alpine`, mounting `/opt/Festival:/src:ro`.
   - Passes `-e DB_POOL_MAX=40` so the burst container and live backend do not contend over PostgreSQL's `max_connections = 200` on the `2vcpu-2gb` droplet.
   - Copies workspace manifests, `packages/common`, and `packages/backend` into `/app`, runs `bun install --frozen-lockfile`, builds `common`, and executes:
     ```sh
     timeout -k 15 600 bun run "$SCRIPT_PATH"
     ```
     (using integer seconds for BusyBox `timeout` in `oven/bun:1.4.2-alpine`) so a wedged script fails fast after 10 minutes (SIGKILL after +15s) instead of hanging until the 30-minute SSH timeout.
5. **Secret handling**:
   - Reads `DB_PASSWORD` from `cloud-setup/.env` (stripping surrounding quotes and `\r`) and passes it as an environment variable rather than embedding it in the shell script text.
   - Inside the container, constructs `DATABASE_URL` via Bun using `encodeURIComponent(process.env.DB_PASSWORD)` and `encodeURIComponent(process.env.PGDATABASE)`, exports `DATABASE_URL`, and immediately runs `unset DB_PASSWORD`.
   - After `docker run` exits, the host script also runs `unset DB_PASSWORD` and logs the remaining `it_perf_burst_*` schema count (warning if the count changed upward).
6. **Schema isolation & teardown**:
   - Every run creates a unique ephemeral schema `it_perf_burst_<12-hex-chars>` via `provisionPostgresTestSchema(schema)` and `initializePostgresSchema(schema)`.
   - Teardown drops the ephemeral schema with `DROP SCHEMA IF EXISTS <schema> CASCADE`.

---

## 2. `perf-prelaunch-burst.ts` Structure

Source: `packages/backend/scripts/perf-prelaunch-burst.ts` and `packages/backend/scripts/perf-prelaunch-burst-seed.ts`.

Seeds an isolated organization, festival (`burst-2027`), Piano division, Solo & Ensemble subtypes, teacher membership, **500** customer/child/session records (`burst-cust-0000`..`0499`), plus 1 primary user for the ensemble draft (`burst-cust-ens-primary`), and 3 classes:
- `busiest-open` (Solo, `capacity = 500`)
- `contended-last-seat` (Solo, `capacity = 5`)
- `ensemble-cap-6` (Ensemble, `capacity = 10`, `minimumPerformers = 3`, `maximumPerformers = 6`)

Uses an in-process `Bun.serve` on `127.0.0.1:0` with a stubbed `ClassCheckoutStorefront` and real PostgreSQL 17. Executes **3 sequential zero-ramp `Promise.all` bursts**:

| Burst | Concurrency | Target | Notes |
| :--- | :--- | :--- | :--- |
| **Burst 1** | 500 | `POST .../registration/checkout` on `busiest-open` | Resets `checkout_intents.status = 'approved'` after Burst 1 so users can re-checkout in Burst 2. |
| **Burst 2** | 500 | `POST .../registration/checkout` on `contended-last-seat` (`cap = 5`) | First 5 HTTP `200` responses call `confirmVerifiedPayment` directly (`gid://shopify/Order/contended-<slot>`). Expected conflicts: `sold_out`, `class_capacity_full`, `capacity`, `checkout_attachment_incomplete`. |
| **Burst 3** | 200 | `POST .../ensembles/join` on `ensemble-cap-6` (`max = 6`) | Expected conflicts: `maximum`, `performers`, `ensemble`. |

### `runPostBurstDbChecks`

Reports and enforces:
- `checkoutIntentsByStatus`
- `classCheckoutExecutionsByStateCheckpoint`
- `checkoutCartsTotal`
- `busiestOpenIntentLines`
- `contendedRegisteredCount` (**must be <= 5**)
- `ensembleActiveMembers` (**must be <= 6**)
- `duplicateActiveRegistrations` (**must be 0**)
- `recoveryRequiredAttachmentConflicts`
- `strandedCreatingIntents` (**must be 0**)

Exit code is set to `1` if `totalUnexpected > 0 || maxP95 > 2500`.

---

## 3. `perf-jan12-realistic.ts` Structure

Source: `packages/backend/scripts/perf-jan12-realistic.ts`, `packages/backend/scripts/perf-jan12-realistic-cohorts.ts`, and `packages/backend/scripts/perf-jan12-realistic-seed.ts`.

Reuses `seedBurstEnvironment` (500 users + 3 classes + ensemble draft) and adds `seedExtraUsersAndWaitlistClass` (**100** extra users + 1 filler user who occupies the single seat of `waitlist-full`, `capacity = 1`). Total: **600 concurrent families** launched simultaneously across **7 cohorts** via `Promise.allSettled`:

| Cohort | Users | Slice | Behavior |
| :--- | :--- | :--- | :--- |
| **`1_fast_buyers`** | 180 | `0..179` | Arrival jitter `0..COHORT_RAMP_MS` (default `15000ms`) → `GET eligible-classes` → `POST checkout` (`busiest-open`) → `confirmVerifiedPayment` (if `200`) → `GET class-registrations`. |
| **`2_double_click`** | 120 | `180..299` | Arrival jitter `0..COHORT_RAMP_MS` (default `15000ms`) → 2 concurrent `POST checkout` with identical `Idempotency-Key` → `GET pending-checkout` → `GET class-registrations` → 3rd replay `POST checkout` with same `Idempotency-Key`. Records keys for duplicate-intent check. |
| **`3_abandon_resume_restart`** | 90 | `300..389` | Arrival jitter `0..COHORT_RAMP_MS` (default `15000ms`) → `POST checkout` → sleep 200–500ms → `GET pending-checkout` → first 45 call `POST pending-checkout/:ref/resume`; last 45 call `GET` then `POST checkout/restart`. First 45 confirm payment. |
| **`4_last_seat_contention`** | 60 | `390..449` | Arrival jitter `0..COHORT_RAMP_MS` (default `15000ms`) → `POST checkout` on `contended-last-seat` (`cap = 5`). First 5 HTTP `200` responses confirm payment. |
| **`5_waitlist_churn`** | 80 | `450..529` | Arrival jitter `0..COHORT_RAMP_MS` (default `15000ms`) → `POST waitlist` on `waitlist-full`. First 30 withdraw; first 15 re-join. All end with `GET waitlist`. |
| **`6_post_reg_withdrawals`** | 30 | `530..559` | Arrival jitter `0..COHORT_RAMP_MS` (default `15000ms`) → `POST checkout` (`busiest-open`) → `confirmVerifiedPayment` → `GET class-registrations` → `POST class-registrations/:id/withdraw`. |
| **`7_ensemble_contention`** | 40 | `560..599` | Arrival jitter `0..COHORT_RAMP_MS` (default `15000ms`) → `POST ensembles/join` on `ensemble-cap-6` (`max = 6`). |

### 7 Hard DB Invariants (`runPostScenarioDbChecks`)

1. `duplicateActiveRegistrations === 0` (unique active registration per `(festival_class_id, child_id)`)
2. `strandedCreatingIntents === 0` (no `creating` intent with `NULL` `cart_reference` outside `recovery_required`)
3. `contendedRegisteredCount <= 5`
4. `waitlistFullRegisteredCount <= 1`
5. `ensembleActiveMembers <= 6`
6. `duplicateDoubleClickIntents === 0` (unique `(customer_id, idempotency_key)` in `checkout_intents` for cohort 2 keys)
7. `withdrawnRegistrations > 0`

### Timeout, Arrival Ramp & Teardown Hardening (PR follow-up to `51201058449` & `51205286344`)

- Each user waits `jitter(RAMP_MS)` where `RAMP_MS = parseRampMs(process.env.COHORT_RAMP_MS)` (defaults to `15000` on empty/non-finite/negative input) before starting, spreading arrivals over 15 seconds (~40 families/sec on a `2vcpu-2gb` droplet).
- Every HTTP call in `timedFetch` uses `init.signal ?? AbortSignal.timeout(30_000)` and catches abort/fetch errors cleanly (recording `status: 0`, `outcome: "unexpected_error"`), preventing `Promise.allSettled` from hanging indefinitely.
- Every in-process `confirmPayment` call is wrapped in a bounded 30s `withTimeout(...)` and catches errors cleanly (recording `status: 0`, `outcome: "unexpected_error"`).
- In `runAbandonersCohort`, `confirmPayment` is only invoked when `i < 45 && checkoutRes.status === 200`.
- In `runWithdrawCohort`, non-200 checkouts return cleanly and missing registration IDs are recorded as `unexpected_error` instead of throwing and aborting the cohort.
- Each cohort logs `[cohort:<name>] finished in <ms>ms` (or `rejected`) so progress is visible in CI logs.
- `finally` wraps `stopReaper?.()`, `drain?.()`, `server.stop(true)`, and `DROP SCHEMA IF EXISTS <schema> CASCADE` in independent `try/catch` blocks so a failure in one step never skips schema cleanup.
- `finally` always calls `await sql.close({ timeout: 5 })` (with `sql.close()` fallback) so idle PostgreSQL TCP sockets never keep the Bun event loop alive after `main()` finishes.
- **Orphaned schema cleanup**: leaked schemas `it_perf_burst_109c281fcaee` (from `51201058449`) and `it_perf_burst_3028f6824032` (from `51205286344`) remain in `festival_octv3_db` and can be dropped safely via the `cleanup_orphans: true` workflow input.

---

## 4. `perf-test.yml` vs. `perf-prelaunch-burst.yml`

| Dimension | `perf-test.yml` | `perf-prelaunch-burst.yml` |
| :--- | :--- | :--- |
| **Load path** | GitHub Actions runner → Cloudflare / TLS / Nginx → live backend container → PostgreSQL 17 | Transient `oven/bun:1.4.2-alpine` container on `Int` compose network → in-process `Bun.serve` (`127.0.0.1:0`) → PostgreSQL 17 |
| **Tenant / schema** | Dedicated `perf-test` organization in live `orgs` schema (seeded by `04-perf-test.sql`, cleaned up post-run) | Ephemeral `it_perf_burst_*` schema dropped on exit |
| **Workloads** | `perf:children` + Scenarios S1–S5 (child creation, waitlist race, funnel, flash-mob, queue churn, E2E journey) | `burst` (3 bursts: 500 `busiest-open`, 500 `contended-last-seat`, 200 `ensemble-cap-6`) or `realistic` (600 families, 7 cohorts) |
| **Shopify storefront & webhooks** | Not exercised (read/waitlist/child/pending-checkout/restart paths only) | Stubbed storefront + direct in-process `confirmVerifiedPayment` calls |
| **Why local→`int` synthetic webhooks don't work on `perf-test`** | Production/integration Shopify webhook signing secrets stay scoped to the `Int` host and Shopify integration boundary; synthetic paid webhooks are never sent from local machines or external CI runners to `https://int.artsfestival.online`. | Calling `confirmVerifiedPayment` inside the ephemeral schema tests real DB locking, idempotency, capacity enforcement, and withdrawal state transitions without weakening webhook auth on `Int`. |

---

## 5. Session Run Log (`2026-12-22`)

| Run ID | Workflow | Commit / Ref | Config / Scope | Outcome & Key Metrics |
| :--- | :--- | :--- | :--- | :--- |
| `51143135539` | `integration.yml` | `e02e8c9e` | Deploy + verify + smoke | **PASS** (`verify`, `deploy-integration`, `smoke-test`) |
| `51146508561` | `perf-test.yml` | `e02e8c9e` | `concurrency=500`, `suite=all`, pre-`#575` | **PASS** (0 errors): `perf:children` P95 `2028.2ms`; S1 Step 2 P95 `3973.9ms`; S2 P95 `3801.0ms`; S3 P95 `1438.3ms` (`562.7 req/s`); S4 Phase 2 P95 `3225.1ms`; S5 P95 `16851.2ms` |
| `51147810453` | `hardening-verify.yml` | `e02e8c9e` | Host & edge hardening check | **PASS** |
| `51147816337` | `monitoring-verify.yml` | `e02e8c9e` | Monitoring stack check | **PASS** |
| `51150775436` | `integration.yml` | `877bbccc` | Post-`#575` deploy + verify + smoke | **PASS** (`verify`, `deploy-integration`, `smoke-test`) |
| `51152089681` | `perf-test.yml` | `877bbccc` | `concurrency=500`, `suite=all`, post-`#575` | **PASS** (0 errors, 83s): `perf:children` P95 `1880.3ms` (`-7.3%`); S2 P95 `3239.9ms` (`-14.8%`); S3 P95 `1290.8ms` (`656.2 req/s`); S4 Phase 2 P95 `2749.0ms` (`-14.8%`); S5 P95 `15508.4ms` (`-8.0%`) |
| `51152429909` | `perf-test.yml` | `877bbccc` | `concurrency=1000`, `apply_seed=false` | **Failed (expected seed collision)**: prior state was not reset when `apply_seed=false`; superseded by `51152733280` with `apply_seed=true` |
| `51152733280` | `perf-test.yml` | `877bbccc` | `concurrency=1000`, `suite=all`, `apply_seed=true`, post-`#575` | **PASS** (0 errors, 25,000 / 25,000 HTTP 200/201, 113s): `perf:children` P95 `3028.6ms`; S1 Step 2 P95 `7821.9ms`; S2 P95 `7235.4ms`; S3 P95 `1306.4ms` (`626.2 req/s`); S4 Phase 2 P95 `5430.8ms`; S5 P95 `28700.2ms` |
| `51161132367` | `integration.yml` | `8c4829ad` | Deploy + verify + smoke | **PASS** (`verify`, `deploy-integration`, `smoke-test`) |
| `51163559209` | `perf-test.yml` | `8c4829ad` | `concurrency=1000`, `suite=all`, `apply_seed=true` | **PASS** (0 errors, 25,000 / 25,000 HTTP 200/201): `perf:children` P95 `2967.4ms`; S1 Step 2 P95 `8419.1ms`; S2 P95 `5849.2ms`; S3 P95 `1164.9ms` (`693.3 req/s`); S4 Phase 2 P95 `7336.5ms`; S5 P95 `29650.0ms` |
| `51188929781` | `e2e-phase1.yml` | `8c4829ad` | External Phase 1 E2E smoke + HTTP edge negative smoke | **PASS** (`4` pass, `12` skip, `0` fail); 10/10 HTTP edge negative smoke pass (noted missing HSTS, CSP, and `Cache-Control: no-store` on unauthenticated `401` responses) |
| `51196937428` | `perf-prelaunch-burst.yml` | `aa885b73` | `dry_run=true` | **PASS** (`available=1243 MB` / `total=1967 MB`, `DB_NAME=festival_octv3_db`, `COMPOSE_NET=festival-cloud_default`, `0` orphaned schemas) |
| `51197145221` | `perf-prelaunch-burst.yml` | `aa885b73` | `scenario=burst`, `dry_run=false` | **0 unexpected errors**, **0 duplicates**, **0 stranded intents**, exact caps (`contendedRegisteredCount: 5`, `ensembleActiveMembers: 6`), `0` orphaned schemas. Exit code `1` solely from `[BURST GATE WARNING] unexpected=0, maxP95Ms=8269.5` on Burst 1 `busiest-open` (500 concurrent checkouts on `2vcpu-2gb`). |
| `51201058449` | `perf-prelaunch-burst.yml` | `aa885b73` | `scenario=realistic`, `dry_run=false` | **Failed & hung until SSH cancel**: `23:47:20Z` seeded 600 users in `1844ms` (`it_perf_burst_109c281fcaee`, `poolMax=80`, `available=1231 MB`, `Swap: 0`) and launched all 7 cohorts simultaneously (`~720+` concurrent HTTP requests to one `Bun.serve` on `2vcpu-2gb`). `23:53:20Z` (`+6m00s`): ALL 7 cohorts failed with `ECONNRESET` (`1_fast_buyers` on `GET .../eligible-classes`) and `DOMException: TimeoutError` (cohorts 2–7). `23:53:20Z` → `00:02:55Z` (`+9m35s`): printed `Cohort failures:` then **hung in `finally`** until SSH cancel (missing `await sql.close()`). Likely orphaned schema in `festival_octv3_db`: `it_perf_burst_109c281fcaee`. Fixed with `COHORT_RAMP_MS=3000`, `AbortSignal.timeout(30_000)`, nested `try/catch` teardown + `sql.close({ timeout: 5 })`, `DB_POOL_MAX=40`, and `timeout -k 15 600`. |
| `51205286344` | `perf-prelaunch-burst.yml` | `de883427` | `scenario=realistic`, `COHORT_RAMP_MS=3000`, `poolMax=40` | **Partial pass; Cohort 6 timeout + Cohort 3 hung until `timeout` SIGTERM (`143`)**: `7_ensemble_contention` `32.9s`, `4_last_seat_contention` `32.9s`, `6_post_reg_withdrawals` rejected `42.1s` (`burst-cust-0532`, `checkoutStatus=0, TimeoutError`), `1_fast_buyers` `78.1s`, `5_waitlist_churn` `102.1s`, `2_double_click` `108.1s`, `3_abandon_resume_restart` hung until `timeout -k 15 600` sent SIGTERM at `600s`. Leaked schema: `it_perf_burst_3028f6824032`. Follow-up widens `COHORT_RAMP_MS` to `15000`, bounds `confirmPayment` to 30s, guards Cohort 3 & 6, and adds `cleanup_orphans`. |
| `51208325738` | `perf-prelaunch-burst.yml` | `256c2013` | `scenario=realistic`, `cleanup_orphans=true`, `poolMax=40`, `COHORT_RAMP_MS=15000`, `available=1139 MB` / `Swap: 0` | **All 7 cohorts finished (`44.7s`–`113.9s`), then hung post-aggregate (`~8m02s`) until `timeout` SIGTERM (`143`)**: orphan cleanup dropped `it_perf_burst_109c281fcaee` (`2 -> 1`, 1 non-matching `it_perf_burst_*` schema left untouched). Global (`1,740` req, `113.9s`, `15.3 req/s`, P50 `16014.1ms`, P95 `30004.2ms`, P99 `30008.8ms`): `200: 433 (24.9%)`, `400: 19 (1.1%)`, `409: 77 (4.4%)`, `500: 15 (0.9%, all in 2_double_click)`, `Network Error: 1196 (68.7%)`. Leaked schema: `it_perf_burst_714ce4155e06`. See Section 6 below. |
| `51212105453` | `perf-prelaunch-burst.yml` | `94b86db3` | `scenario=realistic`, single backend (live `backend` stopped + `trap` restart), `cleanup_orphans=true`, `poolMax=80`, `COHORT_RAMP_MS=15000`, `available=1139 MB` → `1253 MB`, `Swap: 0` | **All 7 cohorts finished (`44.2s`–`113.5s`), then all 7 invariant queries hung (`~8m03s`) until `timeout -k 15 600` exit `143`**: orphan cleanup dropped `it_perf_burst_3028f6824032`. Global (`1,731` req, `113.5s`, `15.3 req/s`, P50 `21545ms`, P95 `30005.1ms`, P99 `30008.1ms`): `200: 333 (19.2%)`, `400: 10 (0.6%)`, `409: 58 (3.4%)`, `500: 13 (0.8%, all in 2_double_click, body: {"error":"Internal server error."})`, `Network Error: 1317 (76.1%)`. Leaked schema: `it_perf_burst_dce859ed792f`. Live `backend` restarted and `/healthz` passed on attempt 1. See Section 7 below. |
| `51232437871` | `perf-prelaunch-burst.yml` | `dd1c2554` | `scenario=realistic`, PR `#617` single backend, `wave_size=100` (6×100), `pool_max=20`, `COHORT_RAMP_MS=3000`, `cleanup_orphans=true`, `available=1207 MB` → `1249 MB`, `Swap: 0` | **Completed in `39.97s` + all 7 DB invariants PASSED (`7–15ms` each), run schema dropped cleanly**: orphan cleanup dropped `it_perf_burst_714ce4155e06` (`2 -> 1`). Global (`1,798` req, `45.0 req/s`, P50 `206.9ms`, P90 `2086.6ms`, P95 `3307.2ms`, P99 `13239.3ms`, max `14325.9ms`): `200: 1426 (79.3%)`, `400: 54 (3.0%)`, `409: 311 (17.3%)`, `500: 6 (0.3%)`, `Network Error: 1 (0.1%)`. Exit `1` solely from `unexpectedErrors=27` (`20x 409 checkout_previous_operation_pending`, `6x HTTP 500` in Wave 6 of `2_double_click`, `1x ECONNRESET` in `3_abandon_resume_restart`). Live `backend` restarted and `/healthz` passed attempt 1. See Section 8 below. |

---

## 6. Run `51208325738` Detail (`main` @ `256c2013`, `scenario=realistic`)

- **Host & runtime**: `available=1139 MB`, `Swap: 0`, `poolMax=40`, `COHORT_RAMP_MS=15000`, `cleanup_orphans=true`.
- **Orphan cleanup**: dropped `it_perf_burst_109c281fcaee` (`2 -> 1`; 1 non-matching `it_perf_burst_*` schema left untouched).
- **Schema provisioned**: `it_perf_burst_714ce4155e06` (`600` users + `busiest-open` + `contended-last-seat` + `waitlist-full` + `ensemble-cap-6` seeded in `2218ms`).
- **All 7 cohorts finished** between `44.7s` and `113.9s`:
  - `4_last_seat_contention`: `44.7s` (`44721ms`)
  - `7_ensemble_contention`: `44.9s` (`44977ms`)
  - `6_post_reg_withdrawals`: `50.6s` (`50569ms`)
  - `3_abandon_resume_restart`: `79.8s` (`79825ms`, `90/90` users completed)
  - `1_fast_buyers`: `85.8s` (`85841ms`)
  - `2_double_click`: `107.8s` (`107838ms`)
  - `5_waitlist_churn`: `113.9s` (`113852ms`)

### Global Aggregate (`51208325738`)

- **Totals**: `1,740` req in `113.9s` (`113863ms`), `15.3 req/s`
- **Latency**: P50 `16014.1ms`, P95 `30004.2ms`, P99 `30008.8ms`, Max `30011.6ms`
- **Outcomes**: `successes: 433`, `expectedConflicts: 64`, `unexpectedErrors: 1243`
- **Status breakdown**:
  - `200`: `433` (`24.9%`)
  - `400`: `19` (`1.1%`)
  - `409`: `77` (`4.4%`)
  - `500`: `15` (`0.9%`, all in `2_double_click`)
  - `Network Error` (status `0` / 30s `AbortSignal` timeout / `ECONNRESET`): `1196` (`68.7%`)

### Per-Cohort Breakdown (`51208325738`)

| Cohort | Finish Time | Reqs | RPS | P50 (ms) | P95 (ms) | P99 (ms) | Status Breakdown | Expected / Unexpected |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`1_fast_buyers`** | `85.8s` | `540` | `4.7` | `14874.3` | `30003.2` | `30006.7` | `200: 176 (32.6%)`, `NetErr: 364 (67.4%)` | `0` / `364` |
| **`2_double_click`** | `107.8s` | `600` | `5.3` | `19997.5` | `30006.2` | `30009.1` | `200: 76 (12.7%)`, `409: 49 (8.2%)`, `500: 15 (2.5%)`, `NetErr: 460 (76.7%)` | `17` / `507` |
| **`3_abandon_resume_restart`** | `79.8s` (`90/90`) | `241` | `2.1` | `16005.9` | `30001.9` | `30004.1` | `200: 52 (21.6%)`, `409: 8 (3.3%)`, `NetErr: 181 (75.1%)` | `8` / `181` |
| **`4_last_seat_contention`** | `44.7s` | `60` | `0.5` | `30000.5` | `30003.6` | `30011.1` | `200: 8 (13.3%)`, `400: 19 (31.7%)`, `409: 2 (3.3%)`, `NetErr: 31 (51.7%)` | `21` / `31` |
| **`5_waitlist_churn`** | `113.9s` | `205` | `1.8` | `13161.8` | `30001.9` | `30004.4` | `200: 87 (42.4%)`, `NetErr: 118 (57.6%)` | `0` / `118` |
| **`6_post_reg_withdrawals`** | `50.6s` | `54` | `0.5` | `14819.2` | `30001.4` | `30002.5` | `200: 29 (53.7%)`, `NetErr: 25 (46.3%)` | `0` / `25` |
| **`7_ensemble_contention`** | `44.9s` | `40` | `0.4` | `12593.2` | `30002.0` | `30002.2` | `200: 5 (12.5%)`, `409: 18 (45.0%)`, `NetErr: 17 (42.5%)` | `18` / `17` |

### Post-Aggregate Hang

After logging `=== Global Aggregate (All 7 Cohorts / 600 Users) ===` at `00:30:29Z`, the process hung in the post-scenario DB invariant query for `~8m02s` until `timeout -k 15 600` terminated it at `00:38:31Z` (exit `143`). Because the script was killed before `finally`, schema `it_perf_burst_714ce4155e06` leaked (`before=1, after=2`).

### Engineering Takeaway

- Running a second full Bun server with `poolMax=40` alongside the live backend on a `2vcpu-2gb` (`Swap: 0`) droplet saturated CPU and the connection pool under 600 simultaneous mixed checkout, waitlist, withdrawal, and ensemble families.
- Contrast with `51163559209` (`perf-test.yml` 1,000 peak: `25,000/25,000` HTTP `200/201`, `0` errors) and `51197145221` (`perf-prelaunch-burst.yml` `scenario=burst`: `0` unexpected errors, exact caps).
- **Recommendations**: right-size the Jan 12 production droplet (e.g., `4vcpu-8gb` with swap enabled, or a dedicated PostgreSQL host) and log HTTP `500` response bodies in `2_double_click` to diagnose the `15` idempotent double-click server errors.

---

## 7. Run `51212105453` Detail (`main` @ `94b86db3`, Single Backend, `scenario=realistic`)

- **Host & runtime**: single backend (live `backend` stopped + `trap` restart confirmed healthy on attempt 1), `poolMax=80`, `COHORT_RAMP_MS=15000`, `cleanup_orphans=true`, `available=1139 MB` before stop → `1253 MB` after stop, `Swap: 0`.
- **Orphan cleanup**: dropped `it_perf_burst_3028f6824032`.
- **All 7 cohorts finished** between `44.2s` and `113.5s`:
  - `7_ensemble_contention`: `44.2s`
  - `4_last_seat_contention`: `44.9s`
  - `6_post_reg_withdrawals`: `48.9s`
  - `3_abandon_resume_restart`: `79.2s` (`90/90`)
  - `1_fast_buyers`: `85.5s`
  - `2_double_click`: `107.5s`
  - `5_waitlist_churn`: `113.5s`

### Global Aggregate (`51212105453`)

- **Totals**: `1,731` req in `113.5s`, `15.3 req/s`
- **Latency**: P50 `21545ms`, P95 `30005.1ms`, P99 `30008.1ms`
- **Status breakdown**:
  - `200`: `333` (`19.2%`)
  - `400`: `10` (`0.6%`)
  - `409`: `58` (`3.4%`)
  - `500`: `13` (`0.8%`, all in `2_double_click`, body: `{"error":"Internal server error."}`)
  - `Network Error`: `1317` (`76.1%`)

### Post-Aggregate Hang & Recovery

- All 7 invariant queries started at `00:52:33.610Z` and hung `~8m03s` until `timeout -k 15 600` exit `143` (leaked `it_perf_burst_dce859ed792f`).
- Live `backend` restarted via `trap` and `/healthz` passed on attempt 1.

### Engineering Takeaway

- Even in single-backend mode (`poolMax=80`, `available=1253 MB` after stop, `Swap: 0`), `2vcpu-2gb` + in-process `oven/bun` loadgen/server saturates under 600 simultaneous mixed checkout, waitlist, withdraw, and ensemble families.

---

## 8. Run `51232437871` Detail (`main` @ `dd1c2554`, PR `#617`, Single Backend, 6×100 Wave Mode, `scenario=realistic`)

- **Host & runtime**: `PR #617` merge `dd1c2554`, single backend (live `backend` stopped + `trap` restart confirmed healthy on attempt 1), `wave_size=100`, `pool_max=20`, `COHORT_RAMP_MS=3000`, `cleanup_orphans=true`, `available=1207 MB` → `1249 MB`, `Swap: 0`.
- **Orphan cleanup**: dropped `it_perf_burst_714ce4155e06` (`2 -> 1`; 1 non-matching `it_perf_burst_*` schema left untouched).
- **Teardown**: run schema `it_perf_burst_b012a2ecad43` dropped cleanly (`Remaining it_perf_burst_* schemas after run: 1`). Live `backend` restarted and `/healthz` passed on attempt 1.

### Wave Progression (6×100 Users)

- **Wave 1/6** (`99` users): `6866ms` (`ok=245, conflict=37, unexpected=16, http500=0`)
- **Wave 2/6** (`100` users): `4020ms` (`ok=235, conflict=63, unexpected=1, http500=0`)
- **Wave 3/6** (`101` users): `4274ms` (`ok=238, conflict=63, unexpected=1, http500=0`)
- **Wave 4/6** (`99` users): `3572ms` (`ok=235, conflict=63, unexpected=0, http500=0`)
- **Wave 5/6** (`100` users): `4262ms` (`ok=235, conflict=63, unexpected=1, http500=0`)
- **Wave 6/6** (`101` users): `16977ms` (`ok=238, conflict=56, unexpected=8, http500=6`)

### Global Aggregate (`51232437871`)

- **Totals**: `1,798` req in `39.97s` (`39972.7ms`), `45.0 req/s`
- **Latency**: `p50=206.9ms`, `p90=2086.6ms`, `p95=3307.2ms`, `p99=13239.3ms`, `max=14325.9ms`
- **Outcomes**: `successes: 1426`, `expectedConflicts: 345`, `unexpectedErrors: 27`
- **Status breakdown**:
  - `200`: `1426` (`79.3%`)
  - `400`: `54` (`3.0%`)
  - `409`: `311` (`17.3%`)
  - `500`: `6` (`0.3%`)
  - `Network Error`: `1` (`0.1%`)

### Per-Cohort Breakdown (`51232437871`)

| Cohort | Reqs | RPS | P50 (ms) | P90 (ms) | P95 (ms) | P99 (ms) | Max (ms) | Status Breakdown | Expected / Unexpected |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`1_fast_buyers`** | `540` | `13.5` | `180.5` | `2003.1` | `2561.1` | `12332.6` | `13658.9` | `200: 540 (100.0%)` | `0` / `0` |
| **`2_double_click`** | `600` | `15.0` | `207.1` | `2298.4` | `3541.9` | `13268.9` | `14091.7` | `200: 360 (60.0%)`, `409: 234 (39.0%)`, `500: 6 (1.0%)` | `214` / `26` |
| **`3_abandon_resume_restart`** | `270` | `6.8` | `208.1` | `2065.2` | `3361.5` | `13485.9` | `13835.6` | `200: 228 (84.4%)`, `409: 41 (15.2%)`, `Network Error: 1 (0.4%)` | `41` / `1` |
| **`4_last_seat_contention`** | `60` | `1.5` | `204.1` | `2600.3` | `2796.0` | `12162.4` | `12162.4` | `200: 5 (8.3%)`, `400: 54 (90.0%)`, `409: 1 (1.7%)` | `55` / `0` |
| **`5_waitlist_churn`** | `198` | `5.0` | `207.9` | `1585.3` | `2563.1` | `11124.9` | `11836.2` | `200: 198 (100.0%)` | `0` / `0` |
| **`6_post_reg_withdrawals`** | `90` | `2.3` | `260.2` | `1979.4` | `3332.6` | `14325.9` | `14325.9` | `200: 90 (100.0%)` | `0` / `0` |
| **`7_ensemble_contention`** | `40` | `1.0` | `204.1` | `2199.3` | `2514.5` | `2782.9` | `2782.9` | `200: 5 (12.5%)`, `409: 35 (87.5%)` | `35` / `0` |

### Post-Scenario DB Invariant Checks (`51232437871`)

All 7 invariant queries completed in `7ms`–`15ms` (`18ms` total wall time, `[+42266ms]` to `[+42284ms]`):

```json
{
  "duplicateActiveRegistrations": 0,
  "strandedCreatingIntents": 0,
  "contendedRegisteredCount": 5,
  "waitlistFullRegisteredCount": 1,
  "ensembleActiveMembers": 6,
  "duplicateDoubleClickIntents": 0,
  "withdrawnRegistrations": 56
}
```

### `unexpectedErrors: 27` Breakdown

- **`20x 409 checkout_previous_operation_pending`** in `2_double_click` — valid recovery conflict response not yet included in the script's expected-conflict regex.
- **`6x HTTP 500 {"error":"Internal server error."}`** in Wave 6 of `2_double_click` — follow-up worth investigating; coincided with the Wave 6 spike to `16.9s` (`16977ms`) and `warn: Bun.serve() timed out a request after 10 seconds. Pass idleTimeout to configure.`.
- **`1x ECONNRESET`** in `3_abandon_resume_restart` (`TypeError: The socket connection was closed unexpectedly`) — caused by Bun's 10s default `idleTimeout`.
