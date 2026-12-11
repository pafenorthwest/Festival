import {
	type ClassCapacityStatus,
	DEFAULT_FESTIVAL_CLASS_CAPACITY,
	evaluateClassCapacityStatus,
	type FestivalClassCapacityAuditRecord,
	type FestivalClassConfiguration,
} from "@festival/common";
import { attachCatalogPrerequisiteWarnings } from "../domains/catalog-repertoire/index.js";
import type { ClassRegistrationRepository } from "../domains/class-registration/index.js";
import { AppError } from "../errors/app-error.js";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import type { UpdateFestivalClassInput } from "./admin-class-catalog-types.js";
import {
	validateCreateClassInput,
	validateUpdateClassInput,
} from "./admin-class-catalog-validation.js";
import type { AdminClassShopifySync } from "./admin-class-shopify-sync.js";

export interface ClassCapacityCommerceSource {
	countConfirmedClassEntitlements(
		organizationId: string,
		festivalClassId: string,
	): Promise<number>;
}

async function resolveFestival(
	repo: OrganizationRepository,
	orgSlug: string,
	festivalShortName: string,
) {
	const org = await repo.findOrganizationBySlug(orgSlug);
	if (!org) throw new AppError("Organization not found.", 404);
	const festival = await repo.findFestivalByShortName(
		org.id,
		festivalShortName,
	);
	if (!festival) throw new AppError("Festival not found.", 404);
	return { org, festival };
}

async function validateClassReferences(
	repo: OrganizationRepository,
	orgId: string,
	festivalId: string,
	divisionId?: string,
	subtypeId?: string,
): Promise<void> {
	if (divisionId !== undefined) {
		const divs = await repo.listDivisions(orgId);
		if (!divs.some((d) => d.id === divisionId)) {
			throw new AppError("Division not found.", 404);
		}
	}
	if (subtypeId !== undefined) {
		const subs = await repo.listFestivalClassSubtypes(orgId, festivalId);
		if (!subs.some((s) => s.id === subtypeId)) {
			throw new AppError("Class subtype not found.", 404);
		}
	}
}

async function syncShopifyUpdates(
	shopifySync: AdminClassShopifySync,
	orgId: string,
	existing: FestivalClassConfiguration,
	input: UpdateFestivalClassInput,
	actorUid?: string,
): Promise<void> {
	if (input.price !== undefined && input.price !== existing.price) {
		await shopifySync.syncPrice(orgId, existing, input.price, actorUid);
	}
	if (input.isActive !== undefined && input.isActive !== existing.isActive) {
		await shopifySync.syncActiveStatus(
			orgId,
			existing,
			input.isActive,
			actorUid,
		);
	}
}

async function findExistingClass(
	repo: OrganizationRepository,
	orgId: string,
	festivalId: string,
	classId: string,
): Promise<FestivalClassConfiguration> {
	const existing = await repo.findFestivalClassConfigurationById(
		orgId,
		festivalId,
		classId,
	);
	if (!existing) {
		throw new AppError("Festival class not found.", 404);
	}
	return existing;
}

export class AdminClassCatalogService {
	constructor(
		readonly repository: OrganizationRepository,
		readonly shopifySync: AdminClassShopifySync,
		private readonly commerce?: ClassCapacityCommerceSource,
		private readonly classRegistrations?: Pick<
			ClassRegistrationRepository,
			"listByClass"
		>,
	) {}

	private async getDeactivationWaitlistGuard(
		existing: FestivalClassConfiguration,
	): Promise<(() => Promise<void>) | undefined> {
		const classRegistrations = this.classRegistrations;
		if (!classRegistrations) return;
		const subtypes = await this.repository.listRegistrationCatalogValues(
			existing.organizationId,
			"class_subtype",
			false,
		);
		const protectsWaitlist = subtypes.some(
			(subtype) =>
				subtype.requiredSubtypeId === existing.classSubtypeId ||
				(subtype.id === existing.classSubtypeId &&
					subtype.displayName.trim().toLowerCase() === "solo"),
		);
		if (!protectsWaitlist) return;
		return async () => {
			const registrations = await classRegistrations.listByClass(
				existing.organizationId,
				existing.id,
			);
			if (
				registrations.some(
					(row) =>
						row.state === "waitlist" ||
						row.state === "available_for_registration",
				)
			) {
				throw new AppError(
					"Resolve all waitlist entries and open offers before deactivating this class.",
					409,
					"class_waitlist_not_empty",
				);
			}
		};
	}

	async listClasses(
		orgSlug: string,
		festivalShortName: string,
		includeInactive = true,
	): Promise<FestivalClassConfiguration[]> {
		const { org, festival } = await resolveFestival(
			this.repository,
			orgSlug,
			festivalShortName,
		);
		const allClasses = await this.repository.listFestivalClassConfigurations(
			org.id,
			festival.id,
			false,
		);
		const visibleClasses = includeInactive
			? allClasses
			: allClasses.filter((cls) => cls.isActive);
		return attachCatalogPrerequisiteWarnings(
			this.repository,
			org.id,
			festival.id,
			visibleClasses,
			allClasses,
		);
	}

