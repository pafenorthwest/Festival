/**
 * Post-run database invariant SQL queries and pure evaluator for release
 * benchmark verification.
 *
 * Queries are parameterized by `$1` (`organization_id`) against the `orgs`
 * schema. Soft-capacity over-allocation is reported as a warning rather than
 * a hard failure per `goals/capacity-allocation-policy/goals.v0.md`.
 */

export const INVARIANT_SQL_QUERIES = {
	duplicateActiveEntitlements: `
		SELECT organization_id, festival_class_id, child_id, COUNT(*)::int AS duplicate_count
		FROM orgs.class_entitlements
		WHERE organization_id = $1
			AND status IN ('confirmed', 'waitlisted')
		GROUP BY organization_id, festival_class_id, child_id
		HAVING COUNT(*) > 1
	`.trim(),

	duplicateActiveWaitlistEntries: `
		SELECT organization_id, festival_class_id, child_id, COUNT(*)::int AS duplicate_count
		FROM orgs.festival_class_waitlist_entries
		WHERE organization_id = $1
			AND status = 'active'
		GROUP BY organization_id, festival_class_id, child_id
		HAVING COUNT(*) > 1
	`.trim(),

	orphanWaitlistEvents: `
		SELECT e.id::text AS event_id, e.waitlist_entry_id::text AS waitlist_entry_id
		FROM orgs.festival_class_waitlist_events e
		LEFT JOIN orgs.festival_class_waitlist_entries w
			ON w.id = e.waitlist_entry_id
			AND w.organization_id = e.organization_id
			AND w.festival_class_id = e.festival_class_id
			AND w.parent_customer_id = e.parent_customer_id
			AND w.child_id = e.child_id
		WHERE e.organization_id = $1
			AND w.id IS NULL
	`.trim(),

	confirmedAboveCapacity: `
		SELECT
			c.id AS festival_class_id,
			c.capacity::int AS capacity,
			COUNT(e.id)::int AS confirmed_count
		FROM orgs.festival_class_configurations c
		JOIN orgs.class_entitlements e
			ON e.organization_id = c.organization_id
			AND e.festival_class_id = c.id
			AND e.status = 'confirmed'
		WHERE c.organization_id = $1
		GROUP BY c.id, c.capacity
		HAVING COUNT(e.id) > c.capacity
	`.trim(),

	duplicateActiveRegistrations: `
		SELECT organization_id, festival_id, festival_class_id, child_id, COUNT(*)::int AS duplicate_count
		FROM orgs.class_registrations
		WHERE organization_id = $1
			AND state IN ('draft', 'waitlist', 'available_for_registration', 'registered')
		GROUP BY organization_id, festival_id, festival_class_id, child_id
		HAVING COUNT(*) > 1
	`.trim(),

	registeredAboveCapacity: `
		SELECT
			c.id AS festival_class_id,
			c.capacity::int AS capacity,
			COUNT(r.id)::int AS registered_count
		FROM orgs.festival_class_configurations c
		JOIN orgs.class_registrations r
			ON r.organization_id = c.organization_id
			AND r.festival_class_id = c.id
			AND r.state = 'registered'
		WHERE c.organization_id = $1
		GROUP BY c.id, c.capacity
		HAVING COUNT(r.id) > c.capacity
	`.trim(),
} as const;

export interface DuplicatePairRow {
	organization_id: string;
	festival_class_id: string;
	child_id: string;
	duplicate_count: number;
}

export interface OrphanWaitlistEventRow {
	event_id: string;
	waitlist_entry_id: string;
}

export interface ConfirmedAboveCapacityRow {
	festival_class_id: string;
	capacity: number;
	confirmed_count: number;
}

export interface DuplicateRegistrationRow {
	organization_id: string;
	festival_id: string;
	festival_class_id: string;
	child_id: string;
	duplicate_count: number;
}

export interface RegisteredAboveCapacityRow {
	festival_class_id: string;
	capacity: number;
	registered_count: number;
}

export interface DbInvariantSnapshot {
	duplicateActiveEntitlements: readonly DuplicatePairRow[];
	duplicateActiveWaitlistEntries: readonly DuplicatePairRow[];
	orphanWaitlistEvents: readonly OrphanWaitlistEventRow[];
	confirmedAboveCapacity: readonly ConfirmedAboveCapacityRow[];
	duplicateActiveRegistrations?: readonly DuplicateRegistrationRow[];
	registeredAboveCapacity?: readonly RegisteredAboveCapacityRow[];
}

export interface DbInvariantResult {
	ok: boolean;
	violations: string[];
	warnings: string[];
}

export function evaluateDbInvariants(
	snapshot: DbInvariantSnapshot,
): DbInvariantResult {
	const violations: string[] = [];
	const warnings: string[] = [];

	for (const row of snapshot.duplicateActiveEntitlements) {
		violations.push(
			`Duplicate active entitlement for org=${row.organization_id} class=${row.festival_class_id} child=${row.child_id} (count=${row.duplicate_count})`,
		);
	}

	for (const row of snapshot.duplicateActiveWaitlistEntries) {
		violations.push(
			`Duplicate active waitlist entry for org=${row.organization_id} class=${row.festival_class_id} child=${row.child_id} (count=${row.duplicate_count})`,
		);
	}

	for (const row of snapshot.orphanWaitlistEvents) {
		violations.push(
			`Orphan waitlist event id=${row.event_id} references missing waitlist_entry_id=${row.waitlist_entry_id}`,
		);
	}

	for (const row of snapshot.confirmedAboveCapacity) {
		warnings.push(
			`Soft-capacity over-allocation on class=${row.festival_class_id}: confirmed=${row.confirmed_count} exceeds capacity=${row.capacity}`,
		);
	}

	for (const row of snapshot.duplicateActiveRegistrations ?? []) {
		violations.push(
			`Duplicate active registration for org=${row.organization_id} festival=${row.festival_id} class=${row.festival_class_id} child=${row.child_id} (count=${row.duplicate_count})`,
		);
	}

	for (const row of snapshot.registeredAboveCapacity ?? []) {
		warnings.push(
			`Soft-capacity over-allocation on class=${row.festival_class_id}: registered=${row.registered_count} exceeds capacity=${row.capacity}`,
		);
	}

	return {
		ok: violations.length === 0,
		violations,
		warnings,
	};
}
