# Class registration lifecycle

## Rationale

Festival registration unfolds over several weeks. The previous Registered and Waitlist model left staff without a defined way to turn initial demand into a confirmed roster for scheduling. During that window, staff need to fill available capacity, manage offers that families have yet to act on, and remove students who are no longer participating.

Administrators can offer a waitlisted performer the chance to register and fill an opening once payment is verified. If a family is unresponsive, an administrator can return that entry to the waitlist, subject to the checkout lock, and offer the opening to another eligible family that is ready to register. Parents can withdraw their own students, and authorized administrators can withdraw students on their behalf. The resulting active, confirmed roster determines who is eligible for scheduling.

## States and transitions

Each registration has one owning parent, one primary performer, and one catalog class. The four ordinary states apply to every subclass. A registration may enter Draft only if its class belongs to a subclass with **Collaborative** enabled. Ensemble is the only subclass using Draft at launch. Other registration flows keep in-progress form data in the browser.

| State | Meaning |
| --- | --- |
| `draft` | An owning parent has saved an in-progress collaborative registration. It holds no capacity, queue position, purchase offer, or scheduling eligibility. |
| `waitlist` | The performer is queued for the class. The entry holds no capacity and cannot be purchased. |
| `available_for_registration` | An administrator has granted permission to purchase. The offer holds no capacity and remains open until paid, withdrawn, or reversed. |
| `registered` | Festival has verified full payment. The registration occupies class capacity and can be considered for scheduling. |
| `withdrawn` | The registration is closed. It remains in history and is excluded from active counts and schedules. |
| `discarded` | A Draft was discarded by the owning parent or through explicit admin cleanup. It is terminal, preserves its ID, checkout links, and history, and is excluded from active uniqueness, capacity, queue, offers, schedules, and normal family views. |

```mermaid
stateDiagram-v2
    state "Draft" as Draft
    state "Waitlist" as Waitlist
    state "Available for registration" as Available
    state "Registered" as Registered
    state "Withdrawn" as Withdrawn
    state "Discarded" as Discarded
    [*] --> Draft: Save collaborative registration
    Draft --> Waitlist: Eligible waitlist submission with no valid checkout
    Draft --> Registered: Direct purchase with verified full payment
    Draft --> Discarded: Owner or admin discards when no valid checkout exists
    Discarded --> [*]
    [*] --> Waitlist: Eligible waitlist submission without a draft
    [*] --> Registered: Verified direct payment without a draft
    Waitlist --> Available: Admin grants purchase permission
    Available --> Waitlist: Admin reverses offer, subject to checkout lock
    Available --> Registered: Verified full payment
    Waitlist --> Withdrawn: Owning parent or admin, subject to checkout lock
    Available --> Withdrawn: Owning parent or admin, subject to checkout lock
    Registered --> Withdrawn: Owning parent or admin
```

## Promotion and checkout

Draft checkout follows ordinary purchase rules and the collaborative subclass’s eligibility checks. Eligible waitlist submission and verified direct payment advance the saved Draft in place and preserve its registration ID. Discarding a Draft by the owning parent or through explicit admin cleanup moves it to the terminal Discarded state under the checkout lock, preserving its registration ID, checkout links, and transition history while excluding it from active uniqueness, capacity, queue, offers, scheduling, and normal family views. Starting over creates a new registration ID. Changing Collaborative does not automatically discard Drafts, and Drafts are not auto-expired for this release.

An authorized administrator can promote an individual waitlist entry when the class is full or the general registration window has closed. Class prerequisites still apply at purchase. The performer must meet them through a qualifying registration or an eligible purchase in the same checkout. Promotion preserves the original queue timestamp and sends no automatic notification. Reversing an offer returns that entry to its original queue priority.

