# Issue #537 — Generation configuration

## Design

This step implements Scheduling Setup requirements in sections 3 and 4.1 of `specs/festival-scheduling-spec.md`. It builds on the capacity preview from PR #583, which is merged into `upstream/main` at `5786860c`, and is developed on `feat/issue-537-generation-configuration`.

- Extend the existing festival-scoped configuration JSON with optional independent accompanist and transition/form gaps. Both default to seven minutes and accept positive whole minutes. The performer transition and adjudicator-day budget remain fixed at 90 seconds and 440 minutes.
- Keep the existing class timing, section limits, instrument requirements and Tuesday/Wednesday exception. Add an optional maximum section count per placement group. The effective default is all sections for Concerto classes and two for other classes. An explicit numeric limit or an all-sections override replaces that default.
- Keep room-day hours and default-hours inheritance. Reservation windows represent inclusive earliest and latest start times for the existing 30-minute lunch and 10-minute breaks. An existing exact reservation supplies a single permitted start. Newly configured flexible full-day lunch windows initially use 11:45–12:30.
- A room-day can explicitly list multiple availability windows, each carrying a stable adjudicator ID and eligible catalog class IDs. The daily room assignment supplies the effective window when no explicit list exists. An empty list closes the room-day to adjudication. Validate references, qualifications, time bounds and room/adjudicator overlaps, and reuse room equipment verification. Window overlaps are checked on all festival dates, including dates outside the scheduling date range. Preview and save reject an adjudicator-window finding only when it involves a room-day whose own hours or explicit windows the proposal changes. Default-only changes and unchanged room-days never block a save for adjudicator-window conflicts; the report flags those conflicts for repair. The day type and lunch/break policy apply to the room-day calendar.
- Continue to use the existing authorized preview and save endpoints with the same expected-revision check. Configuration records remain append-only. Legacy saved records retain their exact stored values and effective defaults. No database migration is required.
- Capacity preview estimates demand with the configured form interval and evaluates the effective resources. For flexible reservations it uses an earliest feasible placement, and for explicit multi-room windows it checks shared adjudicator-day capacity. For class-restricted windows it also checks a necessary condition: classes limited to the same window time cannot each use that time in full, removing only the lunch and break time that no legal placement can free. Passing this check does not prove that the classes fit, so some shortages can be found only by exact placement. The report identifies estimates that require exact placement during generation. The existing class finish-date configuration is preserved for capacity planning; `resolveGenerationClassDateWindow` applies the named Wednesday invariant to effective generation settings, including previously saved date overrides.

## Acceptance criteria

- Staff can inspect and edit all new settings in Scheduling Setup, preview their proposal and save it as a new revision.
- Schema and service reject invalid gap and group limits, invalid reservation windows, foreign or unqualified adjudicators/classes, and overlapping adjudicator or room windows on room-days the proposal edits. Conflicts on unchanged room-days, including ones caused by a default-hours change, are flagged in the review report without blocking the save.
- Capacity estimates reflect the transition/form setting independently of the accompanist gap and use configured eligible windows and reservations.
- Legacy JSON, inherited room-day hours, exact reservations, qualifications and equipment verification remain compatible. Preview does not persist changes. Both preview and save reject stale revisions.
- Runtime changes are confined to scheduling configuration, preview and their tests. Frozen input capture, the solver, generation runs and draft publication belong to subsequent steps of #537 and #538.

## Verification

Results recorded on 2027-01-02 under WSL with Bun 1.4.2, using a copy of the working tree without `.env` files and a disposable PostgreSQL 17.12 instance.

- Frozen-lockfile install, toolchain check, format check, lint, production build, frontend TypeScript, backend and test TypeScript, and SQL checks passed. A fresh migration and the schema parity check passed. The architecture and file-size ratchet passed (11 tests).
- `bun run test` with the database, as CI runs it: Common 537, Backend 2,283, Frontend 881 and Shopify confirmation 21 passed, with no failures or skips.
- `bun run test` without the database: Common 537, Backend 2,038, Frontend 881 and Shopify confirmation 21 passed, with no failures; 246 backend database integration cases were skipped.
- Scheduling database suites run on their own: 14 passed with no skips (13 daily room assignment route tests and 1 festival scheduling integration test).
- Playwright: the full `e2e/phase1` suite passed (23 tests, including 8 in `daily-room-assignments.spec.ts`) in local Chromium with no retries.
- Not run: the `monitoring-verify` and `hardening-verify` workflows (path-filtered, and this work does not change their paths), the deployment and performance workflows, a dependency install from an empty `node_modules`, and CI's `ubuntu-latest` containers. The format check and lint cover `packages/` only, not `e2e/`.
