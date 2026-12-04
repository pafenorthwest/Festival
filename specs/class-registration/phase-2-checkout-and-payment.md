# Phase 2 Checkout and payment integration

> **Status:** Implemented (`#491` closed via merged PR `#517`; `#357` closed via PR `#523`; `#458` closed via PR `#508`; `#410` remains open for live Shopify dev-store verification after automated verification and expired-cart blocker hardening merged in PR `#524`).

Phase 2 connects Shopify checkout to the shared registration lifecycle. Festival decides which registrations can be purchased and uses verified Shopify payment to confirm registrations and update capacity.

## What already works on main

Baseline reviewed at main commit eb64003.

**Ordinary checkout.** The server checks ownership, class eligibility, trusted pricing, capacity, and the registration window. An existing qualifying registration or a qualifying purchase in the same cart can satisfy a prerequisite.

**Checkout continuation.** PR #413 shipped same-cart recovery and verified the unpaid Solo recovery flow live. Festival verifies the owner and live Shopify status before resuming the original cart. An open checkout uses its own deadline, independent of the general registration window.

**Payment validation.** Festival verifies full payment and matches order lines to the checkout before writing legacy class entitlements with duplicate protection. Failed validation stops confirmation for the entire order. Pending, authorized, partial, and uncertain payments stay unresolved against the original checkout or order. The recovery view shows verified amounts received and due when available, and shows “Payment received — confirming registration” while full payment awaits routine confirmation.

**Safe retry after rejection.** The browser already retires the checkout key for an explicit pre-dispatch rejection and keeps the cart items.

## What Phase 2 changes

**Promoted purchase permission.** Carry the existing Available for registration ID through the cart, checkout, and payment. Revalidate on add-to-cart and when checkout starts. Allow a promoted line to bypass class capacity and the general registration window while enforcing prerequisites. Keep ordinary rules for other lines in the same cart. Block purchase of Waitlist, Discarded, and Withdrawn entries.

**Draft actions, withdrawal, and offer reversal.** Use the same registration lock for Draft class correction, Draft waitlist submission, Draft discard (parent or admin cleanup), unpaid withdrawal, offer reversal, checkout creation, and payment confirmation. A valid Shopify checkout or unresolved payment blocks these registration changes. If class correction happens first, refresh and revalidate any stale cart line against the corrected class and current price before checkout. If waitlist submission, discard, withdrawal, or reversal happens first, the stale cart cannot purchase that entry or revive a Discarded Draft.

**Registration confirmation.** Carry the saved collaborative Draft ID through the cart and checkout. On verified full payment, move the existing Draft or promoted record to Registered, or create the registration for an ordinary direct purchase. Record payment links and update capacity once, including when Shopify events repeat or arrive out of order. Discarded and Withdrawn remain terminal; route any late or delayed payment against a Discarded Draft to staff review against the original record without confirming the registration.

**Whole-order staff review.** If any line in a fully paid class order fails verification, mark the entire order for staff review. Today some failures are recorded as rejected. Preserve the payment evidence and hold reason. Keep every registration and capacity count unchanged while the order is held. Refunds are a separate manual action in Shopify.

**Ensemble checkout integration.** Use the separate Ensemble work item for roster management. Apply its mixed-cart blocker, Remove from cart action, and roster checks during a valid Shopify checkout. Verified payment closes the join code and locks roster membership.

## What to verify before January 12

**Closing boundary.** Start a valid checkout before general registration closes, then resume and pay after closing while it remains valid. Verify that payment confirms the registrations and that a new ordinary checkout is blocked after closing. Keep the checkout’s existing independent deadline.

**Live full payment and automated partial payment.** Verify live full payment and registration confirmation in the Shopify development store. Automated tests cover partial-to-full payment against the original order, paid orders awaiting confirmation, and duplicate or out-of-order events. A live partial-payment fixture is not a launch requirement.

**Coverage for the Phase 2 changes.** Exercise direct and promoted lines in the same cart, including a same-cart prerequisite. Verify a promoted-only purchase can open checkout after general closing. Verify promoted-entry same-cart recovery, checkout and withdrawal races, zero confirmations for a paid order with a mismatched line, and ensemble checks. Verify that direct payment confirms a collaborative Draft under its original registration ID, including after checkout recovery and retried payment events. Race Draft class correction against checkout creation and verify that checkout uses only the validated class and price. Verify that a stale cart cannot revive a Discarded Draft and that a late or delayed payment against a Discarded Draft routes to staff review against the original record without confirming the registration. Local expiry, a missing cart or webhook, and a provider outage alone are insufficient evidence to clear an unresolved checkout.

**Stranded families and duplicate checkout.** Reproduce the separate-festival cart release and expired attached checkout cases from #357 against main. Fix any remaining path that can strand a family or allow duplicate checkout, and add regression coverage. Multi-line replacement-cart recovery remains deferred under #260.

## Independent registration window fix

Issue #458 tracks the admin save error and can ship independently. Before launch, verify the configured opening on January 12 and closing on February 16 in Pacific time through initial save, edit, reload, and checkout eligibility. In an out-of-zone browser, verify January 12 noon Pacific persists as `2027-01-12T20:00:00Z` and February 16 at 11:59 p.m. Pacific persists as `2027-02-17T07:59:00Z`.

## Related work

- [#491 Checkout and payment integration](https://github.com/pafenorthwest/Festival/issues/491) — closed via PR `#517`
- [#410 Same-cart recovery and remaining acceptance](https://github.com/pafenorthwest/Festival/issues/410) — open (automated verification and expired-cart blocker hardening merged in PR `#524`; live Shopify dev-store verification remaining)
- [#357 Checkout recovery follow-ups](https://github.com/pafenorthwest/Festival/issues/357) — closed via PR `#523`
- [#458 Pacific registration window](https://github.com/pafenorthwest/Festival/issues/458) — closed via PR `#508`
