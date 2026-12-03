import {
	AppError,
	type ClassEntitlement,
	type ClassRegistrationRecord,
	type EvaluatePurchaseEligibilityResponse,
	evaluatePurchaseEligibility,
	type FestivalClassConfiguration,
	type FestivalRecord,
	isFestivalRegistrationOpen,
	type ProposedPurchaseLineItem,
	type PurchaseEligibilityMode,
	type RegistrationCatalogValue,
} from "@festival/common";
import type { ClassRegistrationRepository } from "../class-registration/index.js";
import { buildEligibilityRejectionError } from "./class-checkout-validation-helpers.js";
import type {
	CheckoutCatalogReadPort,
	CheckoutChildRecord,
	CheckoutCommerceReadPort,
	CheckoutCustomerIdentityPort,
	CheckoutOrganizationReadPort,
} from "./ports.js";

export type EligibilityClassRegistrationReadPort = Pick<
	ClassRegistrationRepository,
	"listByParent"
>;

export interface EvaluatePurchaseEligibilityInput {
	organizationId: string;
	customerId: string;
	festivalId?: string;
	festivalShortName?: string;
	items: ProposedPurchaseLineItem[];
	mode?: PurchaseEligibilityMode;
}

export interface EligibilityLookups {
	children?: Map<string, CheckoutChildRecord>;
	festival?: FestivalRecord;
	isRegistrationOpen?: boolean;
	classes?: FestivalClassConfiguration[];
	subtypes?: RegistrationCatalogValue[];
	entitlements?: ClassEntitlement[];
	classRegistrations?: ClassRegistrationRecord[];
}

function registrationToConfirmedEntitlement(
	reg: ClassRegistrationRecord,
): ClassEntitlement {
	return {
		id: reg.id,
		organizationId: reg.organizationId,
		festivalId: reg.festivalId,
		festivalClassId: reg.festivalClassId,
		parentCustomerId: reg.parentCustomerId,
		childId: reg.childId,
		checkoutIntentId: reg.checkoutIntentId ?? "",
		checkoutIntentLineId: reg.checkoutIntentLineId,
		shopifyOrderGid: reg.shopifyOrderGid ?? "",
		shopifyOrderLineGid: reg.shopifyOrderLineGid ?? "",
		paidAmountCents: reg.paidAmountCents ?? 0,
		paidCurrencyCode: reg.paidCurrencyCode ?? "USD",
		status: "confirmed",
		admittedCartReference: reg.admittedCartReference,
		capacityAtAllocation: reg.capacityAtAllocation,
		placedCountBeforeAllocation: reg.placedCountBeforeAllocation,
		createdAt: reg.createdAt,
		updatedAt: reg.updatedAt,
	};
}

function mergeRegisteredEntitlements(
	baseEntitlements: ClassEntitlement[],
	registrations: ClassRegistrationRecord[],
): ClassEntitlement[] {
	if (registrations.length === 0) return baseEntitlements;
	const merged = [...baseEntitlements];
	const existingIds = new Set(baseEntitlements.map((e) => e.id));
	const existingOrderLines = new Set(
		baseEntitlements.map((e) => e.shopifyOrderLineGid).filter(Boolean),
	);
	const confirmedKeys = new Set(
		baseEntitlements
			.filter((e) => e.status === "confirmed")
			.map((e) => `${e.festivalId}:${e.festivalClassId}:${e.childId}`),
	);
	for (const reg of registrations) {
		if (reg.state !== "registered") continue;
		const key = `${reg.festivalId}:${reg.festivalClassId}:${reg.childId}`;
		if (
			existingIds.has(reg.id) ||
			confirmedKeys.has(key) ||
			(reg.shopifyOrderLineGid &&
				existingOrderLines.has(reg.shopifyOrderLineGid))
		) {
			continue;
		}
		merged.push(registrationToConfirmedEntitlement(reg));
		existingIds.add(reg.id);
		confirmedKeys.add(key);
		if (reg.shopifyOrderLineGid) {
			existingOrderLines.add(reg.shopifyOrderLineGid);
		}
	}
	return merged;
}

function applyOfferedRegistrationBypasses(
	items: ProposedPurchaseLineItem[],
	registrations: ClassRegistrationRecord[],
	parentCustomerId: string,
	festivalId: string,
): ProposedPurchaseLineItem[] {
	if (registrations.length === 0) return items;
	const offeredById = new Map<string, ClassRegistrationRecord>();
	for (const reg of registrations) {
		if (
			reg.state === "available_for_registration" &&
			reg.parentCustomerId === parentCustomerId &&
			reg.festivalId === festivalId
		) {
			offeredById.set(reg.id, reg);
		}
	}
	if (offeredById.size === 0) return items;
	return items.map((item) => {
		if (item.bypassWindowAndCapacity) return item;
		const registrationId = item.classRegistrationId?.trim();
		if (!registrationId) return item;
		const matched = offeredById.get(registrationId);
		if (
			matched &&
			matched.childId === item.childId &&
			matched.festivalClassId === item.festivalClassId
		) {
			return { ...item, bypassWindowAndCapacity: true };
		}
		return item;
	});
}

