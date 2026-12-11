import { describe, expect, it } from "bun:test";
import type {
	ClassEntitlement,
	FestivalClassConfiguration,
	RegistrationCatalogValue,
} from "../src/index.js";
import {
	evaluateClassCapacityStatus,
	evaluatePurchaseEligibility,
} from "../src/index.js";

const ORG_ID = "org-1";
const FESTIVAL_ID = "fest-1";
const DIVISION_A = "div-piano";
const DIVISION_B = "div-strings";
const SUBTYPE_SOLO = "sub-solo";
const SUBTYPE_CONCERTO = "sub-concerto";
const SUBTYPE_ENSEMBLE = "sub-ensemble";

function createSubtype(
	id: string,
	displayName: string,
	requiredSubtypeId?: string | null,
): RegistrationCatalogValue {
	return {
		id,
		organizationId: ORG_ID,
		displayName,
		isActive: true,
		displayOrder: 1,
		requiredSubtypeId: requiredSubtypeId ?? null,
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
		divisionId: DIVISION_A,
		minimumAge: 8,
		maximumAge: 10,
		price: "50.00",
		maximumPerformancePieces: 1,
		performanceMinutes: 10,
		capacity: 2,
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
	};
}

describe("waitlist, ensemble, and capacity eligibility scenarios", () => {
	const subtypes = [
		createSubtype(SUBTYPE_SOLO, "Solo"),
		createSubtype(SUBTYPE_CONCERTO, "Concerto", SUBTYPE_SOLO),
		createSubtype(SUBTYPE_ENSEMBLE, "Ensemble"),
	];

	const soloClass = createClass("class-solo", SUBTYPE_SOLO, { capacity: 1 });
	const concertoClass = createClass("class-concerto", SUBTYPE_CONCERTO, {
		capacity: 2,
	});
	const ensembleClass = createClass("class-ensemble", SUBTYPE_ENSEMBLE, {
		capacity: 2,
	});

	it("Subcase 1a: blocks Concerto with MISSING_PREREQUISITE (availability: open) when Solo is full and child has no confirmed Solo", () => {
		const soloFilled = createEntitlement("class-solo", "child-other-1");
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-concerto" }],
			classes: [soloClass, concertoClass, ensembleClass],
			subtypes,
			activeEntitlements: [soloFilled],
		});

		expect(
			evaluateClassCapacityStatus(soloClass.capacity, 1).availability,
		).toBe("waitlist");
		expect(res.isEligible).toBe(false);
		expect(res.results[0]).toMatchObject({
			eligible: false,
			reasonCode: "MISSING_PREREQUISITE",
			availability: "open",
		});
	});

	it("Subcase 1b: returns MISSING_PREREQUISITE before SOLD_OUT (availability: waitlist) when both Solo and Concerto are full", () => {
		const fullConcerto = createClass("class-concerto", SUBTYPE_CONCERTO, {
			capacity: 1,
		});
		const activeEntitlements = [
			createEntitlement("class-solo", "child-other-1"),
			createEntitlement("class-concerto", "child-other-2"),
		];
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-concerto" }],
			classes: [soloClass, fullConcerto, ensembleClass],
			subtypes,
			activeEntitlements,
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0]).toMatchObject({
			eligible: false,
			reasonCode: "MISSING_PREREQUISITE",
			availability: "waitlist",
		});
	});

	it("allows Ensemble with capacity in both Subcase 1a and Subcase 1b", () => {
		const fullConcerto = createClass("class-concerto", SUBTYPE_CONCERTO, {
			capacity: 1,
		});
		const subcase1a = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-ensemble" }],
			classes: [soloClass, concertoClass, ensembleClass],
			subtypes,
			activeEntitlements: [createEntitlement("class-solo", "child-other-1")],
		});
		const subcase1b = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-ensemble" }],
			classes: [soloClass, fullConcerto, ensembleClass],
			subtypes,
			activeEntitlements: [
				createEntitlement("class-solo", "child-other-1"),
				createEntitlement("class-concerto", "child-other-2"),
			],
		});

		for (const res of [subcase1a, subcase1b]) {
			expect(res.isEligible).toBe(true);
			expect(res.results[0]).toMatchObject({
				eligible: true,
				reasonCode: "AVAILABLE",
				availability: "open",
			});
		}
	});

	it("returns SOLD_OUT and availability: waitlist when Ensemble is at or above capacity", () => {
		const atCapacity = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-ensemble" }],
			classes: [ensembleClass],
			subtypes,
			activeEntitlements: [
				createEntitlement("class-ensemble", "child-other-1"),
				createEntitlement("class-ensemble", "child-other-2"),
			],
		});
		const overCapacity = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-ensemble" }],
			classes: [ensembleClass],
			subtypes,
			activeEntitlements: [
				createEntitlement("class-ensemble", "child-other-1"),
				createEntitlement("class-ensemble", "child-other-2"),
				createEntitlement("class-ensemble", "child-other-3"),
			],
		});

		for (const res of [atCapacity, overCapacity]) {
			expect(res.isEligible).toBe(false);
			expect(res.results[0]).toMatchObject({
				eligible: false,
				reasonCode: "SOLD_OUT",
				availability: "waitlist",
			});
		}
	});

	it("evaluates capacity boundaries: capacity - 1, exact capacity, over capacity, and capacity === 0", () => {
		expect(evaluateClassCapacityStatus(2, 1)).toEqual({
			capacity: 2,
			placedCount: 1,
			remainingSpots: 1,
			isOverCapacity: false,
			availability: "open",
		});
		expect(evaluateClassCapacityStatus(2, 2)).toEqual({
			capacity: 2,
			placedCount: 2,
			remainingSpots: 0,
			isOverCapacity: false,
			availability: "waitlist",
		});
		expect(evaluateClassCapacityStatus(2, 3)).toEqual({
			capacity: 2,
			placedCount: 3,
			remainingSpots: 0,
			isOverCapacity: true,
			availability: "waitlist",
		});
		expect(evaluateClassCapacityStatus(0, 0)).toEqual({
			capacity: 0,
			placedCount: 0,
			remainingSpots: 0,
			isOverCapacity: false,
			availability: "waitlist",
		});

		const zeroCapClass = createClass("class-zero", SUBTYPE_ENSEMBLE, {
			capacity: 0,
		});
		const zeroRes = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-zero" }],
			classes: [zeroCapClass],
			subtypes,
			activeEntitlements: [],
		});

		expect(zeroRes.isEligible).toBe(false);
		expect(zeroRes.results[0]).toMatchObject({
			eligible: false,
			reasonCode: "SOLD_OUT",
			availability: "waitlist",
			capacity: 0,
			placedCount: 0,
		});
	});

	it("rejects Concerto with MISSING_PREREQUISITE when confirmed Solo has mismatched division or age band", () => {
		const concertoWrongDiv = createClass(
			"class-concerto-div-b",
			SUBTYPE_CONCERTO,
			{ divisionId: DIVISION_B },
		);
		const concertoWrongAge = createClass(
			"class-concerto-age-11-13",
			SUBTYPE_CONCERTO,
			{ minimumAge: 11, maximumAge: 13 },
		);
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-concerto-div-b" },
				{ childId: "child-1", festivalClassId: "class-concerto-age-11-13" },
			],
			classes: [soloClass, concertoWrongDiv, concertoWrongAge],
			subtypes,
			activeEntitlements: [createEntitlement("class-solo", "child-1")],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0]).toMatchObject({
			eligible: false,
			reasonCode: "MISSING_PREREQUISITE",
		});
		expect(res.results[1]).toMatchObject({
			eligible: false,
			reasonCode: "MISSING_PREREQUISITE",
		});
	});

	it("handles mid-checkout capacity drop: Solo SOLD_OUT, then after Solo removal Concerto is MISSING_PREREQUISITE and Ensemble stays AVAILABLE", () => {
		const classes = [soloClass, concertoClass, ensembleClass];
		const activeEntitlements = [
			createEntitlement("class-solo", "child-other-1"),
		];

		const withFullSolo = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-solo" },
				{ childId: "child-1", festivalClassId: "class-concerto" },
				{ childId: "child-1", festivalClassId: "class-ensemble" },
			],
			classes,
			subtypes,
			activeEntitlements,
		});

		expect(withFullSolo.isEligible).toBe(false);
		expect(withFullSolo.results[0]).toMatchObject({
			festivalClassId: "class-solo",
			eligible: false,
			reasonCode: "SOLD_OUT",
		});

		const afterSoloRemoved = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-concerto" },
				{ childId: "child-1", festivalClassId: "class-ensemble" },
			],
			classes,
			subtypes,
			activeEntitlements,
		});

		expect(afterSoloRemoved.isEligible).toBe(false);
		expect(afterSoloRemoved.results[0]).toMatchObject({
			festivalClassId: "class-concerto",
			eligible: false,
			reasonCode: "MISSING_PREREQUISITE",
		});
		expect(afterSoloRemoved.results[1]).toMatchObject({
			festivalClassId: "class-ensemble",
			eligible: true,
			reasonCode: "AVAILABLE",
		});
	});

	it("tracks same-cart itemsAheadCount: 2 children for Ensemble with 1 spot left yields AVAILABLE then SOLD_OUT", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-1", festivalClassId: "class-ensemble" },
				{ childId: "child-2", festivalClassId: "class-ensemble" },
			],
			classes: [ensembleClass],
			subtypes,
			activeEntitlements: [
				createEntitlement("class-ensemble", "child-other-1"),
			],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0]).toMatchObject({
			childId: "child-1",
			eligible: true,
			reasonCode: "AVAILABLE",
			availability: "open",
		});
		expect(res.results[1]).toMatchObject({
			childId: "child-2",
			eligible: false,
			reasonCode: "SOLD_OUT",
			availability: "waitlist",
		});
	});

	it("returns ALREADY_REGISTERED when child is already enrolled in Ensemble", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-ensemble" }],
			classes: [ensembleClass],
			subtypes,
			activeEntitlements: [createEntitlement("class-ensemble", "child-1")],
		});

		expect(res.isEligible).toBe(false);
		expect(res.results[0]).toMatchObject({
			eligible: false,
			reasonCode: "ALREADY_REGISTERED",
		});
	});

	it("isolates eligibility across multiple children in the same cart", () => {
		const res = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [
				{ childId: "child-a", festivalClassId: "class-ensemble" },
				{ childId: "child-b", festivalClassId: "class-concerto" },
				{ childId: "child-b", festivalClassId: "class-ensemble" },
			],
			classes: [soloClass, concertoClass, ensembleClass],
			subtypes,
			activeEntitlements: [createEntitlement("class-solo", "child-b")],
		});

		expect(res.isEligible).toBe(true);
		expect(res.results[0]).toMatchObject({
			childId: "child-a",
			festivalClassId: "class-ensemble",
			eligible: true,
			reasonCode: "AVAILABLE",
		});
		expect(res.results[1]).toMatchObject({
			childId: "child-b",
			festivalClassId: "class-concerto",
			eligible: true,
			reasonCode: "AVAILABLE",
		});
		expect(res.results[2]).toMatchObject({
			childId: "child-b",
			festivalClassId: "class-ensemble",
			eligible: true,
			reasonCode: "AVAILABLE",
		});
	});

	it("flips open Concerto from MISSING_PREREQUISITE to AVAILABLE when Solo is promoted to confirmed entitlement", () => {
		const classes = [soloClass, concertoClass];
		const waitlistedSolo = createEntitlement(
			"class-solo",
			"child-1",
			"waitlisted",
		);
		const beforePromotion = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-concerto" }],
			classes,
			subtypes,
			activeEntitlements: [waitlistedSolo],
		});

		expect(beforePromotion.isEligible).toBe(false);
		expect(beforePromotion.results[0]).toMatchObject({
			eligible: false,
			reasonCode: "MISSING_PREREQUISITE",
			availability: "open",
		});

		const confirmedSolo = createEntitlement(
			"class-solo",
			"child-1",
			"confirmed",
		);
		const afterPromotion = evaluatePurchaseEligibility({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			items: [{ childId: "child-1", festivalClassId: "class-concerto" }],
			classes,
			subtypes,
			activeEntitlements: [confirmedSolo],
		});

		expect(afterPromotion.isEligible).toBe(true);
		expect(afterPromotion.results[0]).toMatchObject({
			eligible: true,
			reasonCode: "AVAILABLE",
			availability: "open",
		});
	});
});
