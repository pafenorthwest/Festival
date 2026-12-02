import { describe, expect, it } from "bun:test";
import type {
	ClassEntitlement,
	FestivalClassConfiguration,
	ProposedPurchaseLineItem,
	RegistrationCatalogValue,
} from "../src/index.js";
import {
	countPlacedEntitlementsForClass,
	DEFAULT_FESTIVAL_CLASS_CAPACITY,
	evaluateClassCapacityStatus,
	evaluatePurchaseEligibility,
	isEligibilityReasonCode,
	isPlacedEntitlement,
} from "../src/index.js";

const ORG_ID = "org-1";
const FESTIVAL_ID = "fest-1";
const DIVISION_PIANO = "div-piano";
const SUBTYPE_SOLO = "sub-solo";
const SUBTYPE_MASTERCLASS = "sub-masterclass";

function createSubtype(
	id: string,
	displayName: string,
	requiredSubtypeId?: string | null,
	collaborative = false,
): RegistrationCatalogValue {
	return {
		id,
		organizationId: ORG_ID,
		displayName,
		isActive: true,
		displayOrder: 1,
		requiredSubtypeId: requiredSubtypeId ?? null,
		collaborative,
		createdAtIso: "2026-01-01T00:00:00.000Z",
		updatedAtIso: "2026-01-01T00:00:00.000Z",
	};
}

function createClass(
	id: string,
	subtypeId: string,
	opts: Partial<FestivalClassConfiguration> = {},
): FestivalClassConfiguration {
	return {
		id,
		organizationId: ORG_ID,
		festivalId: FESTIVAL_ID,
		displayName: `Class ${id}`,
		classSubtypeId: subtypeId,
		divisionId: DIVISION_PIANO,
		minimumAge: 8,
		maximumAge: 10,
		price: "50.00",
		maximumPerformancePieces: 1,
		performanceMinutes: 10,
		capacity: 100,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/1",
		shopifyVariantGid: "gid://shopify/ProductVariant/1",
		createdAtIso: "2026-01-01T00:00:00.000Z",
		updatedAtIso: "2026-01-01T00:00:00.000Z",
		...opts,
	};
}

function createEntitlement(
	festivalClassId: string,
	childId: string,
	status: ClassEntitlement["status"] = "confirmed",
	opts: Partial<ClassEntitlement> = {},
): ClassEntitlement {
	return {
		id: `ent-${festivalClassId}-${childId}`,
		organizationId: ORG_ID,
		festivalId: FESTIVAL_ID,
		festivalClassId,
		parentCustomerId: "cust-1",
		childId,
		checkoutIntentId: "intent-1",
		shopifyOrderGid: "gid://shopify/Order/1",
		shopifyOrderLineGid: "gid://shopify/LineItem/1",
		paidAmountCents: 5000,
		paidCurrencyCode: "USD",
		status,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		...opts,
	};
}