export class ClassEligibilityService {
	private readonly now: () => Date;

	constructor(
		private readonly organizations: CheckoutOrganizationReadPort,
		private readonly catalog: CheckoutCatalogReadPort,
		private readonly customers: CheckoutCustomerIdentityPort,
		private readonly commerce?: CheckoutCommerceReadPort,
		now: () => Date = () => new Date(),
		private readonly classRegistrations?: EligibilityClassRegistrationReadPort,
	) {
		this.now = now;
	}

	async evaluateEligibility(
		input: EvaluatePurchaseEligibilityInput,
		preloaded?: EligibilityLookups,
	): Promise<EvaluatePurchaseEligibilityResponse> {
		if (!input.customerId?.trim()) {
			throw new AppError("Customer ID is required.", 400);
		}
		if (!input.items || input.items.length === 0) {
			return { isEligible: true, eligible: true, results: [], items: [] };
		}
		const uniqueChildIds = Array.from(
			new Set(input.items.map((item) => item.childId)),
		);
		await this.verifyOwnedChildren(
			input.organizationId,
			input.customerId,
			uniqueChildIds,
			preloaded?.children,
		);
		const targetFestival =
			preloaded?.festival ??
			(await this.resolveTargetFestival(
				input.organizationId,
				input.festivalId,
				input.festivalShortName,
			));
		const isRegistrationOpen =
			preloaded?.isRegistrationOpen ??
			(await this.computeRegistrationOpen(
				input.organizationId,
				targetFestival,
			));
		const { classes, subtypes, activeEntitlements, parentRegistrations } =
			await this.loadEligibilityResources(
				input,
				targetFestival.id,
				uniqueChildIds,
				preloaded,
			);
		const resolvedItems = applyOfferedRegistrationBypasses(
			input.items,
			parentRegistrations,
			input.customerId,
			targetFestival.id,
		);
		return evaluatePurchaseEligibility({
			organizationId: input.organizationId,
			festivalId: targetFestival.id,
			items: resolvedItems,
			classes,
			subtypes,
			activeEntitlements,
			isRegistrationOpen,
			mode: input.mode,
		});
	}

	private async loadEligibilityResources(
		input: EvaluatePurchaseEligibilityInput,
		festivalId: string,
		uniqueChildIds: string[],
		preloaded?: EligibilityLookups,
	) {
		const uniqueClassIds = Array.from(
			new Set(input.items.map((item) => item.festivalClassId)),
		);
		const [initialClasses, subtypes, legacyEntitlements, parentRegistrations] =
			await Promise.all([
				preloaded?.classes
					? Promise.resolve(preloaded.classes)
					: this.loadClasses(input.organizationId, festivalId, uniqueClassIds),
				preloaded?.subtypes
					? Promise.resolve(preloaded.subtypes)
					: this.catalog.listRegistrationCatalogValues(
							input.organizationId,
							"class_subtype",
							false,
						),
				preloaded?.entitlements
					? Promise.resolve(preloaded.entitlements)
					: this.loadEntitlements(
							input.organizationId,
							festivalId,
							uniqueClassIds,
							uniqueChildIds,
						),
				preloaded?.classRegistrations
					? Promise.resolve(preloaded.classRegistrations)
					: this.loadParentRegistrations(
							input.organizationId,
							input.customerId,
							festivalId,
						),
			]);
		const activeEntitlements = mergeRegisteredEntitlements(
			legacyEntitlements,
			parentRegistrations,
		);
		const classes = await this.collectEligibilityClasses(
			input.organizationId,
			festivalId,
			initialClasses,
			subtypes,
			activeEntitlements,
		);
		return {
			classes,
			subtypes,
			activeEntitlements,
			parentRegistrations,
		};
	}

