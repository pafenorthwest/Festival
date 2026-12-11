import {
	AppError,
	type FestivalClassConfiguration,
	matchesDivisionAndAge,
	type RegistrationCatalogValue,
} from "@festival/common";
import type { WaitlistServiceDependencies } from "./waitlist-service-helpers.js";

export interface WaitlistPrerequisiteCheckResult {
	subtype: RegistrationCatalogValue | null;
	allowOpenCapacityWaitlist: boolean;
}

function matchesPrerequisiteClass(
	candidate: FestivalClassConfiguration,
	target: FestivalClassConfiguration,
	requiredSubtypeId: string,
): boolean {
	return (
		candidate.classSubtypeId === requiredSubtypeId &&
		matchesDivisionAndAge(candidate, target)
	);
}

export async function resolveWaitlistClassSubtype(
	deps: WaitlistServiceDependencies,
	organizationId: string,
	classSubtypeId: string,
): Promise<RegistrationCatalogValue | null> {
	if (!deps.orgRepo.listRegistrationCatalogValues) return null;
	const subtypes = await deps.orgRepo.listRegistrationCatalogValues(
		organizationId,
		"class_subtype",
		false,
	);
	return subtypes.find((s) => s.id === classSubtypeId) ?? null;
}

export async function evaluateWaitlistPrerequisite(
	deps: WaitlistServiceDependencies,
	params: {
		organizationId: string;
		parentCustomerId: string;
		childId: string;
		classConfig: FestivalClassConfiguration;
	},
): Promise<WaitlistPrerequisiteCheckResult> {
	const { organizationId, parentCustomerId, childId, classConfig } = params;
	const subtype = await resolveWaitlistClassSubtype(
		deps,
		organizationId,
		classConfig.classSubtypeId,
	);
	const requiredSubtypeId = subtype?.requiredSubtypeId?.trim();
	if (!requiredSubtypeId) {
		return { subtype, allowOpenCapacityWaitlist: false };
	}
	const [festivalClasses, entitlements, waitlistEntries] = await Promise.all([
		deps.orgRepo.listFestivalClassConfigurations(
			organizationId,
			classConfig.festivalId,
			false,
		),
		deps.entitlementRepository
			? deps.entitlementRepository.listClassEntitlements({
					organizationId,
					festivalId: classConfig.festivalId,
					childId,
				})
			: Promise.resolve([]),
		deps.waitlistRepo.listEntriesForParent(
			organizationId,
			parentCustomerId,
			classConfig.festivalId,
		),
	]);
	const matchingPrereqClassActivity = new Map(
		festivalClasses
			.filter((cls) =>
				matchesPrerequisiteClass(cls, classConfig, requiredSubtypeId),
			)
			.map((cls) => [cls.id, cls.isActive]),
	);
	const hasConfirmedPrerequisite = entitlements.some(
		(ent) =>
			ent.status === "confirmed" &&
			ent.childId === childId &&
			matchingPrereqClassActivity.has(ent.festivalClassId),
	);
	const hasWaitlistPrerequisite = waitlistEntries.some(
		(entry) =>
			entry.childId === childId &&
			entry.status === "active" &&
			matchingPrereqClassActivity.get(entry.festivalClassId) === true,
	);
	if (!hasConfirmedPrerequisite && !hasWaitlistPrerequisite) {
		throw new AppError(
			"A required prerequisite registration or waitlist entry is missing for this class.",
			400,
			"missing_prerequisite",
		);
	}
	return {
		subtype,
		allowOpenCapacityWaitlist:
			!hasConfirmedPrerequisite && hasWaitlistPrerequisite,
	};
}