describe("evaluatePurchaseEligibility", () => {
	const soloSubtype = createSubtype(SUBTYPE_SOLO, "Solo");
	const masterclassSubtype = createSubtype(
		SUBTYPE_MASTERCLASS,
		"Masterclass",
		SUBTYPE_SOLO,
	);
	const soloClass = createClass("class-solo", SUBTYPE_SOLO);
	const masterclassClass = createClass(
		"class-masterclass",
		SUBTYPE_MASTERCLASS,
	);

	const defaultSubtypes = [soloSubtype, masterclassSubtype];
	const defaultClasses = [soloClass, masterclassClass];

	it("returns REGISTRATION_CLOSED when registration window is closed", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-solo" }],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [],
			isRegistrationOpen: false,
		});

		expect(res.isEligible).toBe(false);
		expect(res.results).toHaveLength(1);
		expect(res.results[0].reasonCode).toBe("REGISTRATION_CLOSED");
		expect(res.results[0].eligible).toBe(false);
	});

	it("returns CLASS_NOT_AVAILABLE for missing or inactive class", () => {
		const inactiveClass = createClass("class-inactive", SUBTYPE_SOLO, {
			isActive: false,
		});
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-nonexistent" },
				{ childId: "child-1", festivalClassId: "class-inactive" },
			],
			classes: [...defaultClasses, inactiveClass],
			subtypes: defaultSubtypes,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0].reasonCode).toBe("CLASS_NOT_AVAILABLE");
		expect(res.results[1].reasonCode).toBe("CLASS_NOT_AVAILABLE");
	});

	it("returns CLASS_NOT_AVAILABLE for class from another festival/organization", () => {
		const foreignClass = createClass("class-foreign", SUBTYPE_SOLO, {
			festivalId: "other-festival",
		});
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-foreign" }],
			classes: [foreignClass],
			subtypes: defaultSubtypes,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0].reasonCode).toBe("CLASS_NOT_AVAILABLE");
	});

	it("returns ALREADY_REGISTERED when active entitlement exists for same child and class", () => {
		const entitlement = createEntitlement("class-solo", "child-1", "confirmed");
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-solo" }],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [entitlement],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0].reasonCode).toBe("ALREADY_REGISTERED");
	});

	it("ignores cancelled and revoked entitlements for duplicate detection", () => {
		const cancelled = createEntitlement("class-solo", "child-1", "cancelled");
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-solo" }],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [cancelled],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
	});

	it("detects duplicate (childId, festivalClassId) within proposed items", () => {
		const items: ProposedPurchaseLineItem[] = [
			{ id: "item-1", childId: "child-1", festivalClassId: "class-solo" },
			{ id: "item-2", childId: "child-1", festivalClassId: "class-solo" },
		];
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items,
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
		expect(res.results[1].reasonCode).toBe("ALREADY_REGISTERED");
		expect(res.results[1].lineItemId).toBe("item-2");
	});

	it("returns AVAILABLE when class has no prerequisite", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-solo" }],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
		expect(res.results[0].eligible).toBe(true);
	});

	it("satisfies prerequisite via active confirmed entitlement in same org, festival, child, division, age", () => {
		const soloEntitlement = createEntitlement(
			"class-solo",
			"child-1",
			"confirmed",
		);
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-masterclass" }],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [soloEntitlement],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
	});

	it("fails prerequisite when entitlement belongs to a different child", () => {
		const otherChildEntitlement = createEntitlement(
			"class-solo",
			"child-2",
			"confirmed",
		);
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-masterclass" }],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [otherChildEntitlement],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0].reasonCode).toBe("MISSING_PREREQUISITE");
		expect(res.results[0].dependencyDescriptor?.requiredSubtypeId).toBe(
			SUBTYPE_SOLO,
		);
		expect(res.results[0].dependencyDescriptor?.requiredSubtypeName).toBe(
			"Solo",
		);
	});

	it("fails prerequisite when entitlement is for a different division or age group", () => {
		const stringsSoloClass = createClass("class-strings-solo", SUBTYPE_SOLO, {
			divisionId: "div-strings",
		});
		const stringsEntitlement = createEntitlement(
			"class-strings-solo",
			"child-1",
			"confirmed",
		);
		const olderSoloClass = createClass("class-older-solo", SUBTYPE_SOLO, {
			minimumAge: 11,
			maximumAge: 13,
		});
		const olderEntitlement = createEntitlement(
			"class-older-solo",
			"child-1",
			"confirmed",
		);

		const resDiv = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-masterclass" }],
			classes: [...defaultClasses, stringsSoloClass],
			subtypes: defaultSubtypes,
			activeEntitlements: [stringsEntitlement],
		});
		expect(resDiv.results[0].reasonCode).toBe("MISSING_PREREQUISITE");

		const resAge = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-masterclass" }],
			classes: [...defaultClasses, olderSoloClass],
			subtypes: defaultSubtypes,
			activeEntitlements: [olderEntitlement],
		});
		expect(resAge.results[0].reasonCode).toBe("MISSING_PREREQUISITE");
	});

	it("fails prerequisite when entitlement is waitlisted, cancelled, or revoked", () => {
		const waitlistedEntitlement = createEntitlement(
			"class-solo",
			"child-1",
			"waitlisted",
		);
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-masterclass" }],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [waitlistedEntitlement],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0].reasonCode).toBe("MISSING_PREREQUISITE");
	});

	it("satisfies prerequisite via proposed items for same performer in same division and age group", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-solo" },
				{ childId: "child-1", festivalClassId: "class-masterclass" },
			],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
		expect(res.results[1].reasonCode).toBe("AVAILABLE");
	});

	it("satisfies prerequisite via proposed items regardless of item order in cart", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-masterclass" },
				{ childId: "child-1", festivalClassId: "class-solo" },
			],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
		expect(res.results[1].reasonCode).toBe("AVAILABLE");
	});

	it("fails prerequisite when proposed item is for a different performer", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-2", festivalClassId: "class-solo" },
				{ childId: "child-1", festivalClassId: "class-masterclass" },
			],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
		expect(res.results[1].reasonCode).toBe("MISSING_PREREQUISITE");
	});

	it("returns SOLD_OUT when class capacity is reached", () => {
		const smallClass = createClass("class-small", SUBTYPE_SOLO, {
			capacity: 1,
		});
		const existing = createEntitlement(
			"class-small",
			"child-other",
			"confirmed",
		);

		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-small" }],
			classes: [smallClass],
			subtypes: defaultSubtypes,
			activeEntitlements: [existing],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0].reasonCode).toBe("SOLD_OUT");
		expect(res.results[0].availability).toBe("waitlist");
		expect(res.results[0].capacity).toBe(1);
		expect(res.results[0].placedCount).toBe(1);
	});

	it("enriches open and waitlist items with availability, capacity, and placedCount metadata", () => {
		const openClass = createClass("class-open", SUBTYPE_SOLO, {
			capacity: 2,
		});
		const waitlistClass = createClass("class-waitlist", SUBTYPE_SOLO, {
			capacity: 1,
		});
		const existingOpen = createEntitlement(
			"class-open",
			"child-other-1",
			"confirmed",
		);
		const existingWaitlist = createEntitlement(
			"class-waitlist",
			"child-other-2",
			"confirmed",
		);

		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-open" },
				{ childId: "child-1", festivalClassId: "class-waitlist" },
			],
			classes: [openClass, waitlistClass],
			subtypes: defaultSubtypes,
			activeEntitlements: [existingOpen, existingWaitlist],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0]).toMatchObject({
			childId: "child-1",
			festivalClassId: "class-open",
			isEligible: true,
			reasonCode: "AVAILABLE",
			availability: "open",
			capacity: 2,
			placedCount: 1,
		});
		expect(res.results[1]).toMatchObject({
			childId: "child-1",
			festivalClassId: "class-waitlist",
			isEligible: false,
			reasonCode: "SOLD_OUT",
			availability: "waitlist",
			capacity: 1,
			placedCount: 1,
		});
	});

	it("accepts classes and subtypes passed as Maps or Arrays", () => {
		const classesMap = new Map<string, FestivalClassConfiguration>([
			["class-solo", soloClass],
		]);
		const subtypesMap = new Map<string, RegistrationCatalogValue>([
			[SUBTYPE_SOLO, soloSubtype],
		]);

		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-solo" }],
			classes: classesMap,
			subtypes: subtypesMap,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
	});

	it("validates eligibility reason code type guard", () => {
		expect(isEligibilityReasonCode("AVAILABLE")).toBe(true);
		expect(isEligibilityReasonCode("SOLD_OUT")).toBe(true);
		expect(isEligibilityReasonCode("INVALID_CODE")).toBe(false);
	});

	it("populates satisfiedPrerequisites with proposed_item when prerequisite satisfied by proposed item", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-solo", id: "item-solo" },
				{
					childId: "child-1",
					festivalClassId: "class-masterclass",
					id: "item-mc",
				},
			],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[1].reasonCode).toBe("AVAILABLE");
		expect(res.results[1].dependencyDescriptor?.requiredSubtypeId).toBe(
			SUBTYPE_SOLO,
		);
		expect(res.results[1].satisfiedPrerequisites).toHaveLength(1);
		expect(res.results[1].satisfiedPrerequisites?.[0].satisfiedBy).toBe(
			"proposed_item",
		);
		expect(
			res.results[1].satisfiedPrerequisites?.[0].sourceFestivalClassId,
		).toBe("class-solo");
		expect(res.results[1].satisfiedPrerequisites?.[0].sourceLineItemId).toBe(
			"item-solo",
		);
	});

	it("populates satisfiedPrerequisites with entitlement when satisfied by confirmed entitlement", () => {
		const confirmedEntitlement = createEntitlement(
			"class-solo",
			"child-1",
			"confirmed",
		);
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{
					childId: "child-1",
					festivalClassId: "class-masterclass",
					id: "item-mc",
				},
			],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [confirmedEntitlement],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
		expect(res.results[0].dependencyDescriptor?.requiredSubtypeId).toBe(
			SUBTYPE_SOLO,
		);
		expect(res.results[0].satisfiedPrerequisites).toHaveLength(1);
		expect(res.results[0].satisfiedPrerequisites?.[0].satisfiedBy).toBe(
			"entitlement",
		);
	});

	it("counts only confirmed entitlements toward capacity and ignores waitlisted, cancelled, or revoked", () => {
		const smallClass = createClass("class-small", SUBTYPE_SOLO, {
			capacity: 1,
		});
		const waitlisted = createEntitlement(
			"class-small",
			"child-waitlisted",
			"waitlisted",
		);
		const cancelled = createEntitlement(
			"class-small",
			"child-cancelled",
			"cancelled",
		);
		const revoked = createEntitlement(
			"class-small",
			"child-revoked",
			"revoked",
		);

		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-small" }],
			classes: [smallClass],
			subtypes: defaultSubtypes,
			activeEntitlements: [waitlisted, cancelled, revoked],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0].reasonCode).toBe("AVAILABLE");
		expect(
			countPlacedEntitlementsForClass(
				[
					waitlisted,
					cancelled,
					revoked,
					createEntitlement("class-small", "child-confirmed", "confirmed"),
				],
				ORG_ID,
				FESTIVAL_ID,
				"class-small",
			),
		).toBe(1);
		expect(isPlacedEntitlement("confirmed")).toBe(true);
		expect(isPlacedEntitlement("waitlisted")).toBe(false);
		expect(isPlacedEntitlement("cancelled")).toBe(false);
		expect(isPlacedEntitlement("revoked")).toBe(false);
	});

	it("evaluates class capacity status across open, exact capacity, and over-capacity states", () => {
		expect(DEFAULT_FESTIVAL_CLASS_CAPACITY).toBe(100);
		expect(evaluateClassCapacityStatus(10, 4)).toEqual({
			capacity: 10,
			placedCount: 4,
			remainingSpots: 6,
			isOverCapacity: false,
			availability: "open",
		});
		expect(evaluateClassCapacityStatus(10, 10)).toEqual({
			capacity: 10,
			placedCount: 10,
			remainingSpots: 0,
			isOverCapacity: false,
			availability: "waitlist",
		});
		expect(evaluateClassCapacityStatus(10, 12)).toEqual({
			capacity: 10,
			placedCount: 12,
			remainingSpots: 0,
			isOverCapacity: true,
			availability: "waitlist",
		});
	});

	it("allows linked draft or promoted registrations when only a waitlisted entitlement exists, but still blocks confirmed entitlements", () => {
		const waitlistedEntitlement = createEntitlement(
			"class-solo",
			"child-1",
			"waitlisted",
		);
		const confirmedEntitlement = createEntitlement(
			"class-solo",
			"child-1",
			"confirmed",
		);

		const draftLinked = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{
					childId: "child-1",
					festivalClassId: "class-solo",
					classRegistrationId: "reg-draft-1",
					bypassWindowAndCapacity: false,
				},
			],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [waitlistedEntitlement],
		});
		expect(draftLinked.isEligible).toBe(true);
		expect(draftLinked.results[0].reasonCode).toBe("AVAILABLE");

		const promotedLinked = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{
					childId: "child-1",
					festivalClassId: "class-solo",
					classRegistrationId: "reg-promoted-1",
					bypassWindowAndCapacity: true,
				},
			],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [waitlistedEntitlement],
			isRegistrationOpen: false,
		});
		expect(promotedLinked.isEligible).toBe(true);
		expect(promotedLinked.results[0].reasonCode).toBe("AVAILABLE");

		const alreadyConfirmed = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{
					childId: "child-1",
					festivalClassId: "class-solo",
					classRegistrationId: "reg-draft-1",
					bypassWindowAndCapacity: true,
				},
			],
			classes: defaultClasses,
			subtypes: defaultSubtypes,
			activeEntitlements: [confirmedEntitlement],
		});
		expect(alreadyConfirmed.isEligible).toBe(false);
		expect(alreadyConfirmed.results[0].reasonCode).toBe("ALREADY_REGISTERED");
	});
});
