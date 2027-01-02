# Phase 5 Performance and defense in depth

> **Status:** Pre-launch concurrency and 500-user burst gate completed (`#496` closed via PR `#569`: Burst 1 `busiest-open` 500 concurrent P95 `1635.6ms`, Burst 2 `contended-last-seat` P95 `784.1ms`, Burst 3 `ensemble-cap-6` P95 `196.6ms`, 0 unexpected failures, 0 stranded/duplicate checkouts), and `v1.1.0` live Integration rebaseline completed with **0 errors** across all 500-user and 1,000-request mixed suites (`48726452089` initial `v1.1.0`, `48822915897` warm PR `#576`; post-`v1.1.0` waitlist lock scoping tracked in `#575`). `#247` remains deferred and post-launch sustained measurements remain documented in this spec. Prerequisite Phases 1–3 and Phase 4a are merged on `main` (PRs `#514`, `#517`, `#525`, `#528`).

Before registration opens on January 12, run small concurrency tests for lifecycle correctness and one 500-user burst on the busiest class path. After launch, run the complete registration journey at 500 concurrent users and a separate 1,000-request mixed burst.

## What already works on main

Baseline reviewed at main commit eb64003. The integration workflow already runs waitlist contention, queue churn, mixed traffic, and the registration journey. It reports latency and fails on scenario errors. Configurable P95 checks remain open.

The historical v0.4.2 run recorded zero errors at the 500-user baseline and in the 1,000-request mixed burst. The mixed burst reached 1.62 seconds at P95. Single-class waitlist tests reached roughly 3.0–3.1 seconds at P95. These results establish the baseline before the new registration lifecycle is introduced.

The `v1.1.0` live Integration rebaseline on `https://int.artsfestival.online` recorded **0 errors** across all 500-user and 1,000-request mixed suites in both the initial `v1.1.0` run (`48726452089`) and the warm optimized PR `#576` run (`48822915897`). In the warm PR `#576` run (`48822915897`), S2 (4-step funnel) recorded P95 `3.34s` (`-16.0%` vs initial `v1.1.0`, per-step P95 `0.65s–1.18s`); S3 (1,000-request mixed burst) reached `655.9 req/s` with overall P95 `1.24s` and waitlist P95 `1.52s`; S4 (Phase 2 churn) recorded P95 `3.01s`; S5 (15-step Venue E2E) completed in `14.89s` cumulative (`-8.4%`, per-step P95 `0.45s–1.73s`); and `perf:children` recorded P95 `1.63s`. The single-class 500-way waitlist race (`3.95s` P95 in S1 Step 2) remains serialized by the schema-global `class-capacity-cutoff` lock and is tracked for post-`v1.1.0` scoping in `#575`.

Festival already validates eligibility and prerequisites on the server, verifies Shopify payment and order evidence, and prevents duplicate confirmation. The repository contains no independent Shopify checkout rules layer for Festival registration policies.

## What changes before January 12

**Lifecycle correctness.** Use small concurrent test cases for simultaneous waitlist joins, the last ordinary seat, and Draft actions (class correction, waitlist submission, and discard), promotion, offer reversal, and withdrawal racing checkout creation or payment confirmation. Replay verified payment and check that the registration and capacity update happen once. Compare final state counts and cached availability with authoritative records after paid withdrawal.

**One 500-user burst.** Run one focused burst against the busiest class path in the integration environment. Record P95, throughput, timeouts, and unexpected failures. Check final registrations, checkout outcomes, and counts as well as API responses so expected conflicts are distinguishable from lost updates or stranded checkouts.

**Launch decisions.** Investigate when P95 exceeds 2.5 seconds. Use the investigation findings to decide whether the measured slowdown blocks launch. Fix demonstrated correctness failures, paths that strand families or allow duplicate checkout, and material user-facing latency or timeout blockers before opening. Record the outcome of the investigation with the test results.

## What changes after launch

**Performance coverage.** Reuse the integration workflow for the full 500-user registration journey and a separate 1,000-request mixed burst. Extend coverage for promoted and ordinary checkout, concurrent changes on busy classes, and payment processing under sustained load. Measure sustained authentication, registration admission and webhook ingestion throughput separately from concurrent-user tests. Record payment-event backlog, time to confirmation, and time to clear the backlog after the burst.

**Measured tuning.** Profile teacher, accompanist, and concerto catalog lookups before adding targeted caching. Verify that relevant writes invalidate cached results. Shorten measured waitlist transaction bottlenecks while preserving original queue order, transition audit, and atomic capacity counts. Use results to guide any index, connection, or backpressure changes.

**Latency checks.** Rebaseline the new lifecycle. Add configurable P95 checks per measured operation or scenario in the existing performance workflow alongside request-error reporting. Track the full journey’s elapsed time separately from individual operation latency.

## Shopify defense in depth

The independent Shopify rules layer in #247 is deferred for 2027. A later design needs trusted evidence for prerequisites already satisfied in Festival and qualifying prerequisites in the current cart. It must account for withdrawn registrations and revoked purchase offers. Festival’s server validation, payment verification, and lifecycle safeguards remain launch requirements.

## Evidence to retain

Record the tested build, integration environment, scenario and fixture, concurrency, latency and error results, and the final-state checks. Link fixes to the scenarios that reproduced the issue and rerun those scenarios after changes. Use the historical #30 and #451 results for comparison when rebaselining.

## Related work

- [#496 Performance and defense in depth](https://github.com/pafenorthwest/Festival/issues/496)
- [#247 Deferred Shopify validation](https://github.com/pafenorthwest/Festival/issues/247)
- [#575 Deferred waitlist class-capacity-cutoff lock scoping](https://github.com/pafenorthwest/Festival/issues/575)
- [PR #576 Low-risk waitlist & festival read-cache optimizations](https://github.com/pafenorthwest/Festival/pull/576)
- [Release Benchmarks Report](../../docs/performance/release-benchmarks.md)
