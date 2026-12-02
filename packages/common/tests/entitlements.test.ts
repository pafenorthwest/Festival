import { describe, expect, it } from "bun:test";
import {
	addCalendarDays,
	assertValidEntitlementDurationDays,
	assertValidEntitlementGrantSnapshotInput,
	calendarDateInTimezone,
	calendarDaysUntil,
	deriveEntitlementDates,
	deriveEntitlementLifecycle,
	getMembershipDivisionSelectionError,
	getMembershipDivisionSelectionInstructions,
	INITIAL_TEACHER_MEMBERSHIP_DURATION_DAYS,
	isClassEntitlementStatus,
	isEntitlementClass,
	MAX_ENTITLEMENT_DURATION_DAYS,
	normalizeVerifiedShopifyIdentityEmail,
	TEACHER_MEMBERSHIP_RENEWAL_WINDOW_DAYS,
	validateMembershipDivisionSelection,
} from "../src/entitlements.js";

describe("Membership division selection", () => {
	it.each([
		{
			policy: "exactly_one",
			instructions: "Select one division.",
			errorsByCount: [
				"Select one division.",
				null,
				"You can select only one division. Deselect the extra divisions.",
				"You can select only one division. Deselect the extra divisions.",
			],
		},
		{
			policy: "one_to_two",
			instructions: "Select one or two divisions.",
			errorsByCount: [
				"Select at least one division.",
				null,
				null,
				"You can select at most two divisions. Deselect the extra divisions.",
			],
		},
		{
			policy: "one_to_all",
			instructions:
				"Select at least one division. You may select multiple divisions.",
			errorsByCount: ["Select at least one division.", null, null, null],
		},
	] as const)("provides policy instructions and validates $policy", ({
		policy,
		instructions,
		errorsByCount,
	}) => {
		const divisions = ["piano", "strings", "winds"];
		expect(getMembershipDivisionSelectionInstructions(policy)).toBe(
			instructions,
		);
		for (const [count, error] of errorsByCount.entries()) {
			const selected = divisions.slice(0, count);
			expect(
				getMembershipDivisionSelectionError(policy, selected, divisions.length),
			).toBe(error);
			const validate = () =>
				validateMembershipDivisionSelection(policy, selected, divisions.length);
			if (error) expect(validate).toThrow(error);
			else expect(validate).not.toThrow();
		}
		expect(
			getMembershipDivisionSelectionError(policy, ["piano", "piano"], 3),
		).toBe("Each membership division may be selected only once.");
	});

	it("limits the unrestricted policy to the active division count", () => {
		expect(
			getMembershipDivisionSelectionError("one_to_all", ["piano", "winds"], 1),
		).toBe("Select only the divisions currently available.");
	});
});

