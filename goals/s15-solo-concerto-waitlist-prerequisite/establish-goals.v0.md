# Establish Goals
- Task name: s15-solo-concerto-waitlist-prerequisite
- Iteration: v0
- State: locked

## Status
Goals locked for Post-v0.4.0 (Dec Hardening, Serial, depends on `S14`: Solo Waitlist Unlocks Concerto Waitlist & Prerequisite Guards).

## Request
Allow an active Solo waitlist entry (matching division and age range) to unlock joining the Concerto waitlist whether Concerto is open or full while keeping Concerto checkout blocked until Solo is confirmed, surface explicit waitlist eligibility in the frontend without transient `"Waitlist"` flashes, enforce prerequisite checks in `WaitlistService.joinWaitlist`, guard `DropTransferService` promotion against unconfirmed prerequisites, preserve Ensemble isolation, update `specs/festival_registration_ui_spec.md`, and align the three `waitlist-ensemble-capacity-scenarios.test.ts` suites.

## Blocking ambiguity
None.

## Assumptions
- `S14` (`v0.4.0` release cutover and `packages/backend/src/domains/class-checkout/**` layout) is merged to `main` before `S15` executes.
- Waitlist entries remain separate from Shopify cart and checkout; an active Solo waitlist entry never authorizes Concerto cart addition or checkout.
- Solo waitlist withdrawal cascade (automatically withdrawing a dependent Concerto waitlist entry when Solo waitlist is withdrawn) is explicitly postponed as unlikely for this festival year.

## Goals
1. Unlock joining a dependent class waitlist (Concerto) when the child has an active prerequisite waitlist entry (Solo) in the matching division and age range — even when the dependent class has open capacity (`availability === "open"`) — while keeping Concerto cart addition and checkout blocked (`MISSING_PREREQUISITE`) until the Solo prerequisite is confirmed.
2. Surface explicit waitlist eligibility to the frontend (`useClassOptionEligibility` and registration page UI) so `"Join Waitlist"` renders cleanly for Concerto when Solo is waitlisted (both when Concerto is open and when Concerto is full) and eliminate the transient `"Waitlist"` status flash before server eligibility resolves.
3. Enforce the `requiredSubtypeId` prerequisite check in `WaitlistService.joinWaitlist` so joining a dependent class's waitlist requires either a confirmed prerequisite entitlement or an active prerequisite waitlist entry in the matching division and age range.
4. Guard `DropTransferService` (`promoteRegistration` and `promoteTopWaitlisted`) against promoting a dependent class waitlist entry (Concerto) while its required prerequisite (Solo) is not yet confirmed.
5. Preserve independent Ensemble registration and waitlist behavior across all Solo/Concerto capacity states, document the waitlisted-prerequisite waitlist rule in `specs/festival_registration_ui_spec.md`, and update the `waitlist-ensemble-capacity-scenarios.test.ts` suites across `common`, `backend`, and `frontend` to assert the fixed behavior.

## Non-goals
- Solo waitlist withdrawal cascade or automatic Concerto waitlist withdrawal when a Solo waitlist entry is withdrawn (explicitly postponed as unlikely for this festival year).
- Automatic waitlist promotion when capacity opens or when a prerequisite is confirmed.
- Allowing Concerto cart addition or Shopify checkout purchase on the basis of an active Solo waitlist entry (waitlist remains separate from Shopify checkout).

## Success criteria
- [G1] Shared eligibility logic unlocks Concerto waitlist eligibility when an active matching-division and matching-age-range Solo waitlist entry exists (for both `availability === "open"` and `availability === "full"` Concerto classes) while continuing to block Concerto cart/checkout with `MISSING_PREREQUISITE` until Solo is confirmed.
- [G2] Frontend registration UI (`useClassOptionEligibility` and registration page components) renders `"Join Waitlist"` cleanly for Concerto whenever Solo is waitlisted (Concerto open or full) and shows no transient `"Waitlist"` status flash before server eligibility resolves.
- [G3] `WaitlistService.joinWaitlist` rejects joining a dependent class waitlist when neither a confirmed prerequisite entitlement nor an active matching-division and matching-age-range prerequisite waitlist entry exists, and succeeds when either condition is satisfied.
- [G4] `DropTransferService` (`promoteRegistration` and `promoteTopWaitlisted`) blocks promotion of a dependent class waitlist entry (Concerto) whenever its required prerequisite (Solo) is not yet confirmed, and permits promotion once the prerequisite is confirmed.
- [G5] Ensemble registration and waitlist remain completely isolated from Solo/Concerto capacity and waitlist states, `specs/festival_registration_ui_spec.md` documents the waitlisted-prerequisite waitlist rule, and `waitlist-ensemble-capacity-scenarios.test.ts` in `packages/common`, `packages/backend`, and `packages/frontend` all pass asserting the fixed behavior.

## Next action
Execute `tasks/s15-solo-concerto-waitlist-prerequisite/spec.md` on a dedicated branch (`fix/s15-solo-concerto-waitlist-prerequisite`) after `S14` is marked `DONE`.
