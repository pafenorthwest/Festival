import {
	type FestivalClassConfigurationDto,
	matchesDivisionAndAge,
	type RegistrationCatalogValue,
} from "@festival/common";
import { listAdminClassRegistrations } from "./api.js";

export async function verifyAdminPromotionPrerequisite(input: {
	slug: string;
	festivalSlug: string;
	idToken: string;
	childId: string;
	classItem: FestivalClassConfigurationDto;
	classes: readonly FestivalClassConfigurationDto[];
	classSubtypes: readonly RegistrationCatalogValue[];
}): Promise<void> {
	const { classItem, classes, classSubtypes, slug, festivalSlug, idToken } =
		input;
	const subtype = classSubtypes.find(
		(item) => item.id === classItem.classSubtypeId,
	);
	if (!subtype) throw new Error("Could not verify the class prerequisite.");
	const requiredSubtypeId = subtype.requiredSubtypeId?.trim();
	if (!requiredSubtypeId) return;

	const matchingClasses = classes.filter(
		(item) =>
			item.organizationId === classItem.organizationId &&
			item.festivalId === classItem.festivalId &&
			item.classSubtypeId === requiredSubtypeId &&
			matchesDivisionAndAge(item, classItem),
	);
	const rosters = await Promise.all(
		matchingClasses.map((item) =>
			listAdminClassRegistrations(slug, festivalSlug, item.id, idToken),
		),
	);
	const isPrerequisiteConfirmed = rosters.some((roster) =>
		roster.activeEntries.some(
			(entry) =>
				entry.childId === input.childId && entry.state === "registered",
		),
	);
	if (!isPrerequisiteConfirmed) {
		const name = classSubtypes.find(
			(item) => item.id === requiredSubtypeId,
		)?.displayName;
		throw new Error(
			`Confirm the performer's ${name ?? "prerequisite"} registration before granting this offer.`,
		);
	}
}
