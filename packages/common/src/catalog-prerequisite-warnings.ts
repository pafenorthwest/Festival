import type {
	FestivalClassConfiguration,
	RegistrationCatalogValue,
} from "./organization.js";
import { matchesDivisionAndAge } from "./purchase-eligibility.js";

/** Subset of festival class configuration fields needed for prerequisite warning evaluation. */
export type CatalogPrerequisiteClassInput = Pick<
	FestivalClassConfiguration,
	| "id"
	| "organizationId"
	| "festivalId"
	| "displayName"
	| "classSubtypeId"
	| "divisionId"
	| "minimumAge"
	| "maximumAge"
	| "isActive"
>;

/** Same-scope prerequisite-subtype class that does not satisfy the active exact-age requirement. */
export interface CatalogPrerequisiteNearMatch {
	classId: string;
	displayName: string;
	minimumAge: number;
	maximumAge: number;
	isActive: boolean;
}

/** Nonblocking admin catalog warning when a class lacks an active exact-age prerequisite class. */
export interface CatalogPrerequisiteWarning {
	festivalClassId: string;
	requiredSubtypeId: string;
	requiredSubtypeName: string;
	minimumAge: number;
	maximumAge: number;
	message: string;
	nearMatches: CatalogPrerequisiteNearMatch[];
}

function subtypeKey(organizationId: string, subtypeId: string): string {
	return `${organizationId}:${subtypeId}`;
}

function buildSubtypeLookup(
	subtypes: readonly RegistrationCatalogValue[],
): Map<string, RegistrationCatalogValue> {
	const map = new Map<string, RegistrationCatalogValue>();
	for (const sub of subtypes) {
		map.set(subtypeKey(sub.organizationId, sub.id), sub);
	}
	return map;
}

function isSamePrerequisiteScope(
	candidate: CatalogPrerequisiteClassInput,
	target: CatalogPrerequisiteClassInput,
	requiredSubtypeId: string,
): boolean {
	return (
		candidate.id !== target.id &&
		candidate.organizationId === target.organizationId &&
		candidate.festivalId === target.festivalId &&
		candidate.divisionId === target.divisionId &&
		candidate.classSubtypeId === requiredSubtypeId
	);
}

function isExactAge(
	candidate: Pick<CatalogPrerequisiteClassInput, "minimumAge" | "maximumAge">,
	target: Pick<CatalogPrerequisiteClassInput, "minimumAge" | "maximumAge">,
): boolean {
	return (
		candidate.minimumAge === target.minimumAge &&
		candidate.maximumAge === target.maximumAge
	);
}

function ageDistance(
	candidate: Pick<CatalogPrerequisiteClassInput, "minimumAge" | "maximumAge">,
	target: Pick<CatalogPrerequisiteClassInput, "minimumAge" | "maximumAge">,
): number {
	return (
		Math.abs(candidate.minimumAge - target.minimumAge) +
		Math.abs(candidate.maximumAge - target.maximumAge)
	);
}

function compareNearMatches(
	target: CatalogPrerequisiteClassInput,
	a: CatalogPrerequisiteNearMatch,
	b: CatalogPrerequisiteNearMatch,
): number {
	if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
	const aExact = isExactAge(a, target);
	const bExact = isExactAge(b, target);
	if (aExact !== bExact) return aExact ? -1 : 1;
	const distDiff = ageDistance(a, target) - ageDistance(b, target);
	if (distDiff !== 0) return distDiff;
	const nameDiff = a.displayName.localeCompare(b.displayName);
	if (nameDiff !== 0) return nameDiff;
	return a.classId.localeCompare(b.classId);
}

function formatPrerequisiteWarningMessage(
	target: CatalogPrerequisiteClassInput,
	requiredSubtypeName: string,
	nearMatches: readonly CatalogPrerequisiteNearMatch[],
): string {
	const ageRange = `${target.minimumAge}–${target.maximumAge}`;
	const prefix = `No active matching ${requiredSubtypeName} class is available for this division and age range ${ageRange}.`;
	const exactInactive = nearMatches.find(
		(m) => !m.isActive && isExactAge(m, target),
	);
	if (exactInactive) {
		return `${prefix} ${exactInactive.displayName} is inactive. Existing confirmed ${requiredSubtypeName} registrations in that class still count. Reactivate ${exactInactive.displayName} or create an active ${requiredSubtypeName} prerequisite class.`;
	}
	const top = nearMatches[0];
	if (top) {
		const topRange = `${top.minimumAge}–${top.maximumAge}`;
		if (top.isActive) {
			return `${prefix} ${top.displayName} is configured for ${topRange} and does not match. Correct the age range or create a matching prerequisite class.`;
		}
		return `${prefix} ${top.displayName} is inactive and configured for ${topRange} and does not match. Correct the age range, or reactivate or create a matching ${requiredSubtypeName} prerequisite class.`;
	}
	return `${prefix} Create an active ${requiredSubtypeName} prerequisite class in this division with age range ${ageRange}.`;
}

/** Evaluates nonblocking prerequisite configuration warnings across a catalog of classes and subtypes. */
export function evaluateCatalogPrerequisiteWarnings(
	classes: readonly CatalogPrerequisiteClassInput[],
	subtypes: readonly RegistrationCatalogValue[],
): Map<string, CatalogPrerequisiteWarning> {
	const warnings = new Map<string, CatalogPrerequisiteWarning>();
	const subtypeLookup = buildSubtypeLookup(subtypes);

	for (const cls of classes) {
		if (!cls.organizationId) continue;
		const subtype = subtypeLookup.get(
			subtypeKey(cls.organizationId, cls.classSubtypeId),
		);
		const requiredSubtypeId = subtype?.requiredSubtypeId?.trim();
		if (!requiredSubtypeId) continue;

		const scopedCandidates = classes.filter((candidate) =>
			isSamePrerequisiteScope(candidate, cls, requiredSubtypeId),
		);
		const hasActiveExactMatch = scopedCandidates.some(
			(candidate) =>
				candidate.isActive && matchesDivisionAndAge(candidate, cls),
		);
		if (hasActiveExactMatch) continue;

		const requiredSubtypeName =
			subtypeLookup.get(subtypeKey(cls.organizationId, requiredSubtypeId))
				?.displayName ?? requiredSubtypeId;

		const nearMatches: CatalogPrerequisiteNearMatch[] = scopedCandidates
			.map((candidate) => ({
				classId: candidate.id,
				displayName: candidate.displayName,
				minimumAge: candidate.minimumAge,
				maximumAge: candidate.maximumAge,
				isActive: candidate.isActive,
			}))
			.sort((a, b) => compareNearMatches(cls, a, b));

		warnings.set(cls.id, {
			festivalClassId: cls.id,
			requiredSubtypeId,
			requiredSubtypeName,
			minimumAge: cls.minimumAge,
			maximumAge: cls.maximumAge,
			message: formatPrerequisiteWarningMessage(
				cls,
				requiredSubtypeName,
				nearMatches,
			),
			nearMatches,
		});
	}

	return warnings;
}
