import {
	evaluateCatalogPrerequisiteWarnings,
	type FestivalClassConfiguration,
	type RegistrationCatalogValue,
} from "@festival/common";
import type { RegistrationCatalogRepository } from "./registration-catalog-repository.js";

type CatalogWarningSource = Pick<
	RegistrationCatalogRepository,
	| "listFestivalClassConfigurations"
	| "listFestivalClassSubtypes"
	| "listRegistrationCatalogValues"
>;

async function loadSubtypesForWarnings(
	repo: CatalogWarningSource,
	organizationId: string,
	festivalId: string,
): Promise<RegistrationCatalogValue[]> {
	const [festivalSubtypes, orgSubtypes] = await Promise.all([
		repo.listFestivalClassSubtypes(organizationId, festivalId, false),
		repo.listRegistrationCatalogValues(organizationId, "class_subtype", false),
	]);
	const byId = new Map<string, RegistrationCatalogValue>();
	for (const sub of festivalSubtypes) byId.set(sub.id, sub);
	for (const sub of orgSubtypes) {
		if (!byId.has(sub.id)) byId.set(sub.id, sub);
	}
	return [...byId.values()];
}

/** Evaluates and attaches catalog prerequisite warnings to target festival classes. */
export async function attachCatalogPrerequisiteWarnings(
	repo: CatalogWarningSource,
	organizationId: string,
	festivalId: string,
	targetClasses: readonly FestivalClassConfiguration[],
	allClassesOverride?: readonly FestivalClassConfiguration[],
): Promise<FestivalClassConfiguration[]> {
	if (targetClasses.length === 0) return [];
	const [allClasses, subtypes] = await Promise.all([
		allClassesOverride
			? Promise.resolve(allClassesOverride)
			: repo.listFestivalClassConfigurations(organizationId, festivalId, false),
		loadSubtypesForWarnings(repo, organizationId, festivalId),
	]);
	const warnings = evaluateCatalogPrerequisiteWarnings(allClasses, subtypes);
	return targetClasses.map((cls) => {
		const warning = warnings.get(cls.id);
		return warning ? { ...cls, prerequisiteWarning: warning } : cls;
	});
}
