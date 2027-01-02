# Changelog

## [1.1.0] - Unreleased

### Added

- Class registration lifecycle foundation, checkout/payment integration, parent/admin/registrar UX, registration reports/CSV, Solo/Concerto scheduling handoff, and Pacific registration window timezone mapping (`#490`–`#492`, `#495`, `#357`, `#458`).
- Cross-household ensemble registration with 6-digit join codes, oldest-performer Jan 1 age-bracket recalculation, cart/checkout/waitlist gates, admin roster, and owner contact report (`#493`, `#494`, `#566`, `#568`).
- Admin class prerequisite warnings with accessible explanations and live recalculation (`#341`, `#563`).
- Daily room/adjudicator assignments (`#522`), adjudication resource/capacity review (`#534`), and scheduling lock workflow spec (`#540`).
- Grafana Alloy + PostgreSQL 17 telemetry stack (`#459`), production edge/network/alerting/operator hardening (`#521`), DNS failover alerts/metrics (`#561`), Jan 12 surge alert rules, idle timeout counter, and PostgreSQL lock metrics (`#620`).
- Production database backup job (`#579`) and fresh PostgreSQL database bootstrap in the migration runner (`#539`).
- Admin read-only registration surge metrics view (`#608`) and compact registration class results table (`#559`).
- Phase 5 lifecycle concurrency tests, 500-user burst gate (`#496`, `#569`), DB invariant checks (`#593`), and realistic 600-user mixed-cohort Jan 12 Int burst workflow (`perf-prelaunch-burst.yml`, `6x100` wave mode; `#609`–`#618`).
- Database migrations `20261202000000_class_registration_lifecycle_foundation.sql` through `20261222000000_scope_class_capacity_cutoff_trigger.sql` (9 migrations total).

### Changed

- Waitlist query and festival read-cache optimizations: eliminated `class_registrations` sequential scan with partial-index filtering, skipped redundant post-transaction waitlist lookup, parallelized customer profile and staff-consent writes, cached `listFestivals`, and rebaselined live Int at 500 concurrent users (`#573`, `#576`).
- Scoped `class-capacity-cutoff` lock off non-capacity waitlist transitions (`#575`, `#604`).
- Tuned synthetic alert runbooks, increased Alloy RAM allocation, and added log rotation and deploy pruning (`#581`).
- Bumped root and workspace package versions (`@festival/common`, `@festival/backend`, `@festival/frontend`, and `@festival/shopify-confirmation`) in lockstep to `1.1.0`.

### Fixed

- Verified Shopify same-cart checkout recovery with automated unit and PostgreSQL integration tests, expired-cart blocker hardening, and transport/reconciliation hardening (`#410`, `#413`, `#524`, `#558`, `#570`).
- Concerto waitlist unlock on Solo waitlist (open and full), waitlist prerequisite checks, and admin UI promotion guards (`#564`, `#565`, `#567`).
- Signup-surge concurrency and transactional invariants: enforced unique active `(child, class)` entitlement (`#589`), CAS status guards and serialized drop promotions (`#590`), terminal `checkout_intents` clobber guards (`#591`, `#607`), atomic waitlist enrollment/capacity checks (`#592`), `class_registrations` waitlist queries (`#602`, `#603`), `class-capacity-cutoff` lock acquisition before `class_registrations` writes (`#605`), and `DropTransferService` transaction/lock enforcement (`#606`).
- Scheduling UI and count fixes: refreshed room grid and summary after stale capacity saves (`#574`) and counted confirmed registrations without timestamps (`#582`).

## [1.0.0] - 2026-11-25

### Added

- Administrative class checkout recovery UI, resolution dialog, and backend APIs/repositories.
- Calendar-based volunteer shift day selection, role/shift management, festival scoping, and coverage gap reporting.
- Reusable help tooltips for configuration options and expanded performance testing scenarios (including venue E2E and 500-child workloads).
- Phase 1 Playwright end-to-end smoke tests (public, customer, and admin workflows with mocked Shopify and Firebase Auth emulator).
- Database migration `20261124000000_idx_invites_pending_org_email_lower.sql` for normalized pending organization invitation lookups.

### Changed

- Strengthened registration drop/transfer atomicity, concurrency handling, and fee validation; consolidated shared repertoire schemas and refined music review workflows.
- Improved membership checkout, Shopify order projection identity/email validation, and organization/staff invitation concurrency handling.
- Improved frontend header resilience, asynchronous resource error handling, and admin/customer/teacher/accompanist navigation and pages.

### Fixed

- Hardened concurrent checkout recovery, registration drop/transfer, staff invitation, organization user creation, and communication template operations with expanded regression and integration test coverage.

