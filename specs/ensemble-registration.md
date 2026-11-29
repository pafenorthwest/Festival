# Ensemble registration

An ensemble is one class registration for a named performing group. One parent owns the registration and pays once for the group. Other performers join through their parent or guardian accounts. Verified full payment moves the registration to Registered.

## Registration and group data

**Common registration fields.** Use the organization, festival, catalog class, division, subclass, musical pieces, playing time, owning parent, stable registration ID, and primary performer. Ensemble appears alongside the other subclasses. Each Ensemble catalog class belongs to one division.

**Group size.** The administrator configures the minimum and maximum performer counts for each Ensemble class. The defaults are three and six. Count the primary performer and each additional student once, including when siblings share the same parent account.

**Group identity.** The owning parent selects the primary performer from their account. The Performing Group name identifies the performance. Each additional roster entry links a student to their parent or guardian account and shares the group’s repertoire and playing time.

## Start an ensemble registration

The parent selects their student, division, and teacher. Festival shows age-appropriate Ensemble classes in that division alongside the other subclasses.

**Create an ensemble.** Enter the musical pieces and playing time. On the final form, enter a Performing Group name or use the default. Generate the default from the primary performer’s name and the configured minimum group size, such as Ava Chen Trio for a minimum of three. Use Duo, Trio, Quartet, Quintet, or Sextet for sizes two through six.

**Share the code.** The final form issues a random six-digit code that works immediately, before checkout or payment. The owner shares it with other parents and can use it to add another child from their own account. Festival keeps the roster and its joins if checkout is unfinished so the owner can resume later.

**Join an ensemble.** Enter the code and select a student from the signed-in parent or guardian account. Festival finds the group within the festival and checks the selected student’s age against its class. Age is the sole performer eligibility check. The roster accepts each student once and enforces the configured maximum. Joining adds a member link to the existing group.

## Checkout and payment

The owner can add the group to the cart while gathering members. An ensemble below its minimum blocks checkout for the whole cart. Show “Checkout blocked” beside the checkout button and identify each incomplete ensemble on its cart line, with the current and required counts, for example “2 of 3 performers joined.” The server checks each ensemble’s current roster before starting Shopify checkout.

The owner can choose Remove from cart on an incomplete ensemble. Keep the saved group, its join code, and roster so the owner can return later. Recheck the remaining cart and let eligible classes proceed once all checkout blockers are cleared.

## Roster changes and scheduling

Only the owning parent can change the musical pieces, playing time, or group name. A parent or guardian can remove their own additional student. The owning parent or an authorized admin can remove any additional student. The primary performer remains tied to the registration. Use the class withdrawal workflow if the group withdraws.

While a valid Shopify checkout is open, block any removal that would leave the ensemble below its configured minimum. An authorized removal can proceed if the resulting roster still meets the minimum. Once checkout completes or is no longer valid, the ordinary removal permissions apply again. The server must serialize roster removals with checkout creation and payment processing so concurrent actions cannot bypass the minimum.

The admin report shows the class, group name, primary performer, roster, current count, configured minimum and maximum, registration status, and scheduling readiness. Include the owning parent’s email address and phone number for follow-up.

Only an authorized admin can place or clear a scheduling hold. If a paid ensemble falls below its minimum after a removal, it stays Registered and staff can review the roster and place a hold. The scheduler accepts a ready, paid ensemble as one performing group and uses the admin’s readiness decision.

## Acceptance criteria

- The code works as soon as it is issued. The owner and other parents can add age-eligible children before payment, and the roster survives unfinished checkout.
- The roster counts each student once and enforces the configured maximum. A mixed cart shows which ensemble blocks checkout and how many performers are needed. Reaching the minimum or removing that ensemble clears its blocker. Removing it leaves the saved group and roster intact.
- The owner pays once. Only the student’s parent or guardian, the owning parent, or an authorized admin can remove an additional performer.
- With a valid Shopify checkout, a removal leaving exactly the minimum succeeds and one leaving fewer is blocked. Once checkout completes or becomes invalid, an authorized removal can proceed below the minimum.
- A paid group below its minimum appears in the admin report with the owner’s contact details. Only admin action changes its scheduling readiness.

## Implementation sequence

Both phases target the January 12, 2027 registration opening.

1. **[Schema and data representation](https://github.com/pafenorthwest/Festival/issues/494).** Define the Ensemble class size settings and defaults, registration-linked group, stable group identity, join code, and roster relationships. Use the shared class registration identity with one owning parent and one primary performer.
2. **[Backend API and frontend](https://github.com/pafenorthwest/Festival/issues/493).** Implement create and join, roster changes and ownership checks, cart and checkout behavior, the admin readiness report, and the frontend flows. Apply the shared registration and payment lifecycle. Hand the ready registered ensemble to scheduling as one entry while retaining member visibility through authorized relationships.

## Related work

- [#483 Original Ensemble work item](https://github.com/pafenorthwest/Festival/issues/483)
- [#495 Schedule publication](https://github.com/pafenorthwest/Festival/issues/495) consumes the group’s scheduling entry.