A valid Shopify checkout blocks class correction, waitlist submission, and discard of its Draft (parent or admin cleanup), as well as withdrawal of the associated unpaid registration and reversal of its purchase permission. Festival takes the same registration lock for these actions, checkout creation, and verified payment processing. After a Draft class correction, revalidate the cart against the current class, price, and eligibility before starting checkout. A stale cart cannot create checkout or revive a Draft after it is discarded or submitted to the waitlist, or after an offer is reversed. A delayed payment event cannot confirm a Discarded Draft or reopen a Withdrawn record; any late payment against a Discarded Draft routes to staff review against the original record without confirming the registration. Festival records verified full payment as a transition to Registered exactly once. An abandoned or failed checkout leaves the registration in its existing state.

## Withdrawal and capacity

The owning parent or an authorized administrator can withdraw a submitted active registration, subject to the checkout lock for unpaid entries. The interface asks for confirmation before submitting the withdrawal. Festival records the actor, timestamp, prior state, and resulting state. Retrying the same withdrawal does not change counts or create another transition record.

A withdrawn registration has no outgoing transitions. A performer who registers again for the same class must meet the normal eligibility rules and receive a new registration ID.

Each submitted active registration contributes to exactly one state count. Withdrawing a waitlist entry or an available offer reduces only that state’s count. Withdrawing a registered entry reduces the registered count, releases occupied capacity, and recalculates class availability against the configured threshold. Configured capacity stays the same, and staff decide whether to promote another waitlist entry.

Withdrawal preserves payment history. Any refund is a separate manual action in Shopify. Withdrawing a prerequisite leaves already-completed dependent registrations in place. Future purchases must satisfy the prerequisites in effect at purchase.

## Scheduling

Festival exports eligible active, confirmed registrations for scheduling. Staff assign times and rooms from that roster, then validate assignments before publication. Withdrawn registrations remain visible as historical records in authorized registration views. Festival removes them from the effective schedule, including any published time and room, and retains assignment history for audit.

## Implementation phases

1. [Registration data foundation](class-registration/phase-1-registration-data.md) — **Merged** (`#490`, PR `#514`)
2. [Checkout and payment integration](class-registration/phase-2-checkout-and-payment.md) — **Merged** (`#491`, PR `#517`)
3. [Parent and administrator experiences](class-registration/phase-3-parent-and-admin.md) — **Merged** (`#492`, PR `#525`)
4. [Registration reports and scheduling](class-registration/phase-4-reports-and-scheduling.md) — **In progress** (`#495`: Phase 4a reports/CSV merged in PR `#528`; Phase 4b Solo/Concerto scheduling open in PR `#531`)
5. [Performance and defense in depth](class-registration/phase-5-performance.md) — **Open** (`#496`)

Ensemble is a separate open work item tracked in [#494](https://github.com/pafenorthwest/Festival/issues/494) and [#493](https://github.com/pafenorthwest/Festival/issues/493). It uses the shared registration identity and the Collaborative-gated Draft state and supplies roster information at checkout. Ensemble scheduling is an in-scope fast follow under [#495](https://github.com/pafenorthwest/Festival/issues/495), after the initial Solo and Concerto scheduling release. It does not block registration launch or the reports release.

## Release milestones

| Milestone | Deliverables |
| --- | --- |
| January 12, 2027 at noon Pacific | Phase 1 schema and lifecycle, Phase 2 checkout and payment integration, and Phase 3 parent and staff workflows. Verify the Pacific registration window and live full payment. Check that the catalog has active Solo prerequisites for the same festival, division, and exact age band before opening. Run Phase 5's smaller correctness tests and one 500-user burst before opening. The separate Ensemble work item is also targeted for this opening. |
| Registration reports | Phase 4 role-specific My Registrations and CSV exports ship while schedule assignments are still unavailable. Include Class time and Room and show **Not yet available** until publication. |
| Schedule publication | Phase 4 eligible roster export, staff CSV dry run, and explicit versioned publication for Solo and Concerto first, then Ensemble as a fast follow. Published section start and room populate the same reports and CSV exports. |
| Post-launch hardening | Phase 5 full registration journey at 500 concurrent users, separate 1,000-request mixed burst, and measured tuning. Independent Shopify validation remains deferred for 2027. |