## [0.4.2] - 2026-11-22

### Added

- Redesigned public homepage (`HomePage.tsx`) with Arts Festival Online masthead, public organization `{ slug, name }` directory tiles, feature preview, organizer Log-In modal/email-link flow, and footer disclaimer (`#447`).

### Changed

- Consolidated admin membership controls into a single 6-column `AdminEntitlementTable` with inline teacher division editing, directory toggle, and revocation, and moved Shopify reconciliation/validation into the Shopify Integrations page (`#446`).
- Restructured admin membership cards (`#335`) and horizontal wrapping entitlement state badges (`#334`) (`#446`).
- Clarified customer membership acquisition buttons (`Current Memberships` heading, role-colored teacher/accompanist buttons, and helper text) (`#447`).
- Reconciled S14/S21/S22 project plan ledgers, Thanksgiving festival issue triage, and task specs (`#444`, `#445`, `#448`).
- Bumped root and workspace package versions (`@festival/common`, `@festival/backend`, `@festival/frontend`, and `@festival/shopify-confirmation`) in lockstep to `0.4.2`.

### Fixed

- Enforced repertoire piece array shape, max piece count, and basic field pre-validation before catalog lookups in single-line and multi-line class checkouts and legacy registration metadata edits (`#329`, `#446`).
- Kept teacher membership edits locked across entitlement report reloads while a row mutation is in flight (`#446`).

## [0.4.1] - 2026-11-19

### Changed

- Updated S14 walkthrough verification ledgers for Phase 1, 2, and 3 sign-off (`#436`, `#441`).
- Bumped root and workspace package versions (`@festival/common`, `@festival/backend`, `@festival/frontend`, and `@festival/shopify-confirmation`) in lockstep to `0.4.1`.

### Fixed

- Resolved Phase 1 & 2 walkthrough defects (`#435`): fixed inline `useFestivalShell()` JSX click handlers (`#431`), restored Shopify customer session persistence (`#432`), fixed header Sign in and Customer account navigation (`#433`), and polished accompanist Divisions checkboxes and mobile Festival Home navigation (`#434`).
- Resolved Phase 3 authenticated admin walkthrough defects (`#440`): fixed Teacher division editor stuck `Updating…` state (`#437`), fixed direct navigation hydration and loading on `/org/:slug/admin/{settings,roster,rooms,volunteers}` (`#438`), and polished membership directory badge/radio CSS and duplicate Waitlist modal `Close` buttons (`#439`).

## [0.4.0] - 2026-11-18

### Added

- Deterministic pre-deploy migration runner (`scripts/migrate.ts`) backed by `orgs.schema_migrations` ledger and `pg_dump --schema-only` parity gate against `database/postgres17-schema.sql` (`S06`).
- Shared event-driven `DomainCacheInvalidator` replacing isolated `BoundedAsyncCache` silos and `compose.yml` `max_connections=200` (`S07`, `#358`).
- Graceful `SIGTERM`/`SIGINT` webhook worker drain (`shopifyWebhookService.drain()`), `PeriodicLeaseReaper` using `FOR UPDATE SKIP LOCKED` to reclaim stale webhook, checkout execution, and OAuth/session leases, and partial index `20261115010000_idx_class_checkout_executions_running.sql` (`S08`).
- Shared `@festival/common` runtime validation schemas, typed Hono RPC (`hc<AppType>`) domain API clients, and declarative route-security metadata (`S12`).
- Modular per-domain DI composition under `packages/backend/src/composition/` (`S14`).
- Front-page `/` organization tile grid with cached public organization listing and updated signup copy (`#332`, `#383`).
- Seasonal `/org/:slug` SVG festival banners (`#384`).
- `pg_trgm` trigram indexes (`20261115020000_repertoire_typeahead_trigram_indexes.sql`), `ConcertoTitleField` typeahead combobox (`LIMIT 100`), manual concerto entry, and Orders concerto selector (`#362`, `#327`, `#396`).
- Self-service restart for unpaid expired attached class checkouts, `CCR-*` validation, and ancestor-chain late-payment guard across edited restored carts (`#409`, `#357`).
- Fresh Docker PostgreSQL 17 volume bootstrap (`#386`, `#391`).
- Cross-session pending Shopify class checkout discovery, live cart and order financial-state verification, same-owner resume endpoints, navbar cart badge routing, and Customer Account sign-in readiness decoupling (`#410`, `#413`).
- Bounded customer token refresh concurrency bulkhead (`RefreshConcurrencyLimiter`) with per-session coalescing ahead of `sql.reserve()`, `push: [main]` and `integration.yml` PostgreSQL 17 CI parity, and tiered `500`/`2,000`-line source file-size ratchet (`S15`, `#407`, `#216`, `#414`).
- `Acquire Memberships` action row (`Annual Teacher` and `Annual Accompanist`) on `/org/:slug/account/memberships` with fail-closed per-class ownership blocking and `pageshow` return revalidation (`S17`, `#417`, `#422`).
- Admin Concerto Repertoire CSV management (`S20`, `#359`, `#423`): blank UTF-8 template download, current catalog CSV export, dry-run diff preview (`added`, `updated`, `unchanged`, `removed`, and row/field validation errors), explicit header-only clear-all confirmation, and single-transaction atomic replacement preserving canonical works, non-concerto classifications, contributors, and historical registrations.
- Public Accompanist Directory parity with `#361`: self-service opt-in on `$0` accompanist registration and Account Memberships, auto-approved opted-in listings with sticky Admin `'rejected'` hides, active-membership directory gating, and unified Teacher + Accompanist Admin moderation (`S18`, `#416`, `#424`).
- Organization-Admin Teacher division editor and `PATCH /api/admin/orgs/:orgSlug/profiles/teachers/:profileId/divisions` endpoint (`D6`: strictly `1` active organization division) (`S19`, `#418`, `#427`).