	async createClass(
		orgSlug: string,
		festivalShortName: string,
		rawInput: unknown,
		actorUid?: string,
	): Promise<FestivalClassConfiguration> {
		const { org, festival } = await resolveFestival(
			this.repository,
			orgSlug,
			festivalShortName,
		);
		const input = validateCreateClassInput(rawInput);
		await validateClassReferences(
			this.repository,
			org.id,
			festival.id,
			input.divisionId,
			input.classSubtypeId,
		);
		const gids = await this.shopifySync.syncNewClassProduct(
			org.id,
			festival,
			input,
			actorUid,
		);
		try {
			const created =
				await this.repository.createFestivalClassConfigurationWithCapacityAudit(
					{
						...input,
						organizationId: org.id,
						festivalId: festival.id,
						maximumPerformancePieces: input.maximumPerformancePieces ?? 1,
						capacity: input.capacity ?? DEFAULT_FESTIVAL_CLASS_CAPACITY,
						shopifyProductGid: gids.shopifyProductGid,
						shopifyVariantGid: gids.shopifyVariantGid,
					},
					actorUid,
				);
			const [withWarning] = await attachCatalogPrerequisiteWarnings(
				this.repository,
				org.id,
				festival.id,
				[created],
			);
			return withWarning ?? created;
		} catch (error) {
			await this.shopifySync.tryCleanupProductGid(
				org.id,
				gids.shopifyProductGid,
				actorUid,
			);
			throw error;
		}
	}

	async updateClass(
		orgSlug: string,
		festivalShortName: string,
		classId: string,
		rawInput: unknown,
		actorUid?: string,
	): Promise<FestivalClassConfiguration> {
		const { org, festival } = await resolveFestival(
			this.repository,
			orgSlug,
			festivalShortName,
		);
		const existing = await findExistingClass(
			this.repository,
			org.id,
			festival.id,
			classId,
		);
		const input = validateUpdateClassInput(rawInput);
		const effectiveMin = input.minimumAge ?? existing.minimumAge;
		const effectiveMax = input.maximumAge ?? existing.maximumAge;
		if (effectiveMax < effectiveMin) {
			throw new AppError(
				"Maximum age must be greater than or equal to minimum age.",
				400,
			);
		}
		const assertEmptyWaitlist =
			existing.isActive && input.isActive === false
				? await this.getDeactivationWaitlistGuard(existing)
				: undefined;
		await assertEmptyWaitlist?.();
		await syncShopifyUpdates(
			this.shopifySync,
			org.id,
			existing,
			input,
			actorUid,
		);
		const commerce = this.commerce;
		let updated: FestivalClassConfiguration;
		try {
			updated =
				await this.repository.updateFestivalClassConfigurationWithCapacityAudit(
					{
						...input,
						id: classId,
						organizationId: org.id,
						festivalId: festival.id,
					},
					actorUid,
					commerce
						? () => commerce.countConfirmedClassEntitlements(org.id, classId)
						: undefined,
					assertEmptyWaitlist,
				);
		} catch (error) {
			if (
				error instanceof AppError &&
				error.code === "class_waitlist_not_empty"
			) {
				await syncShopifyUpdates(
					this.shopifySync,
					org.id,
					{
						...existing,
						isActive: false,
						price: input.price ?? existing.price,
					},
					{ isActive: true, price: existing.price },
					actorUid,
				);
			}
			throw error;
		}
		const [withWarning] = await attachCatalogPrerequisiteWarnings(
			this.repository,
			org.id,
			festival.id,
			[updated],
		);
		return withWarning ?? updated;
	}

	async getClassCapacityStatus(
		orgSlug: string,
		festivalShortName: string,
		classId: string,
	): Promise<ClassCapacityStatus> {
		const { org, festival } = await resolveFestival(
			this.repository,
			orgSlug,
			festivalShortName,
		);
		const existing = await findExistingClass(
			this.repository,
			org.id,
			festival.id,
			classId,
		);
		const placedCount = this.commerce
			? await this.commerce.countConfirmedClassEntitlements(org.id, classId)
			: 0;
		return evaluateClassCapacityStatus(existing.capacity, placedCount);
	}

	async listClassCapacityAudits(
		orgSlug: string,
		festivalShortName: string,
		classId: string,
	): Promise<FestivalClassCapacityAuditRecord[]> {
		const { org, festival } = await resolveFestival(
			this.repository,
			orgSlug,
			festivalShortName,
		);
		await findExistingClass(this.repository, org.id, festival.id, classId);
		return this.repository.listFestivalClassCapacityAudits(org.id, classId);
	}

	async deactivateClass(
		orgSlug: string,
		festivalShortName: string,
		classId: string,
		actorUid?: string,
	): Promise<FestivalClassConfiguration> {
		return this.updateClass(
			orgSlug,
			festivalShortName,
			classId,
			{ isActive: false },
			actorUid,
		);
	}

	async reactivateClass(
		orgSlug: string,
		festivalShortName: string,
		classId: string,
		actorUid?: string,
	): Promise<FestivalClassConfiguration> {
		return this.updateClass(
			orgSlug,
			festivalShortName,
			classId,
			{ isActive: true },
			actorUid,
		);
	}
}
