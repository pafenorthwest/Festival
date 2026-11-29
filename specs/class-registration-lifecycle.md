# Class registration lifecycle

## Rationale

Festival registration unfolds over several weeks. The previous Registered and Waitlist model left staff without a defined way to turn initial demand into a confirmed roster for scheduling. During that window, staff need to fill available capacity, manage offers that families have yet to act on, and remove students who are no longer participating.

Administrators can offer a waitlisted performer the chance to register and fill an opening once payment is verified. If a family is unresponsive, an administrator can return that entry to the waitlist, subject to the checkout lock, and offer the opening to another eligible family that is ready to register. Parents can withdraw their own students, and authorized administrators can withdraw students on their behalf. The resulting active, confirmed roster determines who is eligible for scheduling.

## States and transitions

Each registration has one owning parent, one primary performer, and one catalog class. It has one of four persisted states.

| State | Meaning |
| --- | --- |
| `waitlist` | The performer is queued for the class. The entry holds no capacity and cannot be purchased. |
| `available_for_registration` | An administrator has granted permission to purchase. The offer holds no capacity and remains open until paid, withdrawn, or reversed. |
| `registered` | Festival has verified full payment. The registration occupies class capacity and can be considered for scheduling. |
| `withdrawn` | The registration is closed. It remains in history and is excluded from active counts and schedules. |

```mermaid
stateDiagram-v2
    state "Waitlist" as Waitlist
    state "Available for registration" as Available
    state "Registered" as Registered
    state "Withdrawn" as Withdrawn
    [*] --> Waitlist: Eligible waitlist submission
    [*] --> Registered: Direct purchase with verified full payment
    Waitlist --> Available: Admin grants purchase permission
    Available --> Waitlist: Admin reverses offer, subject to checkout lock
    Available --> Registered: Verified full payment
    Waitlist --> Withdrawn: Owning parent or admin, subject to checkout lock
    Available --> Withdrawn: Owning parent or admin, subject to checkout lock
    Registered --> Withdrawn: Owning parent or admin
```

## Promotion and checkout

An authorized administrator can promote an individual waitlist entry when the class is full or the general registration window has closed. Class prerequisites still apply at purchase. The performer must meet them through a qualifying registration or an eligible purchase in the same checkout. Promotion preserves the original queue timestamp and sends no automatic notification. Reversing an offer returns that entry to its original queue priority.

A valid Shopify checkout blocks withdrawal of the associated unpaid registration and reversal of its purchase permission. Festival must serialize those actions with checkout creation and verified payment processing. A stale cart cannot create checkout after an offer is reversed, and a delayed payment event cannot reopen a withdrawn record. Festival records verified full payment as a transition to Registered exactly once. An abandoned or failed checkout leaves the registration in its existing state.

## Withdrawal and capacity

The owning parent or an authorized administrator can withdraw an active registration, subject to the checkout lock for unpaid entries. The interface asks for confirmation before submitting the withdrawal. Festival records the actor, timestamp, prior state, and resulting state. Retrying the same withdrawal does not change counts or create another transition record.

A withdrawn registration has no outgoing transitions. A performer who registers again for the same class must meet the normal eligibility rules and receive a new registration ID.

Each active registration contributes to exactly one state count. Withdrawing a waitlist entry or an available offer reduces only that state’s count. Withdrawing a registered entry reduces the registered count, releases occupied capacity, and recalculates class availability against the configured threshold. Configured capacity stays the same, and staff decide whether to promote another waitlist entry.

Withdrawal preserves payment history. Any refund is a separate manual action in Shopify. Withdrawing a prerequisite leaves already-completed dependent registrations in place. Future purchases must satisfy the prerequisites in effect at purchase.

## Scheduling

Festival exports eligible active, confirmed registrations for scheduling. Staff assign times and rooms from that roster, then validate assignments before publication. Withdrawn registrations remain visible as historical records in authorized registration views. Festival removes them from the effective schedule, including any published time and room, and retains assignment history for audit.

## Implementation phases

1. [Registration data foundation](class-registration/phase-1-registration-data.md)
2. [Checkout and payment integration](class-registration/phase-2-checkout-and-payment.md)
3. [Parent and administrator experiences](class-registration/phase-3-parent-and-admin.md)
4. [Registration reports and scheduling](class-registration/phase-4-reports-and-scheduling.md)
5. [Performance and defense in depth](class-registration/phase-5-performance.md)

Ensemble is a separate work item tracked in [#494](https://github.com/pafenorthwest/Festival/issues/494) and [#493](https://github.com/pafenorthwest/Festival/issues/493). It uses the shared registration identity and lifecycle and supplies roster and readiness information at checkout and scheduling.

## Release milestones

| Milestone | Deliverables |
| --- | --- |
| January 12, 2027 at noon Pacific | Phase 1 schema and lifecycle, Phase 2 checkout and payment integration, and Phase 3 parent and staff workflows. Verify the Pacific registration window and live full payment. Check that the catalog has active Solo prerequisites for the same festival, division, and exact age band before opening. Run Phase 5's smaller correctness tests and one 500-user burst before opening. The separate Ensemble work item is also targeted for this opening. |
| Registration reports | Phase 4 role-specific My Registrations and CSV exports ship while schedule assignments are still unavailable. Include Class time and Room and show **Not yet available** until publication. |
| Schedule publication | Phase 4 eligible roster export, staff CSV dry run, and explicit versioned publication. Published section start and room populate the same reports and CSV exports. |
| Post-launch hardening | Phase 5 full registration journey at 500 concurrent users, separate 1,000-request mixed burst, and measured tuning. Independent Shopify validation remains deferred for 2027. |
