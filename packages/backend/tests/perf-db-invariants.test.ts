import { describe, expect, it } from "bun:test";
import {
	type DbInvariantSnapshot,
	evaluateDbInvariants,
	INVARIANT_SQL_QUERIES,
} from "../scripts/perf-db-invariants.js";

function emptySnapshot(): DbInvariantSnapshot {
	return {
		duplicateActiveEntitlements: [],
		duplicateActiveWaitlistEntries: [],
		orphanWaitlistEvents: [],
		confirmedAboveCapacity: [],
	};
}

describe("perf-db-invariants", () => {
	it("passes with no violations or warnings on a clean snapshot", () => {
		const result = evaluateDbInvariants(emptySnapshot());
		expect(result.ok).toBe(true);
		expect(result.violations).toEqual([]);
		expect(result.warnings).toEqual([]);
	});

	it("fails on duplicate active entitlements", () => {
		const result = evaluateDbInvariants({
			...emptySnapshot(),
			duplicateActiveEntitlements: [
				{
					organization_id: "org-1",
					festival_class_id: "class-1",
					child_id: "child-1",
					duplicate_count: 2,
				},
			],
		});
		expect(result.ok).toBe(false);
		expect(result.violations).toHaveLength(1);
		expect(result.violations[0]).toContain("class-1");
		expect(result.violations[0]).toContain("child-1");
		expect(result.violations[0]).toContain("count=2");
	});

	it("fails on duplicate active waitlist entries", () => {
		const result = evaluateDbInvariants({
			...emptySnapshot(),
			duplicateActiveWaitlistEntries: [
				{
					organization_id: "org-1",
					festival_class_id: "class-2",
					child_id: "child-2",
					duplicate_count: 3,
				},
			],
		});
		expect(result.ok).toBe(false);
		expect(result.violations).toHaveLength(1);
		expect(result.violations[0]).toContain("Duplicate active waitlist entry");
		expect(result.violations[0]).toContain("count=3");
	});

	it("fails on orphan waitlist events", () => {
		const result = evaluateDbInvariants({
			...emptySnapshot(),
			orphanWaitlistEvents: [
				{
					event_id: "42",
					waitlist_entry_id: "00000000-0000-0000-0000-000000000001",
				},
			],
		});
		expect(result.ok).toBe(false);
		expect(result.violations).toHaveLength(1);
		expect(result.violations[0]).toContain("Orphan waitlist event");
		expect(result.violations[0]).toContain("42");
	});

	it("warns without failing on soft-capacity over-allocation", () => {
		const result = evaluateDbInvariants({
			...emptySnapshot(),
			confirmedAboveCapacity: [
				{
					festival_class_id: "class-3",
					capacity: 10,
					confirmed_count: 12,
				},
			],
		});
		expect(result.ok).toBe(true);
		expect(result.violations).toEqual([]);
		expect(result.warnings).toHaveLength(1);
		expect(result.warnings[0]).toContain("Soft-capacity");
		expect(result.warnings[0]).toContain("12");
		expect(result.warnings[0]).toContain("10");
	});

	it("parameterizes all invariant SQL queries by $1 on the orgs schema", () => {
		for (const query of Object.values(INVARIANT_SQL_QUERIES)) {
			expect(query).toContain("orgs.");
			expect(query).toContain("$1");
		}
		expect(INVARIANT_SQL_QUERIES.duplicateActiveEntitlements).toContain(
			"orgs.class_entitlements",
		);
		expect(INVARIANT_SQL_QUERIES.duplicateActiveWaitlistEntries).toContain(
			"orgs.festival_class_waitlist_entries",
		);
		expect(INVARIANT_SQL_QUERIES.orphanWaitlistEvents).toContain(
			"orgs.festival_class_waitlist_events",
		);
		expect(INVARIANT_SQL_QUERIES.orphanWaitlistEvents).toContain(
			"w.id = e.waitlist_entry_id",
		);
		expect(INVARIANT_SQL_QUERIES.orphanWaitlistEvents).toContain(
			"w.organization_id = e.organization_id",
		);
		expect(INVARIANT_SQL_QUERIES.orphanWaitlistEvents).toContain(
			"w.festival_class_id = e.festival_class_id",
		);
		expect(INVARIANT_SQL_QUERIES.orphanWaitlistEvents).toContain(
			"w.parent_customer_id = e.parent_customer_id",
		);
		expect(INVARIANT_SQL_QUERIES.orphanWaitlistEvents).toContain(
			"w.child_id = e.child_id",
		);
		expect(INVARIANT_SQL_QUERIES.confirmedAboveCapacity).toContain(
			"orgs.festival_class_configurations",
		);
	});
});
