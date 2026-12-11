# S15 — Solo Waitlist Unlocks Concerto Waitlist & Prerequisite Guards

## Goal reference
- Locked goals: `goals/s15-solo-concerto-waitlist-prerequisite/goals.v0.md`
- Goal establishment record: `goals/s15-solo-concerto-waitlist-prerequisite/establish-goals.v0.md`
- Master program ledger: `specs/pre-thanksgiving-program.md`
- Bounded context architecture: `specs/bounded-contexts-2026.md`

## Scope

### In scope
- `packages/common/src/purchase-eligibility.ts` (and related shared eligibility/DTO exports under `packages/common/src/**`) — expose explicit waitlist eligibility (`canJoinWaitlist` or equivalent) when an active matching-division and matching-age-range prerequisite waitlist entry exists, while preserving `MISSING_PREREQUISITE` for cart/checkout eligibility.
- `packages/backend/src/domains/class-checkout/**` — update `ClassEligibilityService` / `CustomerRegistrationQueryService` to include active prerequisite waitlist state in waitlist eligibility evaluation; enforce `requiredSubtypeId` prerequisite checks in `WaitlistService.joinWaitlist` (confirmed entitlement OR active matching-division/age-range prerequisite waitlist entry); guard `DropTransferService` (`promoteRegistration` / `promoteTopWaitlisted`) against promoting a dependent class waitlist entry while its required prerequisite is not confirmed.
- `packages/frontend/src/**` (specifically `useClassOptionEligibility`, registration page components under `packages/frontend/src/pages/**`, and registration domain hooks) — render `"Join Waitlist"` for Concerto when Solo is waitlisted (Concerto open or full) using explicit waitlist eligibility, and remove the transient `"Waitlist"` status flash prior to server eligibility resolution.
- `specs/festival_registration_ui_spec.md` — document the waitlisted-prerequisite waitlist rule for dependent classes (Solo waitlist unlocks Concerto waitlist while keeping Concerto checkout blocked until Solo confirmation).
- `packages/common/tests/waitlist-ensemble-capacity-scenarios.test.ts`, `packages/backend/tests/waitlist-ensemble-capacity-scenarios.test.ts`, and `packages/frontend/tests/waitlist-ensemble-capacity-scenarios.test.ts` (plus targeted unit/integration tests for `WaitlistService` and `DropTransferService`) — update assertions to lock in the fixed behavior and verify Ensemble isolation across all Solo/Concerto capacity states.

### Out of scope
- Solo waitlist withdrawal cascade / automatic Concerto waitlist withdrawal when a Solo waitlist entry is withdrawn (explicitly postponed as unlikely for this festival year).
- Automatic waitlist promotion on capacity release or prerequisite confirmation.
- Allowing Concerto cart addition or Shopify checkout purchase on an active Solo waitlist entry (waitlist remains separate from Shopify checkout).
- Unrelated bounded contexts (`tenant-org`, `catalog-repertoire`, `customer-identity`, `teacher-directory`, `commerce-projection`, `volunteers-comms`), database schema migrations, and release/deployment workflows.

## Approach
1. **Red-Green Scenario Tests First**: Update `packages/common/tests/waitlist-ensemble-capacity-scenarios.test.ts`, `packages/backend/tests/waitlist-ensemble-capacity-scenarios.test.ts`, and `packages/frontend/tests/waitlist-ensemble-capacity-scenarios.test.ts` to assert the target post-fix behavior (Solo waitlist unlocks Concerto waitlist when Concerto is open or full; Concerto cart/checkout remains blocked with `MISSING_PREREQUISITE`; `WaitlistService.joinWaitlist` enforces prerequisite; `DropTransferService` blocks unconfirmed-prerequisite promotion; no transient `"Waitlist"` flash; Ensemble remains isolated) and confirm baseline failures.
2. **Shared Eligibility (`packages/common/src/**`)**: Extend `packages/common/src/purchase-eligibility.ts` so dependent classes evaluate explicit waitlist eligibility from active matching-division and matching-age-range prerequisite waitlist entries without relaxing checkout/cart `MISSING_PREREQUISITE` blocking.
3. **Backend Guards (`packages/backend/src/domains/class-checkout/**`)**:
   - Wire active prerequisite waitlist entries into `ClassEligibilityService` / `CustomerRegistrationQueryService` waitlist eligibility responses.
   - Enforce `requiredSubtypeId` validation inside `WaitlistService.joinWaitlist` (allowing waitlist join only with a confirmed prerequisite entitlement or an active prerequisite waitlist entry in the matching division and age range).
   - Guard `DropTransferService` (`promoteRegistration` and `promoteTopWaitlisted`) so a dependent class waitlist entry cannot be promoted until the child holds a confirmed entitlement for the required prerequisite subtype.
4. **Frontend UI & Flash Elimination (`packages/frontend/src/**`)**: Update `useClassOptionEligibility` and registration page UI so `"Join Waitlist"` renders cleanly for Concerto when Solo is waitlisted (open or full) and eliminate the transient `"Waitlist"` status flash before server eligibility resolves.
5. **Spec Alignment & Full Verification**: Document the waitlisted-prerequisite waitlist rule in `specs/festival_registration_ui_spec.md` and run the full deterministic verification suite.

## Verification commands
Execute natively in Windows PowerShell (`pwsh`):
```powershell
pwsh -NoProfile -File .agents/skills/festival-session/scripts/validate-packet.ps1 -TaskName s15-solo-concerto-waitlist-prerequisite
bun run verify:toolchain
bun run format:check
bun run lint
bun run build
bun run --cwd packages/frontend check:types
bun run test
bun run check:sql
```

## Delivery
Pending execution.

## Quality gate results
Pending execution.
