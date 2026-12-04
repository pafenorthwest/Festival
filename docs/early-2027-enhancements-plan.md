# Early 2027 Enhancements Plan

This document is the umbrella delivery plan and triage ledger for all **16 currently open issues** (`5` in `Jan 12 Registration Launch`, `1` in `Registration Reports & Schedule`, `10` in `Post-Launch / Backlog`) and **4 open PRs** ([PR #486](https://github.com/pafenorthwest/Festival/pull/486) by `ericpassmore`, *Mockup of Admin Screen for schedule mockup*, [PR #522](https://github.com/pafenorthwest/Festival/pull/522) by `pangwangshu`, *feat(scheduling): add daily room and adjudicator assignments*, [PR #531](https://github.com/pafenorthwest/Festival/pull/531), *Part 2 Solo/Concerto scheduling handoff* (`Refs #495`), and [PR #532](https://github.com/pafenorthwest/Festival/pull/532), *`post_quantum_cryptography_spike`*) in `pafenorthwest/Festival` as of `2026-12-04` (`b98080a` on `origin/main`). It supersedes the prior Dec 3 snapshot following the Dec 2–4 merges ([PR #516](https://github.com/pafenorthwest/Festival/pull/516), [PR #517](https://github.com/pafenorthwest/Festival/pull/517), [PR #518](https://github.com/pafenorthwest/Festival/pull/518), [PR #520](https://github.com/pafenorthwest/Festival/pull/520), [PR #521](https://github.com/pafenorthwest/Festival/pull/521), [PR #523](https://github.com/pafenorthwest/Festival/pull/523), [PR #524](https://github.com/pafenorthwest/Festival/pull/524), [PR #525](https://github.com/pafenorthwest/Festival/pull/525), [PR #526](https://github.com/pafenorthwest/Festival/pull/526), [PR #528](https://github.com/pafenorthwest/Festival/pull/528), [PR #529](https://github.com/pafenorthwest/Festival/pull/529), and [PR #530](https://github.com/pafenorthwest/Festival/pull/530)) that closed `#333`, `#491`, `#357`, and `#492`, merged `#495` Part 1 (Phase 4a Registration Reports & CSV) in [PR #528](https://github.com/pafenorthwest/Festival/pull/528), and left `#495` Part 2 (Solo/Concerto scheduling handoff) open in [PR #531](https://github.com/pafenorthwest/Festival/pull/531) alongside `#95` and `#410` in `In review`.

## Overview and Relationship to Merged Specs and Open Work

The Early 2027 roadmap is anchored by merged specifications alongside this umbrella ledger and the [Festival Board (Jan 12 Registration Launch)](https://github.com/orgs/pafenorthwest/projects/1/views/2?sliceBy%5Bvalue%5D=Jan+12+Registration+Launch):

- **Class registration lifecycle specification (merged [PR #482](https://github.com/pafenorthwest/Festival/pull/482), `specs/class-registration-lifecycle.md` + `specs/class-registration/phase-1..5-*.md`)**: Defines the registration contract: four ordinary states (`Waitlist`, `Available for registration`, `Registered`, `Withdrawn`) plus `Draft` and terminal `Discarded` for Collaborative subclasses. Includes the state diagram, withdrawal rules, and the five-phase implementation sequence tracked in `#490` (completed in [PR #514](https://github.com/pafenorthwest/Festival/pull/514)), `#491` (completed in [PR #517](https://github.com/pafenorthwest/Festival/pull/517)), `#492` (completed in [PR #525](https://github.com/pafenorthwest/Festival/pull/525)), `#495` (Part 1 Registration Reports & CSV merged in [PR #528](https://github.com/pafenorthwest/Festival/pull/528); Part 2 Solo/Concerto scheduling handoff open in [PR #531](https://github.com/pafenorthwest/Festival/pull/531)), and `#496` (with narrow Phase 2 follow-ups `#357` completed in [PR #523](https://github.com/pafenorthwest/Festival/pull/523) and `#410` automated unit + Postgres integration + blocker hardening merged in [PR #524](https://github.com/pafenorthwest/Festival/pull/524), pending live Shopify dev-store 5-step verification; `#458` completed in [PR #508](https://github.com/pafenorthwest/Festival/pull/508)).
- **Ensemble registration specification (merged [PR #497](https://github.com/pafenorthwest/Festival/pull/497) at `4ea139e`, aligned in [PR #518](https://github.com/pafenorthwest/Festival/pull/518), `specs/ensemble-registration.md`)**: Extracts multi-performer ensembles into a dedicated Jan 12 specification (single owning parent and single payment, immediately usable six-digit join code, oldest-performer Jan 1 age-bracket recalculation, provisional class correction before checkout, and Collaborative Draft / Ensemble scheduling alignment per [PR #518](https://github.com/pafenorthwest/Festival/pull/518)), tracked in `#494` and `#493` (open with `ericpassmore`, superseding `#483`).
- **Abandoned class cart recovery & checkout hardening (merged [PR #503](https://github.com/pafenorthwest/Festival/pull/503), [PR #523](https://github.com/pafenorthwest/Festival/pull/523), and [PR #524](https://github.com/pafenorthwest/Festival/pull/524))**: [PR #503](https://github.com/pafenorthwest/Festival/pull/503) added audited admin clearing of abandoned class checkout carts, [PR #523](https://github.com/pafenorthwest/Festival/pull/523) closed `#357` (stranded carts and duplicate checkout), and [PR #524](https://github.com/pafenorthwest/Festival/pull/524) (`Refs #410`) merged automated unit + Postgres integration tests and expired-cart blocker hardening while keeping `#410` open pending live Shopify dev-store 5-step verification.
- **Open feature PRs ([PR #486](https://github.com/pafenorthwest/Festival/pull/486) by `ericpassmore`, [PR #522](https://github.com/pafenorthwest/Festival/pull/522) by `pangwangshu`, [PR #531](https://github.com/pafenorthwest/Festival/pull/531), and [PR #532](https://github.com/pafenorthwest/Festival/pull/532))**: *Mockup of Admin Screen for schedule mockup* (`PR #486`), *feat(scheduling): add daily room and adjudicator assignments* (`PR #522`), *Part 2 Solo/Concerto scheduling handoff* (`PR #531`, `Refs #495`), and *`post_quantum_cryptography_spike`* (`PR #532`) — the four open PRs as of `2026-12-04`.
- **Umbrella Early 2027 delivery and triage ledger (this document)**: Maps all **16 open issues** across the three milestones—`Jan 12 Registration Launch` (`5`), `Registration Reports & Schedule` (`1`), and `Post-Launch / Backlog` (`10`)—and records the Dec 1 and Dec 2–4 completed work (`#453`, `#458`, `#505`, `#459`, `#506`, `#490`, `#333`, `#491`, `#357`, `#492`), merged spec/security/ops/reporting PRs (`#482`, `#497`, `#503`, `#518`, `#520`, `#521`, `#524`, `#526`, `#528`, `#529`, `#530`), plus the deferral of `#454` (referencing closed [PR #512](https://github.com/pafenorthwest/Festival/pull/512)).

### Completed Since 2026-11-30

| Item | Resolution | Scope / Reference |
| :--- | :--- | :--- |
| [#453](https://github.com/pafenorthwest/Festival/issues/453) | Closed via [PR #510](https://github.com/pafenorthwest/Festival/pull/510) | Membership cart shop switch recovery |
| [#458](https://github.com/pafenorthwest/Festival/issues/458) | Closed via [PR #508](https://github.com/pafenorthwest/Festival/pull/508) | Pacific registration window timezone hydration and `timestamptz` mapping |
| [#505](https://github.com/pafenorthwest/Festival/issues/505) | Closed via [PR #509](https://github.com/pafenorthwest/Festival/pull/509) | Preserve unsaved class registration fields before payment |
| [#459](https://github.com/pafenorthwest/Festival/issues/459) | Closed via [PR #511](https://github.com/pafenorthwest/Festival/pull/511) | Isolated `/opt/monitoring` Grafana Alloy + Postgres 17 telemetry stack |
| [#506](https://github.com/pafenorthwest/Festival/issues/506) | Closed via [PR #513](https://github.com/pafenorthwest/Festival/pull/513) | Shopify checkout contact info projection |
| [#490](https://github.com/pafenorthwest/Festival/issues/490) | Closed via [PR #514](https://github.com/pafenorthwest/Festival/pull/514) | Class registration phase 1: schema & data foundation |
| [PR #482](https://github.com/pafenorthwest/Festival/pull/482), [PR #497](https://github.com/pafenorthwest/Festival/pull/497), [PR #503](https://github.com/pafenorthwest/Festival/pull/503) | Merged (`4ea139e` for `#497`) | Class registration lifecycle & 5-phase specs, `specs/ensemble-registration.md`, and abandoned cart clearing |
| [#333](https://github.com/pafenorthwest/Festival/issues/333) | Closed via [PR #516](https://github.com/pafenorthwest/Festival/pull/516) | Fix overlapping festival dates and controls in organization admin |
| [PR #518](https://github.com/pafenorthwest/Festival/pull/518) | Merged (`31d63df`) | Collaborative Drafts (`draft` / `discarded`) and Ensemble scheduling spec alignment |
| [#491](https://github.com/pafenorthwest/Festival/issues/491) | Closed via [PR #517](https://github.com/pafenorthwest/Festival/pull/517) | Class registration phase 2: checkout and payment integration |
| [PR #520](https://github.com/pafenorthwest/Festival/pull/520) | Merged (`44354b9`) | Structural no-upload HTTP hardening (`apiRequestSecurity()`) |
| [PR #521](https://github.com/pafenorthwest/Festival/pull/521) | Merged (`d461a29`, `Refs #95`) | Production edge, network, alerting, and operator hardening code/CI (`#95` remains open pending live host operator verification) |
| [PR #524](https://github.com/pafenorthwest/Festival/pull/524) | Merged (`00059b6`, `Refs #410`) | Phase 2 same-cart recovery automated unit + Postgres integration tests and expired-cart blocker hardening (`#410` remains open pending live Shopify dev-store 5-step verification) |
| [PR #526](https://github.com/pafenorthwest/Festival/pull/526) | Merged (`c71fcde`) | Importable `Festival Production Overview` Grafana dashboard JSON |
| [#357](https://github.com/pafenorthwest/Festival/issues/357) | Closed via [PR #523](https://github.com/pafenorthwest/Festival/pull/523) | Prevent stranded class checkout carts and duplicate checkout |
| [#492](https://github.com/pafenorthwest/Festival/issues/492) | Closed via [PR #525](https://github.com/pafenorthwest/Festival/pull/525) | Class registration phase 3: parent, administrator, and registrar experiences |
| [PR #528](https://github.com/pafenorthwest/Festival/pull/528) | Merged (`b98080a`, `Refs #495`) | Class registration phase 4a: Registration reports and CSV export (`#495` remains open for Part 2 Solo/Concerto scheduling handoff in [PR #531](https://github.com/pafenorthwest/Festival/pull/531)) |
| [PR #529](https://github.com/pafenorthwest/Festival/pull/529) | Merged (`74b6c39`) | Monitoring alert triage runbooks |
| [PR #530](https://github.com/pafenorthwest/Festival/pull/530) | Merged (`e1719da`) | Grafana dashboard Nginx row reorder |

### Key Calendar Checkpoints

| Checkpoint | Target Date | Scope Summary |
| :--- | :--- | :--- |
| **Track 0 & Membership Launch** | Dec 1, 2026 – Early Jan 2027 | Remaining admin/ops readiness (`#341` open with `ericpassmore`; `#95` code/CI hardening merged in PR `#521`, pending live host operator verification); `#476` (PR `#499`), `#453` (PR `#510`), `#458` (PR `#508`), `#459` (PR `#511`), `#333` (PR `#516`), PR `#520` (no-upload HTTP hardening), PR `#526` (Grafana dashboard), PR `#529` (monitoring alert triage runbooks), and PR `#530` (Grafana dashboard Nginx row reorder) completed; exploratory PQC spike open in [PR #532](https://github.com/pafenorthwest/Festival/pull/532) (`post_quantum_cryptography_spike`); `#454` deferred to `Post-Launch / Backlog` |
| **Checkpoint 1: Jan 12 Class Registration Opening** | Jan 12, 2027 (12:00 PM PT) | Phase 1–3 registration lifecycle completed (`#490` DONE in PR `#514`, `#491` DONE in PR `#517`, `#492` DONE in PR `#525`), checkout fixes (`#357` DONE in PR `#523`, PR `#503` merged, `#505` DONE in PR `#509`, `#506` DONE in PR `#513`; `#410` unit + Postgres integration + blocker hardening merged in PR `#524`, pending live Shopify dev-store 5-step verification), Ensemble track (`#494`, `#493` open with `ericpassmore`; aligned in PR `#518`), and focused Phase 5 concurrency tests + one 500-user burst (`#496`) |
| **Checkpoint 2: Registration Reports** | Mid Jan – Feb 2027 | Refactored `My Registrations` parent, teacher, and accompanist tables with CSV export (`#495` Phase 4a — Part 1 merged in [PR #528](https://github.com/pafenorthwest/Festival/pull/528) at `b98080a`, ships before schedule publication) |
| **Checkpoint 3: 2027 Schedule Publication** | Late Feb – Mar 2027 *(post-Feb 16 close)* | One-off eligible roster CSV export and dry-run/idempotent schedule import populating time and room fields in participant tables (`#495` Part 2 Solo/Concerto scheduling handoff open in [PR #531](https://github.com/pafenorthwest/Festival/pull/531), with Ensemble as an in-scope fast follow; exploratory scheduling UI/assignments in open [PR #486](https://github.com/pafenorthwest/Festival/pull/486) and [PR #522](https://github.com/pafenorthwest/Festival/pull/522)) |
| **Post-Launch Hardening & Deferred Backlog** | Spring 2027+ | Full 500-user journey, 1,000-request mixed burst, measured tuning (`#496`), standalone reaper packaging (`#498`), deferred Storefront recovery guard (`#454`, PR `#512` ref), Shopify defense-in-depth (`#247`), replacement-cart recovery (`#260`), full schedule portal (`#38`), and deferred membership/maintainability items (`#216`, `#172`, `#133`, `#98`) |

## Release Checkpoints and Dependency Flow

```mermaid
flowchart TD
    T0["Track 0: Remaining Admin & Ops Readiness<br/>#341, #95 (#333/#476/#458/#453/#459 DONE; #95 code/CI PR #521; PR #520/#526/#529/#530 merged; #454 deferred)"]
    LP1["Checkpoint 1 / Lifecycle Phase 1: Data Foundation<br/>#490 DONE in PR #514"]
    ENS1["Checkpoint 1 / Ensemble Phase 1: Schema & Data<br/>#494 (PR #497 & PR #518 merged)"]
    LP2["Checkpoint 1 / Lifecycle Phase 2: Checkout & Payment<br/>#410 (PR #524 unit+PG+blockers; #491/#357/#505/#506 DONE; PR #503 merged)"]
    LP3["Checkpoint 1 / Lifecycle Phase 3: Parent, Admin & Registrar UX<br/>#492 DONE in PR #525"]
    ENS2["Checkpoint 1 / Ensemble Phase 2: Backend API & UX<br/>#493 (PR #497 & PR #518 merged)"]
    SMOKE["Pre-Jan 12 Gate: Focused #496 Lifecycle Tests + One 500-User Burst"]
    CP2["Checkpoint 2 & 3: Reports & 2027 Schedule Publication (Phase 4)<br/>#495 (Phase 4a reports/CSV DONE in PR #528 -> Phase 4b Solo/Concerto scheduling open in PR #531)"]
    POST["Post-Launch Hardening & Deferred Backlog<br/>#496 (full tuning), #498, #454, #260, #247, #216, #172, #133, #98, #38"]

    T0 --> LP2
    T0 --> LP3
    LP1 --> LP2 --> LP3 --> SMOKE
    LP1 --> ENS1 --> ENS2 --> SMOKE
    LP2 --> ENS2
    SMOKE --> CP2 --> POST
```

## Track 0: Immediate Admin, Membership, and Ops Readiness

These **2 remaining open issues** in Milestone #1 (`Jan 12 Registration Launch`) are independent of the new class registration lifecycle and should finish ahead of January 12. Since `2026-11-30`, `#458` ([PR #508](https://github.com/pafenorthwest/Festival/pull/508)), `#453` ([PR #510](https://github.com/pafenorthwest/Festival/pull/510)), `#459` ([PR #511](https://github.com/pafenorthwest/Festival/pull/511)), and `#333` ([PR #516](https://github.com/pafenorthwest/Festival/pull/516)) shipped alongside earlier `#476` ([PR #499](https://github.com/pafenorthwest/Festival/pull/499)), while structural no-upload HTTP hardening ([PR #520](https://github.com/pafenorthwest/Festival/pull/520)), the Grafana dashboard JSON ([PR #526](https://github.com/pafenorthwest/Festival/pull/526)), monitoring alert triage runbooks ([PR #529](https://github.com/pafenorthwest/Festival/pull/529)), Grafana dashboard Nginx row reorder ([PR #530](https://github.com/pafenorthwest/Festival/pull/530)), and `#95` code/CI hardening ([PR #521](https://github.com/pafenorthwest/Festival/pull/521), `Refs #95`) merged. Exploratory post-quantum cryptography research is also tracked in open [PR #532](https://github.com/pafenorthwest/Festival/pull/532) (`post_quantum_cryptography_spike`), and `#454` was deferred to `Post-Launch / Backlog` (with closed [PR #512](https://github.com/pafenorthwest/Festival/pull/512) retained as reference). See [Production Hardening](../cloud-setup/hardening/README.md), [Monitoring Stack](../cloud-setup/monitoring/README.md), and [Alerts and Synthetics](../cloud-setup/monitoring/alerts-and-synthetics.md) for the live operator runbooks supporting `#95` and `#459`.

| Order | Issue | Title & Focus | Labels | Milestone | Board / Assignee | Dependencies / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | [#341](https://github.com/pafenorthwest/Festival/issues/341) | Front End / Back End: Warn admins when a class has no matching prerequisite class | `target: jan-12-launch`, `enhancement`, `backend`, `frontend`, `registration` | `Jan 12 Registration Launch` | `Backlog` / `ericpassmore` | Pre-opening catalog check is recommended before Jan 12 catalog setup; any broader deferred admin warning UI stays separate per PR #482 |
| 2 | [#95](https://github.com/pafenorthwest/Festival/issues/95) | Back End: Security - Production edge, network, and operator hardening | `target: jan-12-launch`, `Security`, `backend` | `Jan 12 Registration Launch` | `In review` / `gttps` | Code/CI hardening merged in [PR #521](https://github.com/pafenorthwest/Festival/pull/521) (`Refs #95`); issue remains open pending live host operator verification alongside completed `#459` telemetry stack, [PR #526](https://github.com/pafenorthwest/Festival/pull/526), [PR #529](https://github.com/pafenorthwest/Festival/pull/529), and [PR #530](https://github.com/pafenorthwest/Festival/pull/530) (see [hardening runbook](../cloud-setup/hardening/README.md), [monitoring guide](../cloud-setup/monitoring/README.md), and [alerts & synthetics](../cloud-setup/monitoring/alerts-and-synthetics.md)) |

## Checkpoint 1: Jan 12 Class Registration Opening

Checkpoint 1 delivers the remaining **3 open issues** in Milestone #1 (`Jan 12 Registration Launch`, `5` open total including Track 0): live Shopify dev-store verification for `#410` (automated unit + Postgres integration + blocker hardening merged in [PR #524](https://github.com/pafenorthwest/Festival/pull/524), `Refs #410`) and cross-household Ensemble registration (`#494`, `#493` open with `ericpassmore`) before class registration opens on **January 12, 2027 at noon PT**. Core lifecycle Phase 1–3 (`#490` via [PR #514](https://github.com/pafenorthwest/Festival/pull/514), `#491` via [PR #517](https://github.com/pafenorthwest/Festival/pull/517), `#492` via [PR #525](https://github.com/pafenorthwest/Festival/pull/525)), `#357` ([PR #523](https://github.com/pafenorthwest/Festival/pull/523)), and launch bugs `#505` ([PR #509](https://github.com/pafenorthwest/Festival/pull/509)) and `#506` ([PR #513](https://github.com/pafenorthwest/Festival/pull/513)) are now closed.

### Class Registration Lifecycle (PR #482 Phases 1–3 Complete; `#410` Live Verification Remaining)

| Order | Issue | Scope | Labels | Milestone | Board / Assignee | Dependencies / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 3 | [#410](https://github.com/pafenorthwest/Festival/issues/410) | Class registration phase 2: Verify existing same-cart checkout recovery | `target: jan-12-launch`, `bug`, `backend`, `frontend`, `shopify` | `Jan 12 Registration Launch` | `In review` / `gttps` | Core restoration landed in PR `#413` and automated unit + Postgres integration + expired-cart blocker hardening merged in [PR #524](https://github.com/pafenorthwest/Festival/pull/524) (`Refs #410`); issue remains open pending live Shopify dev-store 5-step verification |

### Ensemble Registration Track (Merged PR #497 & PR #518)

| Order | Issue | Scope | Labels | Milestone | Board / Assignee | Dependencies / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 4 | [#494](https://github.com/pafenorthwest/Festival/issues/494) | Ensemble phase 1: Schema and data representation | `target: jan-12-launch`, `backend`, `registration` | `Jan 12 Registration Launch` | `Backlog` / `ericpassmore` | Governed by `specs/ensemble-registration.md` (aligned in [PR #518](https://github.com/pafenorthwest/Festival/pull/518), supersedes `#483`); builds on `#490` registration data contracts (merged in PR `#514`) |
| 5 | [#493](https://github.com/pafenorthwest/Festival/issues/493) | Ensemble phase 2: Backend API, frontend and user experience | `target: jan-12-launch`, `backend`, `frontend`, `registration` | `Jan 12 Registration Launch` | `Backlog` / `ericpassmore` | Builds on `#494` and shared PR `#482` / `#491` / `#492` payment and lifecycle contracts (single owning parent, 6-digit join code, oldest-performer Jan 1 age bracket) |

> **Pre-Jan 12 Concurrency Gate (`#496`):** Before opening registration on Jan 12, run the focused Phase 5 lifecycle concurrency tests and one 500-user burst from `#496` (full 500-user journey, 1,000-request mixed burst, and measured tuning follow post-launch).

## Checkpoint 2: Registration Reports

Corresponding to PR #482 **Phase 4a** (`specs/class-registration/phase-4-reports-and-scheduling.md`), `#495` consolidates `#478` (Parent table + CSV) and `#477` (Teacher & Accompanist tables + CSV). Part 1 (`Registration Reports & CSV` — `My Registrations` tables and CSV exports with time and room columns) merged in [PR #528](https://github.com/pafenorthwest/Festival/pull/528) (`b98080a`) and ships ahead of schedule publication.

## Checkpoint 3: 2027 Schedule Publication

Corresponding to PR #482 **Phase 4b** (aligned in [PR #518](https://github.com/pafenorthwest/Festival/pull/518)), `#495` also owns the post-February 16 one-off scheduling handoff (consolidating `#485`): exporting the eligible confirmed roster, running a dry-run/idempotent schedule assignment import, and publishing explicit versioned class times and rooms into the participant tables. Part 2 (Solo and Concerto scheduling handoff) is open in [PR #531](https://github.com/pafenorthwest/Festival/pull/531); Ensemble follows using the same workflow and does not block registration, reporting, or initial scheduling. This does not depend on `#38` or a full scheduling workspace. Exploratory admin schedule UI and daily assignment work are also previewed in open [PR #486](https://github.com/pafenorthwest/Festival/pull/486) (*Mockup of Admin Screen for schedule mockup*, `ericpassmore`) and open [PR #522](https://github.com/pafenorthwest/Festival/pull/522) (*feat(scheduling): add daily room and adjudicator assignments*, `pangwangshu`).

| Order | Issue | Title & Focus | Labels | Milestone | Board / Assignee | Dependencies / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 6 | [#495](https://github.com/pafenorthwest/Festival/issues/495) | Class registration phase 4: Registration reports and schedule publication | `target: reports-and-schedule`, `backend`, `frontend`, `scheduling` | `Registration Reports & Schedule` | `In review` / `gttps` | Part 1 (Registration Reports & CSV) merged in [PR #528](https://github.com/pafenorthwest/Festival/pull/528) (`b98080a`); Part 2 (Solo/Concerto scheduling handoff) open in [PR #531](https://github.com/pafenorthwest/Festival/pull/531); governed by `specs/class-registration/phase-4-reports-and-scheduling.md` (aligned in [PR #518](https://github.com/pafenorthwest/Festival/pull/518), consolidates `#477`, `#478`, `#485`), with Ensembles as an in-scope fast follow |

## Post-Launch Hardening and Deferred Backlog

These **10 open issues** in Milestone #3 (`Post-Launch / Backlog`) sit outside the January 12 launch and 2027 schedule publication critical paths (with `#496` carrying a pre-Jan 12 smoke/burst gate while full tuning and defense-in-depth follow post-launch, and `#454` deferred from Jan 12 with closed [PR #512](https://github.com/pafenorthwest/Festival/pull/512) available as reference):

| Order | Issue | Title & Focus | Labels | Milestone | Board / Assignee | Disposition / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 7 | [#496](https://github.com/pafenorthwest/Festival/issues/496) | Class registration phase 5: Performance and defense in depth | `target: jan-12-launch`, `target: post-launch`, `backend`, `performance` | `Post-Launch / Backlog` | `Backlog` / — | Governed by `specs/class-registration/phase-5-performance.md` (consolidates `#30`, `#451`); focused lifecycle tests + one 500-user burst gate Jan 12, full 500-user journey + 1,000-request burst + tuning post-launch |
| 8 | [#498](https://github.com/pafenorthwest/Festival/issues/498) | Class checkout follow-up: Package the standalone recovery reaper | `target: post-launch`, `backend` | `Post-Launch / Backlog` | `Backlog` / — | Follow-up packaging task for standalone recovery reaper |
| 9 | [#454](https://github.com/pafenorthwest/Festival/issues/454) | Recheck Shopify Storefront settings inside the recovery handoff transaction | `target: post-launch`, `bug`, `backend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Deferred from Jan 12 Launch; closed [PR #512](https://github.com/pafenorthwest/Festival/pull/512) remains available as reference |
| 10 | [#260](https://github.com/pafenorthwest/Festival/issues/260) | Class checkout follow-up: Recover an unpaid multi-line purchase in one replacement cart | `target: post-launch`, `low priority`, `enhancement`, `backend`, `frontend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Deferred past Jan 12; `#410` covers safe same-cart recovery for launch |
| 11 | [#247](https://github.com/pafenorthwest/Festival/issues/247) | Back End (Deferred): Shopify Defense in Depth | `target: post-launch`, `low priority`, `backend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Independently deferred follow-up safeguard; not a Jan 12 launch gate |
| 12 | [#216](https://github.com/pafenorthwest/Festival/issues/216) | Front End / Back End (FYI): Repository files exceeding 500 lines for modularization review | `target: post-launch`, `low priority` | `Post-Launch / Backlog` | `Backlog` / `gttps` | Ongoing maintainability awareness tracker; not on the Jan–Feb 2027 critical path |
| 13 | [#172](https://github.com/pafenorthwest/Festival/issues/172) | Front End / Back End (Deferred): Teacher multi-division policy and checkout snapshots | `target: post-launch`, `low priority`, `enhancement`, `backend`, `frontend` | `Post-Launch / Backlog` | `Backlog` / — | Deferred past Early 2027 critical path |
| 14 | [#133](https://github.com/pafenorthwest/Festival/issues/133) | Front End / Back End (Later Phase): Paid accompanist Shopify checkout and order projection | `target: post-launch`, `low priority`, `enhancement`, `backend`, `frontend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Later phase; `$0` free accompanist path remains active for 2027 |
| 15 | [#98](https://github.com/pafenorthwest/Festival/issues/98) | Front End / Back End (Post-MVP): Membership cancellation and refund approval workflow | `target: post-launch`, `low priority`, `enhancement`, `backend`, `frontend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Post-MVP; manual Shopify refunds + Festival withdrawal cover 2027 |
| 16 | [#38](https://github.com/pafenorthwest/Festival/issues/38) | Scheduling follow-up: Personalized and public schedule portal | `target: post-launch`, `help wanted`, `low priority`, `scheduling` | `Post-Launch / Backlog` | `Backlog` / — | Deferred past 2027 schedule publication (`#495` covers 2027 delivery) |

## GitHub Labels and Milestones

To avoid colliding with `Phase 0`–`Phase 5` in `specs/ROADMAP-2026.md` and `Phase 1`–`Phase 5` in `specs/class-registration-lifecycle.md`, issue triage uses **three GitHub Milestones**, **three cutline labels**, and **five domain/layer labels** alongside the repository's existing labels (`bug`, `enhancement`, `frontend`, `ux`, `auth`, `Security`, `help wanted`, `low priority`):

### Milestones

| Milestone | Due Date | Purpose |
| :--- | :--- | :--- |
| `Jan 12 Registration Launch` | `2027-01-12` | Track 0 admin/ops readiness (`#341`, `#95`) and Checkpoint 1 remaining checkout verification (`#410`) & ensemble launch issues (`#494`, `#493`) (`5` open) |
| `Registration Reports & Schedule` | `2027-02-28` | Checkpoint 2–3 registration tables/CSV exports and one-off scheduling handoff (`#495`, `1` open) |
| `Post-Launch / Backlog` | — | Post-launch performance tuning (`#496`), reaper packaging (`#498`), deferred `#454`, and deferred/tracking issues (`10` open) |

### Added Labels

| Label | Kind | Description |
| :--- | :--- | :--- |
| `target: jan-12-launch` | Cutline | Target for Jan 12, 2027 class registration opening |
| `target: reports-and-schedule` | Cutline | Target for 2027 registration reports and schedule publication |
| `target: post-launch` | Cutline | Post-launch follow-up, deferred, or backlog work |
| `backend` | Layer | Backend services, APIs, and database schema |
| `registration` | Domain | Class registration, waitlist, and lifecycle workflows |
| `shopify` | Domain | Shopify checkout, webhooks, recovery, and payment projection |
| `scheduling` | Domain | Festival scheduling, roster export, and schedule views |
| `performance` | Domain | Load testing, caching, and latency hardening |
