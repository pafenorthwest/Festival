# Phase 3 Parent and administrator experiences

> **Status:** Implemented (`#492` closed via merged PR `#525`).

For January 12, extend the existing registration and account screens so parents can join the waitlist, complete an offer, or withdraw. Use one class registration screen for staff actions and a read-only lookup for designated registrars. Phase 4 delivers the reporting layout, CSV exports, and published schedule fields. Ensemble remains a separate work item.

## What already works on main

Baseline reviewed at main commit eb64003.

**Parent tools.** The paid registration flow collects performance details. Waitlist signup and withdrawal use a shorter form. My Registrations shows purchased classes and supports permitted repertoire and accompanist edits. Class options explain some blockers. Repertoire supports catalog suggestions and manual entry, but linked title and composer can still be saved with conflicting text.

**Staff tools.** Festival Classes has a read-only waitlist roster for each class. Checkout Recovery provides customer search and checkout evidence alongside separate recovery actions. Neither surface presents the new lifecycle across registration and payment.

## Parent registration and account changes

**Join and edit the waitlist.** Reuse the paid registration pages, fields, and applicable validation. Save the completed form through Join waitlist without starting Shopify checkout. Carry entered details across if a class fills mid-flow. Parents may edit teacher, accompanist, and repertoire while waitlisted. Keep the registration ID, performer, class, and original queue timestamp fixed.

**Complete an offer.** List the parent’s Available for registration entries for the current festival on Register. Complete registration reopens the saved details with performer and class fixed. Reuse the same registration when the parent adds it to the cart.

**Show status and actions.** Extend the existing My Registrations view at launch to show the applicable states for the parent’s authorized children. Only the owning parent sees a collaborative Draft here and can resume or discard it, subject to the checkout lock. Offer the applicable edit and withdrawal actions and link offered registrations to completion in the correct festival. Withdrawn records are read-only history, and Discarded Drafts are excluded from normal family views. Preserve existing paid-registration edit rules.

**Explain blockers and honor repertoire links.** Show all applicable blockers together beside class selection and Add to cart, with accessible, persistent reasons and retry guidance. Update each reason as selections, repertoire, cart contents, or server eligibility change. A qualifying prerequisite must match the performer, festival, division, and exact configured age band, and be confirmed or in the active cart. Name the matching class and how to add it. If none exists, direct the family to the organizer. Preserve manual entry. Save canonical title and composer for catalog-linked works across waitlist submission, checkout, and metadata edits without rewriting historical snapshots. Changing either linked field switches the work to manual entry and preserves the parent’s text.

## Administrator and registrar changes

**Configure collaborative subclasses.** Add a **Collaborative** checkbox to the festival admin panel’s **Class subtypes** builder. It defaults to unchecked for new subtypes. Save it on create and edit, and reload the persisted value when the form is reopened. A subtype reused in another festival keeps its saved setting. Enable it for Ensemble at launch. Changing the setting never automatically discards Drafts, and Drafts are not auto-expired for this release. If active Drafts block clearing Collaborative or reassigning a catalog class off a Collaborative subtype, show the blocking Drafts and allow authorized festival admins to explicitly discard abandoned Drafts, including in closed festivals they are authorized to manage, recording the actor and reason. Apply the same checkout lock as parent discard and block cleanup while a checkout is valid or payment is unresolved.

**Manage offers and withdrawals in one place.** Expand the waitlist entry point in Festival Classes into one class-filtered registration screen. Show current counts for Waitlist, Available for registration, and Registered, with Withdrawn history shown separately. Sort waitlist entries by original submission time. Show the last offer time and deduplicated contact details for parents with outstanding offers so staff can follow up manually.

**Apply the same lifecycle to staff actions.** Authorized admins can grant and reverse offers on submitted unpaid entries, or withdraw any submitted active registration, including a paid one. Reversal retains the original queue position. For parents and staff, Withdraw opens a confirmation and confirming submits one request. Show an actionable explanation when a valid checkout blocks unpaid withdrawal or offer reversal. Refunds are handled manually in Shopify.

**Provide a read-only registrar lookup.** Designated registrars can search by parent email or performer within their authorized organization and festival. Reuse customer search and checkout evidence where applicable. Show Festival registration state separately from Shopify payment evidence, with its verification time and a safe order or checkout reference, including `draft` and `discarded` records when linked to checkout or payment evidence for troubleshooting stuck Ensemble checkouts or late payments. Distinguish no linked order observed, unresolved checkout, verified payment awaiting registration, completed registration, and withdrawn history. Label stale or unverifiable evidence.

**Keep recovery permissions separate.** Registrar access grants lookup only. Checkout recovery actions require their existing permissions. Provide a short staff runbook for mismatched records, unresolved checkouts, and correlating a manual Shopify refund (shipped in [`docs/class-registration-registrar-runbook.md`](../../docs/class-registration-registrar-runbook.md)).

## January 12 acceptance

- Run waitlist submission, a metadata edit that preserves queue position, staff promotion, parent checkout, and withdrawal. Verify the ordinary states and their actions in My Registrations. Verify the Collaborative checkbox round-trips on create and edit. Verify the owning parent can resume or discard an Ensemble Draft, that Discarded Drafts do not appear in My Registrations, and that ordinary registration flows offer no saved draft.
- Verify offer reversal, explicit admin cleanup of blocking Drafts (recording actor and reason, including in a closed festival the admin manages), and both parent and admin withdrawal behavior when a valid checkout is open or payment is unresolved. Exercise paid withdrawal from the same staff screen.
- Check persistent blocker explanations and round-trip both catalog-linked and manual repertoire across the shared form.
- Verify that a designated registrar can find a verified paid order awaiting registration without changing either record. Test parent, organization, and festival boundaries, including a parent whose only purchase was a direct class checkout.

## Implementation

[#492 Parent, administrator and registrar experiences](https://github.com/pafenorthwest/Festival/issues/492)
