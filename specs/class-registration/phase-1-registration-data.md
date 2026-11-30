# Phase 1 Registration data foundation

Phase 1 establishes the data and rules that take a class from catalog creation to a confirmed roster for scheduling. It gives waitlisted and paid registrations a common identity and replaces Drop with Withdrawal.

## Catalog class and ownership

**Catalog class.** The class defines what a performer registers for in a festival, including its eligibility rules and capacity. Use its stable ID for registration and payment linkage. A schedule section is a timed cohort under that class.

**Collaborative subclass.** Persist a boolean Collaborative field on the organization’s class subtype record with a default of false, including existing subtypes. A class inherits the setting from its subtype. The server checks the setting when saving a Draft or changing its class. Reject clearing the setting while any class using that subtype has a Draft, including in another festival. Serialize clearing the setting with Draft saves and class changes. The setting does not change existing submitted registrations.

## Registration representation

**Registration identity.** Store a stable registration ID, organization, festival, catalog class, one primary performer, and one owning parent. The owning parent selects the primary performer from their account. For an individual performance, the primary performer is the student whose legal name identifies the performance. The ordinary persisted states are Waitlist, Available for registration, Registered, and Withdrawn. Draft is an additional state restricted to collaborative subclasses. Enforce one active registration per primary performer and class within the festival, including Draft. A new attempt after withdrawal gets a new ID.

**Registration details.** Store repertoire, teacher, and accompanist details with the registration so a complete waitlist submission can be saved before a checkout exists. Checkout and verified payment records link to the registration while keeping their own financial and audit history.

**Transition history.** Record the actor, timestamp, prior state, and new state. Preserve the original queue timestamp through promotion and reversal, and record when the offer was last made. Keep transition writes and active counts consistent under retries and concurrent requests. Only Registered entries occupy class capacity.

## Schema upgrade and legacy cutover

Ship a versioned schema migration script that upgrades the current deployed schema before the January 12 class-registration opening. There are no live festivals with class registration and no existing classes to carry forward. The migration creates the new structures and constraints without a class or registration backfill, legacy status conversion, or compatibility layer. Move class-registration reads and writes from the legacy `class_entitlements` and `festival_class_waitlist_entries` paths to the new registration model. Save registration metadata before checkout, independent of the legacy required `registration_metadata.checkout_intent_id` link. Preserve unrelated records and existing commerce links. Verify both the upgrade and a clean install against the canonical schema and schema snapshot.

Route class withdrawal through the new lifecycle for the owning parent and authorized administrators. Retire the legacy class Drop and Transfer actions and `DropTransferService` callers at cutover, including customer and admin mutation routes and their deployment routing entries. Preserve existing audit and payment records. Replace the legacy promotion path with the new unpaid purchase offer. Withdrawal removes the active registration from capacity and scheduling as applicable. It preserves financial history, sends no refund request, and triggers no automatic promotion.

When a performer enrolled in the wrong class, withdraw the original registration. An administrator issues the refund manually in Shopify. The family submits a new registration for the correct class under its normal eligibility rules and completes full payment. Verified full payment makes the new registration Registered.

## Handoff to checkout and scheduling

Phase 1 defines the registration link used by checkout and the transition rules for verified payment. Phase 2 connects live Shopify checkout creation and payment projection to those rules, including the lock on unpaid withdrawal and offer reversal while a valid checkout exists.

Hand scheduling stable IDs for eligible confirmed registrations. Scheduling can change the section assignment and its time, room, adjudicator, or cohort. The registration ID, class entitlement, payment, lifecycle state, and registration capacity count stay the same. For example, moving a performer from the 9 a.m. to the 11 a.m. Cello Solo ages 8–9 cohort under the same catalog class updates only the assignment. Moving the performer to a different catalog class follows the withdrawal and fresh registration workflow above. A separate scheduling specification can define assignment transitions and publication.

## Phase 1 exit criteria

Verify the schema upgrade and clean install, including the Collaborative default. Verify that the server rejects Draft creation for a class whose subclass has Collaborative disabled, and rejects disabling Collaborative while a Draft exists. Verify that an eligible Draft keeps its registration ID through waitlist submission or verified direct payment. Exercise complete waitlist submission without checkout, promotion and reversal, authorized withdrawal from each submitted active state, and fresh registration after withdrawal. Test duplicate prevention, concurrent transitions, retry safety, capacity accounting, and parent authorization. Confirm the legacy actions can no longer change a registration and the scheduling handoff preserves registration IDs across cohort changes.

## Implementation

[#490 Registration data foundation](https://github.com/pafenorthwest/Festival/issues/490)