describe("Teacher Membership entitlement contracts", () => {
	it("allows the bounded accompanist entitlement class without changing grant rules", () => {
		expect(isEntitlementClass("accompanist_membership")).toBe(true);
	});
	it("accepts bounded positive integer durations", () => {
		expect(
			assertValidEntitlementDurationDays(
				INITIAL_TEACHER_MEMBERSHIP_DURATION_DAYS,
			),
		).toBe(365);
		expect(
			assertValidEntitlementDurationDays(MAX_ENTITLEMENT_DURATION_DAYS),
		).toBe(MAX_ENTITLEMENT_DURATION_DAYS);
		for (const invalid of [0, -1, 1.5, MAX_ENTITLEMENT_DURATION_DAYS + 1]) {
			expect(() => assertValidEntitlementDurationDays(invalid)).toThrow(
				"positive integer",
			);
		}
	});

	it("derives local paid dates and exclusive calendar-day end dates", () => {
		expect(
			deriveEntitlementDates({
				fullyPaidAtIso: "2026-08-15T06:30:00.000Z",
				organizationTimezone: "America/Los_Angeles",
				durationDays: 365,
			}),
		).toEqual({ startsOn: "2026-08-14", endsOn: "2027-08-14" });
		expect(addCalendarDays("2026-08-14", 365)).toBe("2027-08-14");
	});

	it("stays deterministic across daylight-saving boundaries", () => {
		expect(
			deriveEntitlementDates({
				fullyPaidAtIso: "2026-03-08T07:30:00.000Z",
				organizationTimezone: "America/Los_Angeles",
				durationDays: 1,
			}),
		).toEqual({ startsOn: "2026-03-07", endsOn: "2026-03-08" });
		expect(
			calendarDateInTimezone("2026-11-01T08:30:00.000Z", "America/Los_Angeles"),
		).toBe("2026-11-01");
	});

	it("derives lifecycle state without persisting a state transition", () => {
		const entitlement = { startsOn: "2026-08-14", endsOn: "2027-08-14" };
		expect(deriveEntitlementLifecycle(entitlement, "2026-08-13")).toBe(
			"scheduled",
		);
		expect(deriveEntitlementLifecycle(entitlement, "2026-08-14")).toBe(
			"active",
		);
		expect(deriveEntitlementLifecycle(entitlement, "2027-08-14")).toBe(
			"expired",
		);
		expect(
			deriveEntitlementLifecycle(
				{ ...entitlement, revokedAtIso: "2026-09-01T00:00:00Z" },
				"2026-08-14",
			),
		).toBe("revoked");
		expect(
			deriveEntitlementLifecycle(
				{ ...entitlement, supersededOn: "2027-08-01" },
				"2027-07-31",
			),
		).toBe("active");
		expect(
			deriveEntitlementLifecycle(
				{ ...entitlement, supersededOn: "2027-08-01" },
				"2027-08-01",
			),
		).toBe("superseded");
	});

	it("calculates calendar days remaining against the 30-day renewal window", () => {
		expect(TEACHER_MEMBERSHIP_RENEWAL_WINDOW_DAYS).toBe(30);
		expect(calendarDaysUntil("2027-07-14", "2027-08-14")).toBe(31);
		expect(calendarDaysUntil("2027-07-15", "2027-08-14")).toBe(30);
		expect(calendarDaysUntil("2027-08-13", "2027-08-14")).toBe(1);
		expect(calendarDaysUntil("2027-08-14", "2027-08-14")).toBe(0);
	});

	it("rejects invalid dates, timestamps, and timezones explicitly", () => {
		expect(() => addCalendarDays("2026-02-30", 1)).toThrow("invalid");
		expect(() => calendarDateInTimezone("not-an-instant", "UTC")).toThrow(
			"fully-paid timestamp",
		);
		expect(() =>
			calendarDateInTimezone("2026-08-15T06:30:00", "America/Los_Angeles"),
		).toThrow("explicit numeric UTC offset");
		expect(calendarDateInTimezone("2026-08-14T23:30:00-07:00", "UTC")).toBe(
			"2026-08-15",
		);
		expect(() => calendarDateInTimezone("2026-01-01T00:00:00Z", "")).toThrow(
			"valid IANA timezone",
		);
		expect(() =>
			calendarDateInTimezone("2026-01-01T00:00:00Z", "Pacific/Nowhere"),
		).toThrow("valid IANA timezone");
	});

	it("rejects malformed immutable grant contracts", () => {
		const valid = {
			organizationId: "org-1",
			customerId: "customer-1",
			entitlementClass: "teacher_membership" as const,
			offeringId: "offering-1",
			durationDays: 365,
			divisionId: "division-1",
			divisionNameSnapshot: "High Strings",
			paidAmount: "75.00",
			paidCurrencyCode: "USD",
			checkoutIntentId: "intent-1",
			shopifyOrderGid: "gid://shopify/Order/1",
			shopifyOrderLineGid: "gid://shopify/LineItem/1",
			startsOn: "2026-08-14",
			endsOn: "2027-08-14",
			status: "active" as const,
		};
		expect(() => assertValidEntitlementGrantSnapshotInput(valid)).not.toThrow();
		expect(() =>
			assertValidEntitlementGrantSnapshotInput({
				...valid,
				paidCurrencyCode: "usd",
			}),
		).toThrow("three-letter code");
		expect(() =>
			assertValidEntitlementGrantSnapshotInput({
				...valid,
				endsOn: "2026-08-15",
			}),
		).toThrow("startsOn plus durationDays");
	});

	it("accepts MAX_ENTITLEMENT_DURATION_DAYS grants with and without renewal window and rejects 36501", () => {
		const startsOn = "2026-08-14";
		const minEndsOn = addCalendarDays(startsOn, MAX_ENTITLEMENT_DURATION_DAYS);
		const maxEndsOn = addCalendarDays(
			minEndsOn,
			TEACHER_MEMBERSHIP_RENEWAL_WINDOW_DAYS,
		);
		const baseGrant = {
			organizationId: "org-1",
			customerId: "customer-1",
			entitlementClass: "teacher_membership" as const,
			offeringId: "offering-max",
			durationDays: MAX_ENTITLEMENT_DURATION_DAYS,
			divisionId: "division-1",
			divisionNameSnapshot: "High Strings",
			paidAmount: "750.00",
			paidCurrencyCode: "USD",
			checkoutIntentId: "intent-max",
			shopifyOrderGid: "gid://shopify/Order/99",
			shopifyOrderLineGid: "gid://shopify/LineItem/99",
			startsOn,
			status: "active" as const,
		};

		expect(() =>
			assertValidEntitlementGrantSnapshotInput({
				...baseGrant,
				endsOn: minEndsOn,
			}),
		).not.toThrow();

		expect(() =>
			assertValidEntitlementGrantSnapshotInput({
				...baseGrant,
				endsOn: maxEndsOn,
			}),
		).not.toThrow();

		expect(() =>
			assertValidEntitlementGrantSnapshotInput({
				...baseGrant,
				durationDays: MAX_ENTITLEMENT_DURATION_DAYS + 1,
				endsOn: addCalendarDays(minEndsOn, 1),
			}),
		).toThrow("positive integer");
	});

	it("validates class entitlement statuses", () => {
		expect(isClassEntitlementStatus("confirmed")).toBe(true);
		expect(isClassEntitlementStatus("waitlisted")).toBe(true);
		expect(isClassEntitlementStatus("cancelled")).toBe(true);
		expect(isClassEntitlementStatus("revoked")).toBe(true);
		expect(isClassEntitlementStatus("active")).toBe(false);
		expect(isClassEntitlementStatus("unknown")).toBe(false);
	});

	it("normalizes valid short and trimmed Shopify identity emails and rejects malformed or overlong inputs", () => {
		expect(normalizeVerifiedShopifyIdentityEmail("a@b.com")).toBe("a@b.com");
		expect(normalizeVerifiedShopifyIdentityEmail("jo@x.co")).toBe("jo@x.co");
		expect(normalizeVerifiedShopifyIdentityEmail("li@uw.edu")).toBe(
			"li@uw.edu",
		);
		expect(normalizeVerifiedShopifyIdentityEmail("  Jo@X.CO  ")).toBe(
			"jo@x.co",
		);
		const maxLenEmail = `${"a".repeat(242)}@example.com`;
		expect(maxLenEmail).toHaveLength(254);
		expect(normalizeVerifiedShopifyIdentityEmail(maxLenEmail)).toBe(
			maxLenEmail,
		);

		for (const invalidEmail of [
			"12345678",
			"not-an-email",
			"a@b",
			"@b.com",
			"a@.com",
			"a b@c.com",
			`${"a".repeat(246)}@example.com`,
			"   ",
		]) {
			expect(() => normalizeVerifiedShopifyIdentityEmail(invalidEmail)).toThrow(
				"Verified Shopify identity email is required.",
			);
		}
	});
});