### Changed

- Bounded-context domain decomposition across `tenant-org`, `catalog-repertoire`, `customer-identity`, `teacher-directory`, `class-checkout`, and `commerce-projection`, splitting monolithic repositories, `CustomerAccountService`, `ShopifyAdminApiClient`, `OrganizationService`, `ClassCheckoutService`, and `ShopifyOrderProjectionService` into `<=500`-line modules and retiring `InMemory*` SQL emulators (`S09`–`S11`).
- Split `api.ts` into typed Hono RPC domain clients and replaced the static `route-security.ts` array with declarative route-security metadata (`S12`).
- Decomposed `createFestivalAppState` and `createFestivalActions` into route-scoped SolidJS contexts, unified `@solidjs/router` routing, and modularized registration, volunteer, and repertoire UI components (`S13`).
- Reduced `packages/backend/src/app.ts` to `<=500` lines via `packages/backend/src/composition/` modules, removed obsolete Wave 3 checkout shims, and bumped root and all four workspace package versions (`@festival/common`, `@festival/backend`, `@festival/frontend`, and `@festival/shopify-confirmation`) in lockstep to `0.4.0` (`S14`).
- Hoisted `CustomerIdentityProvider` to the app shell (`#385`).
- Isolated parent registration drafts and carts per customer session (`#388`, `#393`).
- Scoped `AdminUsersPage` roster to the active Firebase UID and organization (`#387`, `#392`).
- Keyed the parent registration workspace to `(org, festival)` (`#390`, `#395`).
- Scoped `CustomerIdentityContext` session refresh effect and `isCurrentRequest()` freshness guard to an `activeOrgSlug` memo while preserving `refreshOnReturn`, and removed the unused `ClassRegistrationProvider` wrapper on `/org/:slug/checkout-recovery/:token` (`S16`, `#385`, `#393`).
- Removed copy-pasted `staffAccessConsent` gate and Privacy Policy prompt from `$0` accompanist membership registration across shared schemas, backend routes/services, and `AccompanistMembershipPage` (`S18`, `#416`, `#424`).
- Restricted post-creation Teacher division changes to Organization Admins (`400` on customer `PUT /profiles/teacher` `divisionIds`, server-side initial division seeding from active `teacher_membership` grants, read-only Teacher division display on Account Memberships), kept `orgs.membership_entitlement_divisions` immutable while resolving effective active Teacher division(s) from `orgs.teacher_profile_divisions` across membership status, teacher picker, registration eligibility, and active roster views, and enforced configured Accompanist division policies (`exactly_one`, `one_to_two`, `one_to_all`) across Accompanist profile saves and UI while preserving dual-role independence (`S19`, `#418`, `#427`).
- Updated `@festival/shopify-confirmation` with a `40px` `<s-box>` bottom spacer, stable extension `uid`, and CLI deployment documentation while preserving the `/org/:slug/account?checkout=processing` return URL (`#425`).

### Fixed

