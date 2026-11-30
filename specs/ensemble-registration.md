# Ensemble registration

An ensemble is one class registration for a named performing group. One parent owns the registration and pays once for the group. Other performers join through their parent or guardian accounts. Verified full payment moves the registration to Registered.

## Registration and group data

**Common registration fields.** Use the organization, festival, catalog class, division, subclass, musical pieces, playing time, teacher, accompanist, owning parent, and primary performer. Use the shared teacher and accompanist fields and state-specific edit permissions from [the class registration lifecycle](https://github.com/pafenorthwest/Festival/pull/482). Ensemble appears alongside the other subclasses. Each Ensemble catalog class belongs to one division.

**Draft and registration identity.** When the owner saves the group, create the shared registration in Draft and link the group ID, join code, and roster to it. The server allows Draft only when the selected class’s subclass has the persisted Collaborative checkbox enabled in the festival admin’s Class subtypes builder. Ensemble is the only launch use case. Other registration types keep the in-progress form in the browser until waitlist submission or verified payment.

**Group size.** The administrator configures the minimum and maximum performer counts for each Ensemble class. The defaults are three and six. Count the primary performer and each additional student once, including when siblings share the same parent account.

**Group identity.** The owning parent selects the primary performer from their account. The Performing Group name identifies the performance. Each additional roster entry links a student to their parent or guardian account and shares the group’s repertoire and playing time.

## Oldest performer rule

The age of the oldest performer on the current roster, including the primary performer, determines the ensemble’s class bracket. Use each performer’s existing age snapshot based on the configured festival-year cutoff. Handling expired age snapshots is outside the scope of this specification. Do not store birthdates or use the primary performer’s age as a separate source of truth.

The oldest performer must fall within the selected class’s configured age band. Younger performers may be below that band’s lower bound but must meet any independently applicable festival or division age limits. The primary performer does not have to be the oldest.

## Start an ensemble registration

The parent selects their student, division, and teacher. Festival shows Ensemble classes in that division alongside the other subclasses. The owner selects a provisional Ensemble class based on the expected oldest performer; do not filter Ensemble classes by the primary performer’s age alone.

**Create an ensemble.** Enter the musical pieces and playing time. On the final form, enter a Performing Group name or use the default. Generate the default from the primary performer’s name and the configured minimum group size, such as Ava Chen Trio for a minimum of three. Use Duo, Trio, Quartet, Quintet, or Sextet for sizes two through six. For other minimums, use the primary performer’s name followed by Ensemble.

**Share the code.** Saving the Draft from the final form issues a random six-digit code that works immediately. Active codes are unique within each organization and festival. Rate-limit join attempts. Code rotation is outside v1 scope. The owner can share the code with other parents and use it to add another child from their own account. Keep the code and roster if checkout is unfinished so the owner can resume later. Joins stay open on the waitlist and after a purchase offer. Pause joins while a valid Shopify checkout is open. After payment, joins resume until registration closes. Withdrawal or discarding a draft closes its code immediately.

**Join an ensemble.** Enter the code and select a student from the signed-in parent or guardian account. Festival finds the group within the current organization and festival and checks any independently applicable age limits. Accept an otherwise eligible join to a draft, waitlist entry, or offer even if it changes the ensemble’s bracket. Reject a paid join that would change the ensemble’s applicable bracket or leave the group outside its registered class’s age band. The roster accepts each student once and enforces the configured maximum. Joining adds a member link to the existing group.

**Household visibility.** In the join flow and roster view, a joining household sees the group name, total roster count, and its own children’s entries. Keep other households’ student names, parent contact information, and payment information private.

**Correct a class mismatch.** Recalculate the applicable bracket after each roster change. If the draft’s selected class no longer matches, show eligible catalog classes or explain that none is available. The owner selects and confirms a specific class with Collaborative enabled on its subclass. Ambiguous class choices are handled through catalog administration. Keep checkout blocked until the new class’s size limits, price, and availability pass validation. Preserve the registration ID, group, code, roster, and repertoire. If a roster change makes a waitlist entry or offer ineligible for its class, retain the entry or offer and its class, and block checkout pending registrar review.

## Waitlist, checkout, and payment

Eligible waitlist submission advances the Draft to Waitlist. Direct checkout carries the Draft’s registration ID through the cart and Shopify checkout. Verified full payment advances the existing Draft or purchase offer to Registered. These transitions and any purchase offer preserve the original registration ID. A valid Shopify checkout blocks waitlist submission and discard of the Draft under the shared lifecycle.

The owner can add the group to the cart while gathering members. An ensemble below its minimum blocks checkout for the whole cart. Show “Checkout blocked” beside the checkout button and identify each incomplete ensemble on its cart line, with the current and required counts, for example “2 of 3 performers joined.” Show an age-bracket mismatch and its next action on the affected cart line. The server checks both group size and age-bracket eligibility against the current roster before starting Shopify checkout.

The owner can choose Remove from cart on a blocked ensemble. Keep the saved group, its join code, and roster so the owner can return later. Recheck the remaining cart and let eligible classes proceed once all checkout blockers are cleared.

The owner can discard a Draft and start over when there is no valid checkout. Clear the Draft and its cart line, deactivate its code, and end its roster memberships. Once the registration is waitlisted, offered, or registered, use the class withdrawal workflow to close the group and preserve registration and payment history.

## Roster changes and scheduling

Only the owning parent can change the musical pieces, playing time, or group name. Apply the shared teacher and accompanist edit permissions to the owning parent. A parent or guardian can remove their own additional student. The owning parent or an authorized admin can remove any additional student. The primary performer remains tied to the group.

While a valid Shopify checkout is open, pause all joins and keep the selected class fixed. An authorized removal can proceed if the ensemble still meets its minimum and selected age band. Once checkout completes or is no longer valid, the applicable join and removal rules resume. The server must serialize roster changes with checkout creation and payment processing so concurrent actions cannot bypass these checks.

The admin report shows the class, group name, primary performer, roster, current count, configured minimum and maximum, registration status, and scheduling readiness. Include the owning parent’s email address and phone number for follow-up.

Only an authorized admin can place or clear a manual scheduling hold. A paid ensemble that falls below its minimum or outside its class age band stays Registered in its original class. Show the roster blocker to staff and flag age-band mismatches for registrar review. Do not automatically reclassify, charge, or refund the group.

Roster export, assignment import, and publication each check the current roster and exclude ensembles below their minimum or outside their class age band. Scheduling eligibility returns when the roster qualifies again, subject to any manual hold. Only an authorized admin can clear a manual hold. Schedule each eligible paid ensemble as one performing group.

## Acceptance criteria

- The server creates a Draft only for a class with Collaborative enabled on its subclass. The registration keeps its ID through a Draft class correction, eligible waitlist submission, any purchase offer, and verified full payment for either a direct purchase or an offer.
- The code works as soon as it is issued and the roster survives unfinished checkout. A valid checkout blocks Draft waitlist submission and discard. An allowed discard clears the Draft’s cart line and closes its code.
- Codes are unique per organization and festival while active, and join attempts are rate-limited. A joining household sees the group name, total count, and its own children. Paid joins remain open until registration closes, while withdrawal closes the code immediately.
- The roster counts each student once and enforces the configured maximum. A mixed cart shows which ensemble blocks checkout and how many performers are needed. Reaching the minimum clears the size blocker; a separate age-band blocker remains until resolved. Removing the line clears that ensemble’s cart blockers. Removing it leaves the saved group and roster intact.
- The owner pays once. Only the student’s parent or guardian, the owning parent, or an authorized admin can remove an additional performer.
- A 12-year-old primary and partners aged 13 and 15 can enter SE.14–18 together with one owner payment, subject to independently applicable age limits.
- If the 15-year-old joins a draft in SE.8–13, keep the roster but block checkout until the owner confirms an eligible class and its size, price, and availability checks pass. Recalculate the bracket if the oldest performer leaves before checkout.
- A bracket-changing join to a waitlisted or offered group preserves the entry or offer and blocks checkout pending registrar review. Reject a paid join that would change the bracket or leave the group outside its registered class’s age band.
- A valid Shopify checkout pauses all joins. An otherwise authorized removal leaving exactly the minimum succeeds if the age band still matches. Once checkout completes or becomes invalid, the applicable join and removal rules resume.
- If the oldest performer leaves after payment and the class no longer matches, the group stays Registered in its original class and staff see the mismatch before scheduling. No automatic move, charge, or refund.
- A paid group below its minimum or outside its class age band appears in the admin report with the owner’s contact details and is excluded from export, assignment import, and publication. Restoring roster eligibility clears the automatic blocker. An active manual hold still prevents scheduling until an authorized admin clears it.
- The shared teacher and accompanist rules apply. A class minimum outside two through six defaults to the primary performer’s name followed by Ensemble.

## Implementation sequence

Both phases target the January 12, 2027 registration opening.

1. **[Schema and data representation](https://github.com/pafenorthwest/Festival/issues/494).** Define the Ensemble class size settings and defaults, and link the stable group identity, join code, and roster to the shared registration from Draft onward. Reuse the persisted Collaborative flag and Draft state from the shared lifecycle. Use one owning parent and one primary performer, and reuse the existing festival-age snapshots for roster members.
2. **[Backend API and frontend](https://github.com/pafenorthwest/Festival/issues/493).** Implement create and join, roster changes and ownership checks, cart and checkout behavior, the admin readiness report, and the frontend flows. Apply the shared registration and payment lifecycle. Hand the ready registered ensemble to scheduling as one entry while retaining member visibility through authorized relationships.

## Related work

- [#483 Original Ensemble work item](https://github.com/pafenorthwest/Festival/issues/483)
- [#495 Schedule publication](https://github.com/pafenorthwest/Festival/issues/495) consumes the group’s scheduling entry.
