# Early 2027 Enhancements Plan

This document is the umbrella delivery plan and triage ledger for all **20 currently open issues** (`9` in `Jan 12 Registration Launch`, `1` in `Registration Reports & Schedule`, `10` in `Post-Launch / Backlog`) and **1 open PR** ([PR #486](https://github.com/pafenorthwest/Festival/pull/486) by `ericpassmore`, *Mockup of Admin Screen for schedule mockup*) in `pafenorthwest/Festival` as of `2026-12-01`. It supersedes the prior 26-issue snapshot following the Dec 1 sprint wave that merged [PR #482](https://github.com/pafenorthwest/Festival/pull/482), [PR #497](https://github.com/pafenorthwest/Festival/pull/497) (`4ea139e`), and [PR #503](https://github.com/pafenorthwest/Festival/pull/503), closed `#453`, `#458`, `#505`, `#459`, `#506`, and `#490`, and deferred `#454` to `Post-Launch / Backlog`.

## Overview and Relationship to Merged Specs and Open Work

The Early 2027 roadmap is anchored by merged specifications alongside this umbrella ledger and the [Festival Board (Jan 12 Registration Launch)](https://github.com/orgs/pafenorthwest/projects/1/views/2?sliceBy%5Bvalue%5D=Jan+12+Registration+Launch):

- **Class registration lifecycle specification (merged [PR #482](https://github.com/pafenorthwest/Festival/pull/482), `specs/class-registration-lifecycle.md` + `specs/class-registration/phase-1..5-*.md`)**: Defines the registration contract: four ordinary states (`Waitlist`, `Available for registration`, `Registered`, `Withdrawn`) plus `Draft` and terminal `Discarded` for Collaborative subclasses. Includes the state diagram, withdrawal rules, and the five-phase implementation sequence tracked in `#490` (completed in [PR #514](https://github.com/pafenorthwest/Festival/pull/514)), `#491`, `#492`, `#495`, and `#496` (with narrow Phase 2 follow-ups `#410` and `#357`; `#458` completed in [PR #508](https://github.com/pafenorthwest/Festival/pull/508)).
- **Ensemble registration specification (merged [PR #497](https://github.com/pafenorthwest/Festival/pull/497) at `4ea139e`, `specs/ensemble-registration.md`)**: Extracts multi-performer ensembles into a dedicated Jan 12 specification (single owning parent and single payment, immediately usable six-digit join code, oldest-performer Jan 1 age-bracket recalculation, and provisional class correction before checkout), tracked in `#494` and `#493` (superseding `#483`).
- **Abandoned class cart recovery (merged [PR #503](https://github.com/pafenorthwest/Festival/pull/503))**: Adds audited admin clearing of abandoned class checkout carts in the Checkout Recovery panel (operational companion advancing Phase 2 `#357` / `#410` / `#491` without closing `#357` or `#410`).
- **Open schedule UI exploration ([PR #486](https://github.com/pafenorthwest/Festival/pull/486) by `ericpassmore`)**: *Mockup of Admin Screen for schedule mockup* — the sole open PR as of `2026-12-01`.
- **Umbrella Early 2027 delivery and triage ledger (this document)**: Maps all **20 open issues** across the three milestones—`Jan 12 Registration Launch` (`9`), `Registration Reports & Schedule` (`1`), and `Post-Launch / Backlog` (`10`)—and records the Dec 1 completed work (`#453`, `#458`, `#505`, `#459`, `#506`, `#490`) plus the deferral of `#454` (referencing closed [PR #512](https://github.com/pafenorthwest/Festival/pull/512)).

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

### Key Calendar Checkpoints

| Checkpoint | Target Date | Scope Summary |
| :--- | :--- | :--- |
| **Track 0 & Membership Launch** | Dec 1, 2026 – Early Jan 2027 | Remaining admin/ops readiness (`#333`, `#341`, `#95`); `#476` (PR `#499`), `#453` (PR `#510`), `#458` (PR `#508`), and `#459` (PR `#511`) completed; `#454` deferred to `Post-Launch / Backlog` |
| **Checkpoint 1: Jan 12 Class Registration Opening** | Jan 12, 2027 (12:00 PM PT) | Phase 2–3 registration lifecycle (`#491`, `#492`; `#490` DONE in PR `#514`), narrow checkout follow-ups (`#410`, `#357`; PR `#503` merged; `#505` DONE in PR `#509`; `#506` DONE in PR `#513`), Ensemble track (`#494`, `#493`), and focused Phase 5 concurrency tests + one 500-user burst (`#496`) |
| **Checkpoint 2: Registration Reports** | Mid Jan – Feb 2027 | Refactored `My Registrations` parent, teacher, and accompanist tables with CSV export (`#495` Phase 4a — ships before schedule publication) |
| **Checkpoint 3: 2027 Schedule Publication** | Late Feb – Mar 2027 *(post-Feb 16 close)* | One-off eligible roster CSV export and dry-run/idempotent schedule import populating time and room fields in participant tables (Solo and Concerto first, then Ensemble as an in-scope fast follow under `#495`; exploratory admin mockup in open [PR #486](https://github.com/pafenorthwest/Festival/pull/486)) |
| **Post-Launch Hardening & Deferred Backlog** | Spring 2027+ | Full 500-user journey, 1,000-request mixed burst, measured tuning (`#496`), standalone reaper packaging (`#498`), deferred Storefront recovery guard (`#454`, PR `#512` ref), Shopify defense-in-depth (`#247`), replacement-cart recovery (`#260`), full schedule portal (`#38`), and deferred membership/maintainability items (`#216`, `#172`, `#133`, `#98`) |

## Release Checkpoints and Dependency Flow

```mermaid
flowchart TD
    T0["Track 0: Remaining Admin & Ops Readiness<br/>#333, #341, #95 (#476/#458/#453/#459 DONE; #454 deferred)"]
    LP1["Checkpoint 1 / Lifecycle Phase 1: Data Foundation<br/>#490 DONE in PR #514"]
    ENS1["Checkpoint 1 / Ensemble Phase 1: Schema & Data<br/>#494 (PR #497 merged)"]
    LP2["Checkpoint 1 / Lifecycle Phase 2: Checkout & Payment<br/>#491, #410, #357 (+ PR #503 merged; #505/#506 DONE)"]
    LP3["Checkpoint 1 / Lifecycle Phase 3: Parent, Admin & Registrar UX<br/>#492"]
    ENS2["Checkpoint 1 / Ensemble Phase 2: Backend API & UX<br/>#493 (PR #497 merged)"]
    SMOKE["Pre-Jan 12 Gate: Focused #496 Lifecycle Tests + One 500-User Burst"]
    CP2["Checkpoint 2 & 3: Reports & 2027 Schedule Publication (Phase 4)<br/>#495 (Phase 4a reports/CSV -> Phase 4b roster export & schedule import)"]
    POST["Post-Launch Hardening & Deferred Backlog<br/>#496 (full tuning), #498, #454, #260, #247, #216, #172, #133, #98, #38"]

    T0 --> LP2
    T0 --> LP3
    LP1 --> LP2 --> LP3 --> SMOKE
    LP1 --> ENS1 --> ENS2 --> SMOKE
    LP2 --> ENS2
    SMOKE --> CP2 --> POST
```

## Track 0: Immediate Admin, Membership, and Ops Readiness

These **3 remaining open issues** in Milestone #1 (`Jan 12 Registration Launch`) are independent of the new class registration lifecycle and should ship ahead of January 12. Since `2026-11-30`, `#458` ([PR #508](https://github.com/pafenorthwest/Festival/pull/508)), `#453` ([PR #510](https://github.com/pafenorthwest/Festival/pull/510)), and `#459` ([PR #511](https://github.com/pafenorthwest/Festival/pull/511)) shipped alongside earlier `#476` ([PR #499](https://github.com/pafenorthwest/Festival/pull/499)), while `#454` was deferred to `Post-Launch / Backlog` (with closed [PR #512](https://github.com/pafenorthwest/Festival/pull/512) retained as reference).

| Order | Issue | Title & Focus | Labels | Milestone | Board / Assignee | Dependencies / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | [#333](https://github.com/pafenorthwest/Festival/issues/333) | Front End: Fix overlapping festival dates and controls in organization admin | `target: jan-12-launch`, `bug`, `frontend`, `ux` | `Jan 12 Registration Launch` | `Ready` / — | Admin festival screen layout cleanup (pairs with merged `#458` window fix) |
| 2 | [#341](https://github.com/pafenorthwest/Festival/issues/341) | Front End / Back End: Warn admins when a class has no matching prerequisite class | `target: jan-12-launch`, `enhancement`, `backend`, `frontend`, `registration` | `Jan 12 Registration Launch` | `Backlog` / `ericpassmore` | Pre-opening catalog check is recommended before Jan 12 catalog setup; any broader deferred admin warning UI stays separate per PR #482 |
| 3 | [#95](https://github.com/pafenorthwest/Festival/issues/95) | Back End: Security - Production edge, network, and operator hardening | `target: jan-12-launch`, `Security`, `backend` | `Jan 12 Registration Launch` | `Backlog` / — | Operator network/edge controls paired with completed `#459` telemetry stack before high-traffic registration |

## Checkpoint 1: Jan 12 Class Registration Opening

Checkpoint 1 delivers the remaining **6 open issues** in Milestone #1 (`Jan 12 Registration Launch`, `9` open total including Track 0): core registration lifecycle (`#491`, `#492`), narrow checkout recovery/integrity fixes (`#410`, `#357`), and cross-household Ensemble registration (`#494`, `#493`) before class registration opens on **January 12, 2027 at noon PT**. Phase 1 (`#490` via [PR #514](https://github.com/pafenorthwest/Festival/pull/514)) and launch bugs `#505` ([PR #509](https://github.com/pafenorthwest/Festival/pull/509)) and `#506` ([PR #513](https://github.com/pafenorthwest/Festival/pull/513)) are now closed.

### Class Registration Lifecycle (PR #482 Phases 2–3 + Narrow Follow-Ups)

| Order | Issue | Scope | Labels | Milestone | Board / Assignee | Dependencies / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 4 | [#491](https://github.com/pafenorthwest/Festival/issues/491) | Class registration phase 2: Checkout and payment integration | `target: jan-12-launch`, `backend`, `registration`, `shopify` | `Jan 12 Registration Launch` | `Backlog` / — | Governed by `specs/class-registration/phase-2-checkout-and-payment.md`; `#490` foundation merged in PR `#514` |
| 5 | [#357](https://github.com/pafenorthwest/Festival/issues/357) | Class registration phase 2: Prevent stranded carts and duplicate checkout | `target: jan-12-launch`, `auth`, `backend`, `shopify` | `Jan 12 Registration Launch` | `Backlog` / — | Launch-relevant stranded/duplicate checkout fixes (partially advanced by merged [PR #503](https://github.com/pafenorthwest/Festival/pull/503)); `#260` owns deferred replacement-cart recovery |
| 6 | [#410](https://github.com/pafenorthwest/Festival/issues/410) | Class registration phase 2: Verify existing same-cart checkout recovery | `target: jan-12-launch`, `bug`, `backend`, `frontend`, `shopify` | `Jan 12 Registration Launch` | `Backlog` / `gttps` | PR `#413` landed core restoration; verify promoted `available_for_registration` entries, live payment confirmation, and withdrawal locks |
| 7 | [#492](https://github.com/pafenorthwest/Festival/issues/492) | Class registration phase 3: Parent, administrator and registrar experiences | `target: jan-12-launch`, `backend`, `frontend`, `registration` | `Jan 12 Registration Launch` | `Backlog` / — | Governed by `specs/class-registration/phase-3-parent-and-admin.md` (consolidates `#479` FE, `#480`, `#481` FE, `#340`, `#328`, `#484`) |

### Ensemble Registration Track (Merged PR #497)

| Order | Issue | Scope | Labels | Milestone | Board / Assignee | Dependencies / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 8 | [#494](https://github.com/pafenorthwest/Festival/issues/494) | Ensemble phase 1: Schema and data representation | `target: jan-12-launch`, `backend`, `registration` | `Jan 12 Registration Launch` | `Backlog` / `ericpassmore` | Governed by `specs/ensemble-registration.md` (supersedes `#483`); builds on `#490` registration data contracts (merged in PR `#514`) |
| 9 | [#493](https://github.com/pafenorthwest/Festival/issues/493) | Ensemble phase 2: Backend API, frontend and user experience | `target: jan-12-launch`, `backend`, `frontend`, `registration` | `Jan 12 Registration Launch` | `Backlog` / `ericpassmore` | Builds on `#494` and shared PR `#482` payment/checkout contracts (single owning parent, 6-digit join code, oldest-performer Jan 1 age bracket) |

> **Pre-Jan 12 Concurrency Gate (`#496`):** Before opening registration on Jan 12, run the focused Phase 5 lifecycle concurrency tests and one 500-user burst from `#496` (full 500-user journey, 1,000-request mixed burst, and measured tuning follow post-launch).

## Checkpoint 2: Registration Reports

Corresponding to PR #482 **Phase 4a** (`specs/class-registration/phase-4-reports-and-scheduling.md`), `#495` consolidates `#478` (Parent table + CSV) and `#477` (Teacher & Accompanist tables + CSV). The `My Registrations` tables and CSV exports ship with time and room columns once the registration lifecycle stabilizes, without waiting for schedule publication.

## Checkpoint 3: 2027 Schedule Publication

Corresponding to PR #482 **Phase 4b**, `#495` also owns the post-February 16 one-off scheduling handoff (consolidating `#485`): exporting the eligible confirmed roster, running a dry-run/idempotent schedule assignment import, and publishing explicit versioned class times and rooms into the participant tables. Solo and Concerto ship first; Ensemble follows using the same workflow and does not block registration, reporting, or initial scheduling. This does not depend on `#38` or a full scheduling workspace. Exploratory admin schedule UI work is also previewed in open [PR #486](https://github.com/pafenorthwest/Festival/pull/486) (*Mockup of Admin Screen for schedule mockup*, `ericpassmore`).

| Order | Issue | Title & Focus | Labels | Milestone | Board / Assignee | Dependencies / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 10 | [#495](https://github.com/pafenorthwest/Festival/issues/495) | Class registration phase 4: Registration reports and schedule publication | `target: reports-and-schedule`, `backend`, `frontend`, `scheduling` | `Registration Reports & Schedule` | `Backlog` / — | Governed by `specs/class-registration/phase-4-reports-and-scheduling.md` (consolidates `#477`, `#478`, `#485`); reports/CSV first, then Solo/Concerto scheduling after Feb 16, with Ensembles as an in-scope fast follow |

## Post-Launch Hardening and Deferred Backlog

These **10 open issues** in Milestone #3 (`Post-Launch / Backlog`) sit outside the January 12 launch and 2027 schedule publication critical paths (with `#496` carrying a pre-Jan 12 smoke/burst gate while full tuning and defense-in-depth follow post-launch, and `#454` deferred from Jan 12 with closed [PR #512](https://github.com/pafenorthwest/Festival/pull/512) available as reference):

| Order | Issue | Title & Focus | Labels | Milestone | Board / Assignee | Disposition / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 11 | [#496](https://github.com/pafenorthwest/Festival/issues/496) | Class registration phase 5: Performance and defense in depth | `target: jan-12-launch`, `target: post-launch`, `backend`, `performance` | `Post-Launch / Backlog` | `Backlog` / — | Governed by `specs/class-registration/phase-5-performance.md` (consolidates `#30`, `#451`); focused lifecycle tests + one 500-user burst gate Jan 12, full 500-user journey + 1,000-request burst + tuning post-launch |
| 12 | [#498](https://github.com/pafenorthwest/Festival/issues/498) | Class checkout follow-up: Package the standalone recovery reaper | `target: post-launch`, `backend` | `Post-Launch / Backlog` | `Backlog` / — | Follow-up packaging task for standalone recovery reaper |
| 13 | [#454](https://github.com/pafenorthwest/Festival/issues/454) | Recheck Shopify Storefront settings inside the recovery handoff transaction | `target: post-launch`, `bug`, `backend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Deferred from Jan 12 Launch; closed [PR #512](https://github.com/pafenorthwest/Festival/pull/512) remains available as reference |
| 14 | [#260](https://github.com/pafenorthwest/Festival/issues/260) | Class checkout follow-up: Recover an unpaid multi-line purchase in one replacement cart | `target: post-launch`, `low priority`, `enhancement`, `backend`, `frontend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Deferred past Jan 12; `#410` covers safe same-cart recovery for launch |
| 15 | [#247](https://github.com/pafenorthwest/Festival/issues/247) | Back End (Deferred): Shopify Defense in Depth | `target: post-launch`, `low priority`, `backend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Independently deferred follow-up safeguard; not a Jan 12 launch gate |
| 16 | [#216](https://github.com/pafenorthwest/Festival/issues/216) | Front End / Back End (FYI): Repository files exceeding 500 lines for modularization review | `target: post-launch`, `low priority` | `Post-Launch / Backlog` | `Backlog` / `gttps` | Ongoing maintainability awareness tracker; not on the Jan–Feb 2027 critical path |
| 17 | [#172](https://github.com/pafenorthwest/Festival/issues/172) | Front End / Back End (Deferred): Teacher multi-division policy and checkout snapshots | `target: post-launch`, `low priority`, `enhancement`, `backend`, `frontend` | `Post-Launch / Backlog` | `Backlog` / — | Deferred past Early 2027 critical path |
| 18 | [#133](https://github.com/pafenorthwest/Festival/issues/133) | Front End / Back End (Later Phase): Paid accompanist Shopify checkout and order projection | `target: post-launch`, `low priority`, `enhancement`, `backend`, `frontend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Later phase; `$0` free accompanist path remains active for 2027 |
| 19 | [#98](https://github.com/pafenorthwest/Festival/issues/98) | Front End / Back End (Post-MVP): Membership cancellation and refund approval workflow | `target: post-launch`, `low priority`, `enhancement`, `backend`, `frontend`, `shopify` | `Post-Launch / Backlog` | `Backlog` / — | Post-MVP; manual Shopify refunds + Festival withdrawal cover 2027 |
| 20 | [#38](https://github.com/pafenorthwest/Festival/issues/38) | Scheduling follow-up: Personalized and public schedule portal | `target: post-launch`, `help wanted`, `low priority`, `scheduling` | `Post-Launch / Backlog` | `Backlog` / — | Deferred past 2027 schedule publication (`#495` covers 2027 delivery) |

## GitHub Labels and Milestones

To avoid colliding with `Phase 0`–`Phase 5` in `specs/ROADMAP-2026.md` and `Phase 1`–`Phase 5` in `specs/class-registration-lifecycle.md`, issue triage uses **three GitHub Milestones**, **three cutline labels**, and **five domain/layer labels** alongside the repository's existing labels (`bug`, `enhancement`, `frontend`, `ux`, `auth`, `Security`, `help wanted`, `low priority`):

### Milestones

| Milestone | Due Date | Purpose |
| :--- | :--- | :--- |
| `Jan 12 Registration Launch` | `2027-01-12` | Track 0 admin/ops readiness and Checkpoint 1 class registration & ensemble launch issues (`9` open) |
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
