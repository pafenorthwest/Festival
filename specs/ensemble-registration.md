# Ensemble registration

An ensemble is one class registration for a named performing group. One parent owns the registration and pays once for the group. Other performers join through their parent or guardian accounts. Verified full payment moves the registration to Registered.

## Registration and group data

**Common registration fields.** Use the organization, festival, catalog class, division, subclass, musical pieces, playing time, owning parent, stable registration ID, and primary performer. Ensemble appears alongside the other subclasses. Each Ensemble catalog class belongs to one division.

**Group size.** The administrator configures the minimum and maximum performer counts for each Ensemble class. The defaults are three and six. Count the primary performer and each additional student once, including when siblings share the same parent account.

**Group identity.** The owning parent selects the primary performer from their account. The Performing Group name identifies the performance. Each additional roster entry links a student to their parent or guardian account and shares the group’s repertoire and playing time.

## Oldest performer rule

The age of the oldest performer on the current roster, including the primary performer, determines the ensemble’s class bracket. Use the existing age snapshot for each performer as of January 1 of the festival year. Do not store birthdates or use the primary performer’s age as a separate source of truth.

The oldest performer must fall within the selected class’s configured age band. Younger performers may be below that band’s lower bound but must meet any independently applicable festival or division age limits. The primary performer does not have to be the oldest.

## Start an ensemble registration

The parent selects their student, division, and teacher. Festival shows Ensemble classes in that division alongside the other subclasses. The owner selects a provisional Ensemble class based on the expected oldest performer; do not filter Ensemble classes by the primary performer’s age alone.

**Create an ensemble.** Enter the musical pieces and playing time. On the final form, enter a Performing Group name or use the default. Generate the default from the primary performer’s name and the configured minimum group size, such as Ava Chen Trio for a minimum of three. Use Duo, Trio, Quartet, Quintet, or Sextet for sizes two through six.

**Share the code.** The final form issues a random six-digit code that works immediately, before checkout or payment. The owner shares it with other parents and can use it to add another child from their own account. Festival keeps the roster and its joins if checkout is unfinished so the owner can resume later.

**Join an ensemble.** Enter the code and select a student from the signed-in parent or guardian account. Festival finds the group within the festival and checks any independently applicable age limits. Do not reject an otherwise eligible draft join solely because the student is younger than the selected band or changes the ensemble’s bracket. The roster accepts each student once and enforces the configured maximum. Joining adds a member link to the existing group.

**Correct a draft’s class.** Recalculate the applicable bracket after each roster change. If the provisional class no longer matches, show the matching class or explain that none is available. Block checkout until the owner confirms an eligible class and the new class’s size limits, price, and availability are revalidated. Preserve the group, code, roster, and repertoire. Do not silently move a waitlist entry or offer, an active checkout, or a paid registration to a different class. Route these exceptions to the registrar.

## Checkout and payment

The owner can add the group to the cart while gathering members. An ensemble below its minimum blocks checkout for the whole cart. Show “Checkout blocked” beside the checkout button and identify each incomplete ensemble on its cart line, with the current and required counts, for example “2 of 3 performers joined.” Show an age-bracket mismatch and its next action on the affected cart line. The server checks both group size and age-bracket eligibility against the current roster before starting Shopify checkout.

The owner can choose Remove from cart on a blocked ensemble. Keep the saved group, its join code, and roster so the owner can return later. Recheck the remaining cart and let eligible classes proceed once all checkout blockers are cleared.

## Roster changes and scheduling

Only the owning parent can change the musical pieces, playing time, or group name. A parent or guardian can remove their own additional student. The owning parent or an authorized admin can remove any additional student. The primary performer remains tied to the registration. Use the class withdrawal workflow if the group withdraws.

While a valid Shopify checkout is open, block any roster change that would put the ensemble below its configured minimum or invalidate the selected age band. An authorized removal can proceed if both still pass. Once checkout completes or is no longer valid, the ordinary removal permissions apply again. The server must serialize roster changes with checkout creation and payment processing so concurrent actions cannot bypass either check.

The admin report shows the class, group name, primary performer, roster, current count, configured minimum and maximum, registration status, and scheduling readiness. Include the owning parent’s email address and phone number for follow-up.

Only an authorized admin can place or clear a scheduling hold. If a paid ensemble falls below its minimum after a removal, it stays Registered and staff can review the roster and place a hold. If a roster change makes the paid group’s class age band invalid, keep the paid registration intact and flag it for registrar review before scheduling. Do not automatically reclassify, charge, or refund the group. The scheduler accepts a ready, paid ensemble as one performing group and uses the admin’s readiness decision.

## Acceptance criteria

- The code works as soon as it is issued. The owner and other parents can add children who meet independently applicable age limits before payment, and the roster survives unfinished checkout.
- The roster counts each student once and enforces the configured maximum. A mixed cart shows which ensemble blocks checkout and how many performers are needed. Reaching the minimum clears the size blocker; a separate age-band blocker remains until resolved. Removing the line clears that ensemble’s cart blockers. Removing it leaves the saved group and roster intact.
- The owner pays once. Only the student’s parent or guardian, the owning parent, or an authorized admin can remove an additional performer.
- A 12-year-old primary and partners aged 13 and 15 can enter SE.14–18 together with one owner payment, subject to independently applicable age limits.
- If the 15-year-old joins a draft in SE.8–13, keep the roster but block checkout until the owner confirms an eligible class and its size, price, and availability checks pass. Recalculate the bracket if the oldest performer leaves before checkout.
- With valid Shopify checkout, an otherwise authorized removal leaving exactly the minimum succeeds if the age band still matches. Block changes that would put the group below minimum or invalidate the age band. Once checkout completes or becomes invalid, ordinary removal permissions resume.
- If the oldest performer leaves after payment and the class no longer matches, the group stays Registered in its original class and staff see the mismatch before scheduling. No automatic move, charge, or refund.
- A paid group below its minimum appears in the admin report with the owner’s contact details. Only admin action changes its scheduling readiness.

## Implementation sequence

Both phases target the January 12, 2027 registration opening.

1. **[Schema and data representation](https://github.com/pafenorthwest/Festival/issues/494).** Define the Ensemble class size settings and defaults, registration-linked group, stable group identity, join code, and roster relationships. Use the shared class registration identity with one owning parent and one primary performer, and reuse the existing festival-age snapshots for roster members.
2. **[Backend API and frontend](https://github.com/pafenorthwest/Festival/issues/493).** Implement create and join, roster changes and ownership checks, cart and checkout behavior, the admin readiness report, and the frontend flows. Apply the shared registration and payment lifecycle. Hand the ready registered ensemble to scheduling as one entry while retaining member visibility through authorized relationships.

## Related work

- [#483 Original Ensemble work item](https://github.com/pafenorthwest/Festival/issues/483)
- [#495 Schedule publication](https://github.com/pafenorthwest/Festival/issues/495) consumes the group’s scheduling entry.