- Removed boot-time DDL from `initializePostgresSchema` and `/api/internal/ready` (`S06`).
- Removed 5-minute `null` caching and replaced hot-path N+1 queries (`listRegistrationEligibleClasses`, `listClassRegistrations`, `evaluateEligibility`, `PublicMembershipProductService.list`) with SQL joins and batching (`S07`, `#358`).
- Resolved `CustomerAccountOrdersPage` repertoire save 404s (`#330`, `#396`).
- Deferred registration eligibility evaluation until the customer CSRF token loads, handled null Shopify line totals, and enabled abandoned checkout restart (`#403`, `#397`).
- Preserved customer sessions across transient Shopify OAuth discovery `503` failures (`#389`, `#394`).
- Kept missing or undecryptable local Storefront credential failures retryable instead of permanently locking carts (`#357`, `#408`).
- Sent `Authorization` and CSRF headers on admin entitlement operations (`#402`, `#408`), preserved explicit checkout CSRF/idempotency arguments (`#404`, `#408`), unlocked same-session carts after pre-dispatch `401`/`403` rejections (`#398`, `#408`), and canonicalized configured admin recovery origins (`#405`, `#408`).
- Positioned admin class (`FestivalClassModal`) and waitlist (`FestivalClassWaitlistModal`) dialogs via a viewport-anchored `Portal` backdrop instead of clipping inside transformed panels (`#336`, `#412`).
- Subscribed `TenantOrganizationService.publicOrganizationListCache` (`4`h TTL) to `DomainCacheInvalidator` (`OrgUpdated` and `CachesCleared`) and invalidated on organization creation prior to membership creation (`S15`, `#383`, `#414`).
- Prevented intra-org route changes from flashing `customerSession` to `unauthenticated`, dropping in-flight session reads, or triggering per-click pending Shopify checkout GraphQL checks (`S16`, `#385`, `#393`, `#413`).

### Security

- Bound customer OAuth callbacks to the initiating browser via an `HttpOnly` cookie (`#399`, `#407`).
- Serialized cross-instance customer token refreshes and preserved sessions during refresh failures (`#401`, `#407`).
- Enforced session-bound CSRF and origin validation on customer drop/transfer (`#400`, `#408`) and membership checkout recovery resume (`#406`, `#408`).

## [0.3.0] - 2026-11-13

### Added

- Deterministic class checkout execution store and recovery ledger (`orgs.class_checkout_executions` and `orgs.class_checkout_execution_events`) with Shopify Storefront cart binding, unissued cart restart, expired pre-dispatch cart release, and original-festival recovery routing (`#355`, `#354`, `#366`).
- Qualifying 25-work PAFE concertos bootstrap catalog (`database/bootstrap/pafe-concertos.csv`) and idempotent SQL migration loader (`20261109000000_load_pafe_concertos.sql`) (`#360`, `#366`).
- Public Teacher Directory self-service opt-in across Membership purchase and Account Memberships UI for active paid teacher members, public directory search and division filters with `Cache-Control: no-store`, and one-click Admin `approved`/`rejected` moderation toggle (`#361`, `#368`).
- Track 1 CI and quality gate hardening (`S02`, `#367`): real PostgreSQL 17 service containers in `pr-checks.yml` and `deploy.yml` executing all `*.integration.test.ts` suites with zero skips, blocking frontend (`check:types`) and backend/test `tsc --noEmit`, blocking `bun run check:sql` extended to `tx.unsafe(...)`, and DDD architecture boundary enforcement (`architecture-boundaries.test.ts`, `#363`, `#364`, `#365`).
- 500-parent class registration concurrency benchmark harness (`#344`, `#348`, `#350`).

### Changed

- Redesigned the parent festival class registration navigation and checkout workspace with a paginated repertoire selection modal, cart idempotency key persistence, sold-out cart row waitlist offers, and non-blocking purchase history loading (`#354`, `#366`).
- Bumped root and all four workspace package versions (`@festival/common`, `@festival/backend`, `@festival/frontend`, and `@festival/shopify-confirmation`) in lockstep to `0.3.0`.

### Fixed

- Preserved `returnTo` navigation targets across `/register` and `/register/cart` authentication redirects (`#338`, `#354`, `#366`).
- Fixed base64 token validation in `cloud-setup/02-validate-env.sh` (`#354`, `#366`).

### Security

- Enforced `Referrer-Policy: same-origin` in Nginx reverse-proxy configurations (`nginx/festival.conf` and `docker/nginx.festival.conf`) and fail-closed `resolveRequestOrigin` CSRF origin verification in `csrf-guard.ts` and `admin-class-checkout-recovery.routes.ts`, removing `Host`/`X-Forwarded-Host` header fallback (`#353`, `#356`, `#354`, `#366`).

## 0.2.0

- Rebuilt the disposable PostgreSQL test environment as `festival_sepv2_db` on
  PostgreSQL 17.
- This is a clean-slate operational break: existing user and application data
  is intentionally not migrated, backfilled, or preserved.
- Root and workspace packages are versioned together at `0.2.0`.
