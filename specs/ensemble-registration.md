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

**Share the code.** Saving the Draft from the final form issues a random six-digit code that works immediately. Active codes are unique within each organization and festival. Rate-limit join attempts. Code rotation is outside v1 scope. The owner can share the code with other parents and use it to add another child from their own account. Keep the code and roster if checkout is unfinished so the owner can resume later. Joins stay open on the waitlist and after a purchase offer. Pause joins while a valid Shopify checkout is open. Verified full payment, withdrawal, or discard closes the join code immediately.

**Join an ensemble.** Enter the code and select a student from the signed-in parent or guardian account. Festival finds the group within the current organization and festival and checks any independently applicable age limits. Accept an otherwise eligible join to a draft, waitlist entry, or offer even if it changes the ensemble’s bracket. The roster accepts each student once and enforces the configured maximum. Joining adds a member link to the existing group.

**Household visibility.** In the join flow and roster view, a joining household sees the group name, total roster count, and its own children’s entries. The default group name includes the primary performer’s name. Tell the owner that other households will see the group name and let the owner enter or edit a custom name. Keep other households’ roster entries, parent contact information, and payment information private.

**Correct a class mismatch.** Recalculate the applicable bracket after each roster change. If the draft’s selected class no longer matches, show eligible catalog classes or explain that none is available. The owner selects and confirms a specific class with Collaborative enabled on its subclass. Ambiguous class choices are handled through catalog administration. Keep checkout blocked until the new class’s size limits, price, and availability pass validation. Preserve the registration ID, group, code, roster, and repertoire. If a roster change makes a waitlisted or offered group fall below the class minimum or outside its age band, keep its original class and queue position or offer and block checkout. Restoring an eligible roster clears the blocker. The owner can also withdraw and start a new Draft.

## Waitlist, checkout, and payment

A Draft can enter the waitlist only if its roster meets the class minimum and its oldest performer fits the selected class’s age band. The server checks both against the current roster when the owner submits. An eligible submission advances the Draft to Waitlist and establishes its queue position. Direct checkout carries the Draft’s registration ID through the cart and Shopify checkout. Verified full payment advances the existing Draft or purchase offer to Registered. These transitions and any purchase offer preserve the original registration ID. A valid Shopify checkout blocks waitlist submission and discard of the Draft under the shared lifecycle.

The owner can add the group to the cart while gathering members. An ensemble below its minimum blocks checkout for the whole cart. Show “Checkout blocked” beside the checkout button and identify each incomplete ensemble on its cart line, with the current and required counts, for example “2 of 3 performers joined.” Show an age-bracket mismatch and its next action on the affected cart line. The server checks both group size and age-bracket eligibility against the current roster before starting Shopify checkout.

The owner can choose Remove from cart on a blocked ensemble. Keep the saved group, its join code, and roster so the owner can return later. Recheck the remaining cart and let eligible classes proceed once all checkout blockers are cleared.

The owning parent can discard a Draft, and an authorized festival admin can explicitly discard an abandoned Draft blocking a Collaborative change or class subtype reassignment under the shared lifecycle. Both paths use the registration lock and are blocked while checkout is valid or payment is unresolved. Move the registration to terminal Discarded, remove its cart line, deactivate its code, and end active roster memberships without deleting their history. Retain the original registration ID, checkout links, and transition history. Starting over creates a fresh registration ID and code. Route any late payment to staff review against the discarded record without confirming it. Once the registration is waitlisted, offered, or registered, use the class withdrawal workflow to close the group and preserve its roster, registration, and payment history.

## Roster changes

Only the owning parent can change the musical pieces, playing time, or group name. Apply the shared teacher and accompanist edit permissions to the owning parent. Before payment, a parent or guardian can remove their own additional student, and the owning parent or an authorized admin can remove any additional student, subject to the checkout rules. Once Registered, the roster is fixed for every role. To change membership after payment, withdraw the group and start a new Draft with a new registration ID and join code. Use the shared manual Shopify refund process if a refund is due. The primary performer remains tied to the group.