	private async collectEligibilityClasses(
		organizationId: string,
		festivalId: string,
		initialClasses: FestivalClassConfiguration[],
		subtypes: RegistrationCatalogValue[],
		activeEntitlements: ClassEntitlement[],
	): Promise<FestivalClassConfiguration[]> {
		const classesById = new Map<string, FestivalClassConfiguration>();
		for (const item of initialClasses) {
			classesById.set(item.id, item);
		}
		const subtypeIdsWithPrerequisite = new Set(
			subtypes
				.filter((s) => Boolean(s.requiredSubtypeId?.trim()))
				.map((s) => s.id),
		);
		const needsPrerequisiteClasses =
			subtypeIdsWithPrerequisite.size > 0 &&
			initialClasses.some(
				(cls) =>
					cls.classSubtypeId &&
					subtypeIdsWithPrerequisite.has(cls.classSubtypeId),
			);
		if (
			needsPrerequisiteClasses &&
			typeof this.catalog.listFestivalClassConfigurations === "function"
		) {
			const festivalClasses =
				await this.catalog.listFestivalClassConfigurations(
					organizationId,
					festivalId,
					true,
				);
			for (const item of festivalClasses) {
				if (!classesById.has(item.id)) classesById.set(item.id, item);
			}
		}
		const extraClassIds = Array.from(
			new Set(
				activeEntitlements
					.map((ent) => ent.festivalClassId)
					.filter((id) => !classesById.has(id)),
			),
		);
		const extraClasses =
			extraClassIds.length > 0
				? await this.loadClasses(organizationId, festivalId, extraClassIds)
				: [];
		for (const item of extraClasses) {
			if (!classesById.has(item.id)) classesById.set(item.id, item);
		}
		return Array.from(classesById.values());
	}

	private async loadParentRegistrations(
		organizationId: string,
		parentCustomerId: string,
		festivalId: string,
	): Promise<ClassRegistrationRecord[]> {
		if (!this.classRegistrations) return [];
		return this.classRegistrations.listByParent(
			organizationId,
			parentCustomerId,
			festivalId,
		);
	}

	private async verifyOwnedChildren(
		organizationId: string,
		customerId: string,
		childIds: string[],
		preloaded?: Map<string, CheckoutChildRecord>,
	): Promise<void> {
		if (preloaded) {
			for (const id of childIds) {
				if (!preloaded.has(id)) {
					throw new AppError("Child not found.", 404);
				}
			}
			return;
		}
		const fetched = this.customers.findChildrenByIds
			? await this.customers.findChildrenByIds(
					organizationId,
					customerId,
					childIds,
				)
			: await this.customers.listChildren(organizationId, customerId);
		const owned = new Set(fetched.map((c) => c.id));
		for (const id of childIds) {
			if (!owned.has(id)) {
				throw new AppError("Child not found.", 404);
			}
		}
	}

	private async resolveTargetFestival(
		organizationId: string,
		festivalId?: string,
		festivalShortName?: string,
	): Promise<FestivalRecord> {
		if (festivalShortName?.trim()) {
			const byShort = await this.catalog.findFestivalByShortName(
				organizationId,
				festivalShortName.trim(),
			);
			if (byShort) return byShort;
		}
		const festivals = await this.catalog.listFestivals(organizationId);
		const found = festivalId
			? festivals.find((f) => f.id === festivalId)
			: (festivals.find((f) => f.isPrimary) ?? festivals[0]);
		if (!found) {
			throw new AppError("Festival not found.", 404);
		}
		return found;
	}

	private async computeRegistrationOpen(
		organizationId: string,
		festival: FestivalRecord,
	): Promise<boolean> {
		const timezone =
			(await this.organizations.getOrganizationTimezone(organizationId)) ||
			"UTC";
		return isFestivalRegistrationOpen(festival, this.now(), timezone);
	}

	private async loadClasses(
		organizationId: string,
		festivalId: string,
		classIds: string[],
	): Promise<FestivalClassConfiguration[]> {
		if (classIds.length === 0) return [];
		if (this.catalog.findFestivalClassConfigurationsByIds) {
			return this.catalog.findFestivalClassConfigurationsByIds(
				organizationId,
				festivalId,
				classIds,
			);
		}
		return this.catalog.listFestivalClassConfigurations(
			organizationId,
			festivalId,
			false,
		);
	}

	private async loadEntitlements(
		organizationId: string,
		festivalId: string,
		classIds: string[],
		childIds: string[],
	): Promise<ClassEntitlement[]> {
		if (!this.commerce) return [];
		const [byClasses, byChildren] = await Promise.all([
			this.commerce.listClassEntitlements({
				organizationId,
				festivalId,
				festivalClassIds: classIds,
			}),
			childIds.length > 0
				? this.commerce.listClassEntitlements({
						organizationId,
						festivalId,
						childIds,
					})
				: Promise.resolve([]),
		]);
		const merged = new Map<string, ClassEntitlement>();
		for (const item of [...byClasses, ...byChildren]) {
			merged.set(item.id, item);
		}
		return Array.from(merged.values());
	}
}

export { buildEligibilityRejectionError };
