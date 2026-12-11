import { describe, expect, it } from "bun:test";
import {
	evaluateCatalogPrerequisiteWarnings as evaluateFromIndex,
	type FestivalClassConfiguration,
	type RegistrationCatalogValue,
} from "../src/index.js";
import {
	evaluateCatalogPrerequisiteWarnings,
	matchesDivisionAndAge,
} from "../src/purchase-eligibility.js";

const ORG_ID = "org-1";
const FEST_ID = "fest-1";
const DIV_CELLO = "div-cello";

function makeSubtype(
	id: string,
	displayName: string,
	requiredSubtypeId: string | null = null,
	organizationId = ORG_ID,
): RegistrationCatalogValue {
	return {
		id,
		organizationId,
		displayName,
		isActive: true,
		displayOrder: 1,
		requiredSubtypeId,
		collaborative: false,
		createdAtIso: "2026-01-01T00:00:00.000Z",
		updatedAtIso: "2026-01-01T00:00:00.000Z",
	};
}

function makeClass(
	id: string,
	classSubtypeId: string,
	overrides: Partial<FestivalClassConfiguration> = {},
): FestivalClassConfiguration {
	return {
		id,
		organizationId: ORG_ID,
		festivalId: FEST_ID,
		displayName: `Class ${id}`,
		classSubtypeId,
		divisionId: DIV_CELLO,
		minimumAge: 8,
		maximumAge: 9,
		price: "45.00",
		maximumPerformancePieces: 1,
		performanceMinutes: 10,
		capacity: 30,
		isActive: true,
		shopifyProductGid: `gid://shopify/Product/${id}`,
		shopifyVariantGid: `gid://shopify/ProductVariant/${id}`,
		createdAtIso: "2026-01-01T00:00:00.000Z",
		updatedAtIso: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

describe("catalog prerequisite warnings", () => {
	const soloSubtype = makeSubtype("sub-solo", "Solo");
	const concertoSubtype = makeSubtype("sub-concerto", "Concerto", "sub-solo");
	const subtypes = [soloSubtype, concertoSubtype];

	it("re-exports evaluator and matchesDivisionAndAge from index and purchase-eligibility", () => {
		expect(evaluateFromIndex).toBe(evaluateCatalogPrerequisiteWarnings);
		const a = makeClass("a", "sub-solo", { minimumAge: 8, maximumAge: 9 });
		const b = makeClass("b", "sub-concerto", { minimumAge: 8, maximumAge: 9 });
		const c = makeClass("c", "sub-concerto", { minimumAge: 0, maximumAge: 9 });
		expect(matchesDivisionAndAge(a, b)).toBe(true);
		expect(matchesDivisionAndAge(a, c)).toBe(false);
	});

	it("skips classes whose subtype has no requiredSubtypeId", () => {
		const soloClass = makeClass("cls-solo", "sub-solo");
		const warnings = evaluateCatalogPrerequisiteWarnings([soloClass], subtypes);
		expect(warnings.size).toBe(0);
	});

	it("clears warning when an active prerequisite class matches org, festival, division, subtype, and exact age bounds", () => {
		const solo = makeClass("cls-solo", "sub-solo", {
			displayName: "Cello: Solo Ages 8-9",
			minimumAge: 8,
			maximumAge: 9,
		});
		const concerto = makeClass("cls-concerto", "sub-concerto", {
			displayName: "Cello: Concerto 8-9",
			minimumAge: 8,
			maximumAge: 9,
		});
		const warnings = evaluateCatalogPrerequisiteWarnings(
			[solo, concerto],
			subtypes,
		);
		expect(warnings.size).toBe(0);
	});

	it("warns when no prerequisite class exists at all", () => {
		const concerto = makeClass("cls-concerto", "sub-concerto", {
			displayName: "Cello: Concerto 8-9",
			minimumAge: 8,
			maximumAge: 9,
		});
		const warnings = evaluateCatalogPrerequisiteWarnings([concerto], subtypes);
		expect(warnings.size).toBe(1);
		const warning = warnings.get("cls-concerto");
		expect(warning).toBeDefined();
		expect(warning?.requiredSubtypeId).toBe("sub-solo");
		expect(warning?.requiredSubtypeName).toBe("Solo");
		expect(warning?.minimumAge).toBe(8);
		expect(warning?.maximumAge).toBe(9);
		expect(warning?.nearMatches).toEqual([]);
		expect(warning?.message).toContain("Solo");
		expect(warning?.message).toContain("8–9");
	});

	it("warns on mismatched or overlapping age bounds (0–9 vs 8–9) with near-match guidance", () => {
		const solo = makeClass("cls-solo", "sub-solo", {
			displayName: "Cello: Solo Ages 8-9",
			minimumAge: 8,
			maximumAge: 9,
			isActive: true,
		});
		const concerto = makeClass("cls-concerto", "sub-concerto", {
			displayName: "Cello: Concerto 8-9",
			minimumAge: 0,
			maximumAge: 9,
			isActive: true,
		});
		const warnings = evaluateCatalogPrerequisiteWarnings(
			[solo, concerto],
			subtypes,
		);
		const warning = warnings.get("cls-concerto");
		expect(warning).toBeDefined();
		expect(warning?.message).toBe(
			"No active matching Solo class is available for this division and age range 0–9. Cello: Solo Ages 8-9 is configured for 8–9 and does not match. Correct the age range or create a matching prerequisite class.",
		);
		expect(warning?.nearMatches).toEqual([
			{
				classId: "cls-solo",
				displayName: "Cello: Solo Ages 8-9",
				minimumAge: 8,
				maximumAge: 9,
				isActive: true,
			},
		]);
	});

	it.each([
		"Solo",
		"Chamber",
	])("warns when the only exact-age %s prerequisite class is inactive", (prerequisiteName) => {
		const displayName = `Cello: ${prerequisiteName} Ages 8-9`;
		const prerequisite = makeClass("cls-prerequisite", "sub-prerequisite", {
			displayName,
			isActive: false,
		});
		const dependent = makeClass("cls-dependent", "sub-dependent");
		const warnings = evaluateCatalogPrerequisiteWarnings(
			[prerequisite, dependent],
			[
				makeSubtype("sub-prerequisite", prerequisiteName),
				makeSubtype("sub-dependent", "Concerto", "sub-prerequisite"),
			],
		);
		const warning = warnings.get("cls-dependent");
		expect(warning?.message).toBe(
			`No active matching ${prerequisiteName} class is available for this division and age range 8–9. ${displayName} is inactive. Existing confirmed ${prerequisiteName} registrations in that class still count. Reactivate ${displayName} or create an active ${prerequisiteName} prerequisite class.`,
		);
		expect(warning?.nearMatches).toEqual([
			{
				classId: "cls-prerequisite",
				displayName,
				minimumAge: 8,
				maximumAge: 9,
				isActive: false,
			},
		]);
	});

	it("isolates matching and nearMatches by organizationId, festivalId, and divisionId", () => {
		const otherOrgSolo = makeClass("cls-other-org", "sub-solo", {
			organizationId: "org-2",
		});
		const otherFestSolo = makeClass("cls-other-fest", "sub-solo", {
			festivalId: "fest-2",
		});
		const otherDivSolo = makeClass("cls-other-div", "sub-solo", {
			divisionId: "div-violin",
		});
		const concerto = makeClass("cls-concerto", "sub-concerto");

		const warnings = evaluateCatalogPrerequisiteWarnings(
			[otherOrgSolo, otherFestSolo, otherDivSolo, concerto],
			[...subtypes, makeSubtype("sub-solo", "Solo", null, "org-2")],
		);
		const warning = warnings.get("cls-concerto");
		expect(warning).toBeDefined();
		expect(warning?.nearMatches).toEqual([]);
	});

	it("never infers prerequisites from display title alone", () => {
		const otherSubtype = makeSubtype("sub-chamber", "Chamber");
		const deceptiveClass = makeClass("cls-deceptive", "sub-chamber", {
			displayName: "Cello: Solo Ages 8-9",
			minimumAge: 8,
			maximumAge: 9,
			isActive: true,
		});
		const concerto = makeClass("cls-concerto", "sub-concerto", {
			displayName: "Cello: Concerto 8-9",
			minimumAge: 8,
			maximumAge: 9,
		});

		const warnings = evaluateCatalogPrerequisiteWarnings(
			[deceptiveClass, concerto],
			[...subtypes, otherSubtype],
		);
		const warning = warnings.get("cls-concerto");
		expect(warning).toBeDefined();
		expect(warning?.nearMatches).toEqual([]);
	});

	it("sorts nearMatches deterministically: active first, exact-age inactive, closest bounds, displayName", () => {
		const concerto = makeClass("cls-concerto", "sub-concerto", {
			minimumAge: 8,
			maximumAge: 9,
		});
		const inactiveExact = makeClass("m-inactive-exact", "sub-solo", {
			displayName: "Zeta Solo Inactive Exact",
			minimumAge: 8,
			maximumAge: 9,
			isActive: false,
		});
		const inactiveFar = makeClass("m-inactive-far", "sub-solo", {
			displayName: "Alpha Solo Inactive Far",
			minimumAge: 14,
			maximumAge: 18,
			isActive: false,
		});
		const activeFar = makeClass("m-active-far", "sub-solo", {
			displayName: "Active Far",
			minimumAge: 12,
			maximumAge: 15,
			isActive: true,
		});
		const activeCloseB = makeClass("m-active-close-b", "sub-solo", {
			displayName: "Beta Close",
			minimumAge: 7,
			maximumAge: 9,
			isActive: true,
		});
		const activeCloseA = makeClass("m-active-close-a", "sub-solo", {
			displayName: "Alpha Close",
			minimumAge: 7,
			maximumAge: 9,
			isActive: true,
		});

		const warnings = evaluateCatalogPrerequisiteWarnings(
			[
				concerto,
				inactiveFar,
				inactiveExact,
				activeFar,
				activeCloseB,
				activeCloseA,
			],
			subtypes,
		);
		expect(
			warnings.get("cls-concerto")?.nearMatches.map((m) => m.classId),
		).toEqual([
			"m-active-close-a",
			"m-active-close-b",
			"m-active-far",
			"m-inactive-exact",
			"m-inactive-far",
		]);
	});
});