While a valid Shopify checkout is open, pause all joins and keep the selected class fixed. An authorized removal can proceed if the ensemble still meets its minimum and selected age band. Resume the unpaid join and removal rules only after Festival verifies that checkout ended without payment. Keep checkout restrictions in place while the outcome is unresolved, and freeze all membership changes while a paid order awaits confirmation or staff review. The server uses the same registration lock for roster changes, Draft class correction, checkout creation, and verified payment processing. If class correction wins the lock, refresh any stale cart line and validate the corrected class and current price before creating checkout.

The admin report shows the class, group name, primary performer, roster, current count, configured minimum and maximum, and registration status. Include the owning parent’s email address and phone number for follow-up.

Ensemble scheduling reuses the [Phase 4 scheduling workflow](class-registration/phase-4-reports-and-scheduling.md) as an in-scope fast follow under [#495](https://github.com/pafenorthwest/Festival/issues/495), after Solo and Concerto. It is not a January 12 Ensemble registration dependency.

## Acceptance criteria

- The server creates a Draft only for a class with Collaborative enabled on its subclass. The registration keeps its ID through a Draft class correction, eligible waitlist submission, any purchase offer, and verified full payment for either a direct purchase or an offer.
- The code works as soon as it is issued and the roster survives unfinished checkout. A valid checkout blocks Draft waitlist submission. Valid checkout or unresolved payment blocks either discard path. An authorized discard removes the cart line, closes the code and active roster memberships, and retains the terminal registration and checkout history. A stale cart cannot revive it.
- Codes are unique per organization and festival while active, and join attempts are rate-limited. A joining household sees the group name, total count, and its own children. The owner can replace the default group name before sharing the code. Verified full payment, withdrawal, and discard each close the code.
- The roster counts each student once and enforces the configured maximum. A mixed cart shows which ensemble blocks checkout and how many performers are needed. Reaching the minimum clears the size blocker; a separate age-band blocker remains until resolved. Removing the line clears that ensemble’s cart blockers. Removing it leaves the saved group and roster intact.
- The owner pays once per registration. Before payment, only the student’s parent or guardian, the owning parent, or an authorized admin can remove an additional performer, subject to the checkout rules.
- A 12-year-old primary and partners aged 13 and 15 can enter SE.14–18 together with one owner payment, subject to independently applicable age limits.
- If the 15-year-old joins a draft in SE.8–13, keep the roster but block checkout until the owner confirms an eligible class and its size, price, and availability checks pass. Recalculate the bracket if the oldest performer leaves before checkout.
- An initial waitlist submission below the minimum or outside the selected age band leaves the group in Draft with no queue position. A roster change that makes an existing waitlist entry or offer ineligible preserves its class and queue position or offer, and blocks checkout. Checkout can proceed once the group roster meets the class requirements again and the usual purchase checks pass. The owner can withdraw and start over instead.
- A valid Shopify checkout pauses all joins. An otherwise authorized removal leaving exactly the minimum succeeds if the age band still matches. Unpaid roster changes resume only after Festival verifies that checkout ended without payment.
- A Draft class correction racing checkout creation either leaves checkout on the previously validated class or refreshes the cart and uses the corrected class and its validated price. A stale cart cannot purchase the previous class after correction.
- The transition to Registered from verified full payment closes the code and freezes all roster additions and removals in the same operation. Changing membership requires withdrawal and a new Draft with its own ID and code.
- The shared teacher and accompanist rules apply. A class minimum outside two through six defaults to the primary performer’s name followed by Ensemble.

## Implementation sequence

Both phases target the January 12, 2027 registration opening.

1. **[Schema and data representation](https://github.com/pafenorthwest/Festival/issues/494).** Define the Ensemble class size settings and defaults, and link the stable group identity, join code, and roster to the shared registration from Draft onward. Reuse the persisted Collaborative flag and Draft state from the shared lifecycle. Use one owning parent and one primary performer, and reuse the existing festival-age snapshots for roster members.
2. **[Backend API and frontend](https://github.com/pafenorthwest/Festival/issues/493).** Implement create and join, roster changes and ownership checks, cart and checkout behavior, the admin roster report, and the frontend flows. Apply the shared registration and payment lifecycle.

## Related work

- [#483 Original Ensemble work item](https://github.com/pafenorthwest/Festival/issues/483)
