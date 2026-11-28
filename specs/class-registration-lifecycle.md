I recommend implementing these issues in **five phases**, starting with the registration domain and state machine, followed by the customer and administrative workflows, and finally reporting and performance validation.

The most important architectural decision is to establish a single authoritative registration lifecycle before implementing any new UI. Otherwise, we risk introducing inconsistent state handling across registration, waitlist management, checkout and scheduling.

## 2027 delivery checkpoints

- **Before Jan 12 class registration opens:** Deliver the core class lifecycle and waitlist workflows ([#479](https://github.com/pafenorthwest/Festival/issues/479), [#480](https://github.com/pafenorthwest/Festival/issues/480), [#481](https://github.com/pafenorthwest/Festival/issues/481)), cross-household ensemble registration ([#483](https://github.com/pafenorthwest/Festival/issues/483)), and a read-only registrar payment lookup ([#484](https://github.com/pafenorthwest/Festival/issues/484)). Verify the Pacific registration window ([#458](https://github.com/pafenorthwest/Festival/issues/458)), safe same-cart recovery ([#410](https://github.com/pafenorthwest/Festival/issues/410)), launch-relevant payment correctness ([#357](https://github.com/pafenorthwest/Festival/issues/357)), and a focused concurrency smoke test ([#30](https://github.com/pafenorthwest/Festival/issues/30)).
- **Before schedule publication:** Use [#485](https://github.com/pafenorthwest/Festival/issues/485) to export the eligible roster and validate and publish the one-off schedule. [#477](https://github.com/pafenorthwest/Festival/issues/477) and [#478](https://github.com/pafenorthwest/Festival/issues/478) own the teacher/accompanist and family views; their registration tables can ship without waiting for schedule data. A full scheduler or separate schedule portal is not required.

## **Implementation roadmap**

1

**Registration domain foundation**

\#479 (Backend), #246

State machine, persistence, transitions and capacity accounting

2

**Checkout and payment integration**

\#481 (Backend), #458, #410, #357

Purchase permissions, payment projection and recovery

3

**Parent and administrator experiences**

\#479 (Frontend), #480, #481 (Frontend), #340, #328, #483, #484

Waitlist submission, promotion, completion and withdrawal; ensemble registration and registrar payment lookup

4

**Registration reports and scheduling**

\#478, #477, #485

My Registrations, CSV exports and one-off schedule publication

5

**Performance and defense in depth**

\#30, #451, #247

Concurrency, scalability and additional checkout safeguards

## **Phase 1 — Registration domain foundation**

**Issues:** [#479](https://github.com/pafenorthwest/Festival/issues/479?utm_source=chatgpt.com) (backend), [#246](https://github.com/pafenorthwest/Festival/issues/246?utm_source=chatgpt.com)

Implement the authoritative registration domain independently of the frontend.

- Database schema and migration of existing registrations and waitlist entries.
- Four-state registration lifecycle and permitted transitions.
- Registration metadata persistence.
- Customer and administrator authorization.
- State-aware capacity accounting.
- Withdrawal service and transition audit history.
- Idempotency and transactional concurrency controls.

**Exit criteria:** Every permitted and prohibited state transition is covered by automated tests. Registration counts remain accurate after any sequence of transitions, including concurrent requests.

#479–#481 own implementation of the lifecycle. #246 records the coordination and purchase-permission model; it is not a competing lifecycle specification.

## **Phase 2 — Checkout and payment integration**

**Issues:** [#481](https://github.com/pafenorthwest/Festival/issues/481?utm_source=chatgpt.com) (backend), [#458](https://github.com/pafenorthwest/Festival/issues/458), [#410](https://github.com/pafenorthwest/Festival/issues/410?utm_source=chatgpt.com), [#357](https://github.com/pafenorthwest/Festival/issues/357?utm_source=chatgpt.com)

| Order | Work                                                            |
| ----- | --------------------------------------------------------------- |
| 1     | Implement purchase authorization for Available for registration |
| 2     | Integrate capacity and registration deadline overrides          |
| 3     | Enforce class prerequisites                                     |
| 4     | Integrate verified payment with registration state transitions  |
| 5     | Protect against withdrawal during valid checkout                |
| 6     | Restore the same verified Shopify cart when it is safe to resume |
| 7     | Validate payment reconciliation and replay behavior             |
| 8     | Verify the Jan 12 opening and the closing boundary in Pacific time (#458) |

**Exit criteria:** The entire registration lifecycle can be exercised through backend APIs, including Shopify payment, without relying on the new frontend.

This is the highest-risk phase because it crosses the transactional boundary between Festival and Shopify. Multi-line replacement-cart recovery (#260) is not required for Jan 12.

## **Phase 3 — Parent and administrator experiences**

These issues can be developed substantially in parallel once the backend contracts are stable.

| Issue                                                                               | Deliverable                                              |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------- |
| [#479](https://github.com/pafenorthwest/Festival/issues/479?utm_source=chatgpt.com) | Unified paid and waitlist registration experience        |
| [#480](https://github.com/pafenorthwest/Festival/issues/480?utm_source=chatgpt.com) | Admin waitlist management, promotion and withdrawal      |
| [#481](https://github.com/pafenorthwest/Festival/issues/481?utm_source=chatgpt.com) | Parent completion of available registrations             |
| [#340](https://github.com/pafenorthwest/Festival/issues/340?utm_source=chatgpt.com) | Actionable registration and checkout validation messages |
| [#328](https://github.com/pafenorthwest/Festival/issues/328?utm_source=chatgpt.com) | Repertoire consistency and state-aware editing           |
| [#483](https://github.com/pafenorthwest/Festival/issues/483) | Cross-household ensemble registration with one shared repertoire and visible roster progress |
| [#484](https://github.com/pafenorthwest/Festival/issues/484) | Read-only registrar lookup of Festival registration and Shopify payment evidence |

For #483, each guardian registers only their own performer through the normal eligibility, waitlist and payment flow. An incomplete roster (for example, **3 of 4 registered**) stays out of scheduling until every declared member is confirmed or the registrar approves a valid revised roster with all members confirmed. The hold does not cancel or refund registrations.

For #484, the registrar can distinguish verified payment pending registration from an abandoned or unresolved checkout without changing either record. Refunds remain manual in Shopify and separate from Festival withdrawal.

**Exit criteria:** A parent can join a waitlist, an administrator can promote the registration, the parent can complete payment, and either authorized party can subsequently withdraw the registration.

Before the Jan 12 release, verify the ensemble join across two households and the registrar’s paid-but-not-registered lookup.

## **Phase 4 — Registration reports and scheduling**

**Issues:** [#478](https://github.com/pafenorthwest/Festival/issues/478?utm_source=chatgpt.com), [#477](https://github.com/pafenorthwest/Festival/issues/477?utm_source=chatgpt.com), [#485](https://github.com/pafenorthwest/Festival/issues/485)

I would begin the UI design work for #478 and #477 during Phase 1, but implement the final views after the registration lifecycle is stable.

| Order | Deliverable                                                          |
| ----- | -------------------------------------------------------------------- |
| 1     | Agree on a shared My Registrations target layout                     |
| 2     | Build the shared registration query and table components             |
| 3     | Implement parent view with all four states and permitted actions     |
| 4     | Implement teacher and accompanist views                              |
| 5     | Implement shared CSV export                                          |
| 6     | Export the confirmed eligible roster; include one entry per complete ensemble and report unresolved groups separately (#485) |
| 7     | Staff build the schedule outside Festival; dry-run the assignment import against the current eligible roster before publishing (#485) |
| 8     | Show published class times and rooms in #477 and #478; keep drafts private and withdrawn entries out of active schedules |

**Exit criteria:** Every authorized audience has an accurate view of its registrations, and withdrawn registrations never appear in active schedules.

Release the registration views without waiting for #485. The published time and room fields depend on #485, not on a full scheduling workspace or #38.

## **Phase 5 — Performance and defense in depth**

**Issues:** [#30](https://github.com/pafenorthwest/Festival/issues/30?utm_source=chatgpt.com), [#451](https://github.com/pafenorthwest/Festival/issues/451?utm_source=chatgpt.com), [#247](https://github.com/pafenorthwest/Festival/issues/247?utm_source=chatgpt.com)

Validate the completed registration lifecycle against the existing 500-concurrent-user performance target.

Performance testing should include simultaneous waitlist submissions, administrative promotions, withdrawals, mixed-class checkouts, payment reconciliation and capacity cache invalidation.

Concurrency correctness tests belong in Phases 1 and 2, with a focused #30 smoke test before Jan 12. The wider performance work (#30, #451) and additional Shopify defense in depth (#247) are follow-ups, not launch gates.

## Release boundaries

| Checkpoint | What ships |
| --- | --- |
| Jan 12 registration opening | Core lifecycle and waitlist workflows, ensemble registration (#483), and registrar payment lookup (#484). |
| Registration reports | Parent, teacher and accompanist views and CSV exports (#477, #478); no dependency on a published schedule. |
| Schedule publication | One-off eligible roster export and validated schedule import (#485), with published time and room visible in #477 and #478. |

Run the applicable regression checks at each checkpoint. Do not wait for deferred recovery, performance or full scheduling features to ship these releases.
