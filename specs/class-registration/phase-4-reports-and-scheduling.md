# Phase 4 Registration reports and scheduling

Phase 4 has two delivery points. First, ship My Registrations and CSV exports with Class time and Room columns. Both show “Not yet available” before publication. Then, staff publish the schedule through a validated CSV import. Published section starts and rooms populate the same reports and CSV exports.

## What already works on main

At main commit eb64003, parents can view purchased classes and make permitted repertoire and accompanist edits. Festival stores class, room, and availability data. The scheduling setup and readiness work in PR #469 closed without merging. Role-specific reporting, the eligible roster export, assignment import, and schedule publication are Phase 4 work.

## My Registrations and CSV export

**Role switcher.** Use My Registrations as the shared destination. Show a role switcher for people with multiple roles. Provide a table for each role in the selected festival, with expandable registration details and existing authorized actions.

**Parent and staff visibility.** Parents see the applicable states for their authorized children. Collaborative Drafts are visible only to the owning parent in the parent view and its CSV. A joined parent can see their own child’s ensemble assignment through the saved member link. The owning parent retains the registration actions. Teachers and accompanists see their confirmed registrations and associated post-registration withdrawal history. Use the recorded student and staff relationships and enforce organization and festival scope for each row.

**Report fields.** Show Student, Division, Class, Status, Accompanist, Class time, and Room. Show when no accompanist is assigned. Before an assignment is published, show “Not yet available” for its time and room. After publication, show the section start in festival local time and the assigned room. Withdrawn records retain their history without an effective schedule assignment.

**CSV parity.** Download CSV exports the full authorized result for the selected role and festival, including rows beyond the current page. Use the same columns and availability values as the report. Quote fields correctly, protect cells from formula interpretation, and exclude private contact details and payment data.

## Staff scheduling handoff

**Export the eligible roster.** Provide a staff-only, festival-scoped roster CSV for scheduling outside Festival. Include active Registered entries with stable registration or ensemble IDs, class, division, configured age band, duration, performer and staff references, and recorded availability where present. Distinguish missing availability from saved availability. Export a ready ensemble as one performance with member links. Report admin-held ensembles separately. Keep birth dates and payment data out of the export.

**Dry-run the assignment import.** Staff run a documented CSV import keyed by the exported IDs and supplying the section start and room. Validate against the current roster, festival dates, and room records. Flag unknown or duplicate IDs, withdrawn or held entries, and invalid dates or rooms. A dry run reports errors without changing what participants see.

**Publish a version.** Staff publish explicitly after validation. Recheck current eligibility so a withdrawal or hold placed after export or dry run cannot enter the effective schedule. Keep drafts private, activate the new version in one operation, and retain the version actually published. A retry must not duplicate assignments. Publish corrections as a new version after revalidation, retaining the preceding version for audit.

**Read the published schedule.** My Registrations and its CSV use the effective published assignment. Entries without a published assignment still show “Not yet available.” A joined parent sees their own child’s ensemble time and room. A move between sections of the same catalog class changes the schedule assignment and preserves the registration, entitlement, and payment.

## Phase 4 acceptance

- Before publishing any assignments, verify that all report roles and CSV exports include time and room and show “Not yet available.” Test multi-role access, authorized rows, and CSV parity.
- Rehearse roster export, dry run, and explicit publication with Solo, Concerto, and ensemble entries. Include an invalid row, a withdrawal after export, and a repeated import.
- Verify that the published section start and room appear in the same views and CSVs. Publish a same-class section move and check that schedule history is retained and authorization and registration state are preserved.

## Implementation

[#495 Registration reports and schedule publication](https://github.com/pafenorthwest/Festival/issues/495)
