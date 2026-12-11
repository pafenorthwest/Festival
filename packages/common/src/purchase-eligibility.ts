import type {
	ClassEntitlement,
	ClassEntitlementStatus,
} from "./entitlements.js";
import type {
	ClassAvailabilityStatus,
	FestivalClassConfiguration,
	RegistrationCatalogValue,
} from "./organization.js";
import type { RepertoirePiece } from "./registration.js";

export const ELIGIBILITY_REASON_CODES = [
	"AVAILABLE",
	"ALREADY_REGISTERED",
	"MISSING_PREREQUISITE",
	"REGISTRATION_CLOSED",
	"CLASS_NOT_AVAILABLE",
	"SOLD_OUT",
] as const;

export type EligibilityReasonCode = (typeof ELIGIBILITY_REASON_CODES)[number];

export function isEligibilityReasonCode(
	value: unknown,
): value is EligibilityReasonCode {
	return (
		typeof value === "string" &&
		ELIGIBILITY_REASON_CODES.includes(value as EligibilityReasonCode)
	);
}

export interface SubtypeDependencyDescriptor {
	requiredSubtypeId: string;
	requiredSubtypeName?: string;
	divisionId?: string;
	minimumAge?: number;
	maximumAge?: number;
	classSubtypeId?: string;
	festivalClassId?: string;
	matchingClassIds?: string[];
	matchingClassNames?: string[];
	satisfiedBy?: "entitlement" | "proposed_item";
	sourceFestivalClassId?: string;
	sourceLineItemId?: string;
}

export interface ProposedPurchaseLineItem {
	id?: string;
	classRegistrationId?: string;
	childId: string;
	festivalClassId: string;
	teacherId?: string;
	accompanistId?: string | null;
	pieces?: RepertoirePiece[];
	isCandidate?: boolean;
	bypassWindowAndCapacity?: boolean;
}

export interface ClassEligibilityResult {
	childId: string;
	festivalClassId: string;
	eligible: boolean;
	isEligible: boolean;
	reasonCode: EligibilityReasonCode;
	message?: string;
	availability?: ClassAvailabilityStatus;
	capacity?: number;
	placedCount?: number;
	dependencyDescriptor?: SubtypeDependencyDescriptor;
	missingPrerequisite?: SubtypeDependencyDescriptor;
	satisfiedPrerequisites?: SubtypeDependencyDescriptor[];
	lineItemId?: string;
	waitlistEligible?: boolean;
	waitlistRequiredPrerequisite?: SubtypeDependencyDescriptor;
}

export type PurchaseEligibilityItemResult = ClassEligibilityResult;

export type PurchaseEligibilityMode = "cart" | "advisory";

export interface EvaluatePurchaseEligibilityInput {
	organizationId: string;
	festivalId: string;
	items: ProposedPurchaseLineItem[];
	classes:
		| Map<string, FestivalClassConfiguration>
		| FestivalClassConfiguration[];
	subtypes: Map<string, RegistrationCatalogValue> | RegistrationCatalogValue[];
	activeEntitlements: ClassEntitlement[];
	activeWaitlistEntries?: ReadonlyArray<{
		childId: string;
		festivalClassId: string;
	}>;
	isRegistrationOpen?: boolean;
	mode?: PurchaseEligibilityMode;
}

export interface EvaluatePurchaseEligibilityResponse {
	isEligible: boolean;
	eligible: boolean;
	results: ClassEligibilityResult[];
	items: ClassEligibilityResult[];
}

export interface ClassCheckoutLineItemInput
	extends Omit<ProposedPurchaseLineItem, "isCandidate"> {
	id?: string;
	classRegistrationId?: string;
	festivalClassId: string;
	classId?: string;
	childId: string;
	teacherId: string;
	instrumentId?: string;
	accompanistId?: string | null;
	pieces: RepertoirePiece[];
	isCandidate?: never;
}

export interface StartMultiLineClassCheckoutInput {
	organizationId: string;
	festivalId?: string;
	festivalShortName?: string;
	customerId: string;
	sessionId: string;
	idempotencyKey: string;
	buyerAccessToken: string;
	integrationVersion?: string | number;
	items: ClassCheckoutLineItemInput[];
}

interface EvaluationContext {
	organizationId: string;
	festivalId: string;
	isRegistrationOpen: boolean;
	classesMap: Map<string, FestivalClassConfiguration>;
	subtypesMap: Map<string, RegistrationCatalogValue>;
	activeEntitlements: ClassEntitlement[];
	activeWaitlistEntries?: ReadonlyArray<{
		childId: string;
		festivalClassId: string;
	}>;
	items: ProposedPurchaseLineItem[];
}

function normalizeClasses(
	classes:
		| Map<string, FestivalClassConfiguration>
		| FestivalClassConfiguration[],
): Map<string, FestivalClassConfiguration> {
	if (classes instanceof Map) return classes;
	const map = new Map<string, FestivalClassConfiguration>();
	for (const cls of classes) {
		map.set(cls.id, cls);
	}
	return map;
}

function normalizeSubtypes(
	subtypes: Map<string, RegistrationCatalogValue> | RegistrationCatalogValue[],
): Map<string, RegistrationCatalogValue> {
	if (subtypes instanceof Map) return subtypes;
	const map = new Map<string, RegistrationCatalogValue>();
	for (const sub of subtypes) {
		map.set(sub.id, sub);
	}
	return map;
}

function isActiveEntitlement(status: ClassEntitlementStatus): boolean {
	return status !== "cancelled" && status !== "revoked";
}

export function isPlacedEntitlement(status: ClassEntitlementStatus): boolean {
	return status === "confirmed";
}

export function countPlacedEntitlementsForClass(
	entitlements: readonly ClassEntitlement[],
	organizationId: string,
	festivalId: string,
	festivalClassId: string,
): number {
	return entitlements.filter(
		(e) =>
			e.organizationId === organizationId &&
			e.festivalId === festivalId &&
			e.festivalClassId === festivalClassId &&
			isPlacedEntitlement(e.status),
	).length;
}

export function matchesDivisionAndAge(
	candidate: Pick<
		FestivalClassConfiguration,
		"divisionId" | "minimumAge" | "maximumAge"
	>,
	target: Pick<
		FestivalClassConfiguration,
		"divisionId" | "minimumAge" | "maximumAge"
	>,
): boolean {
	return (
		candidate.divisionId === target.divisionId &&
		candidate.minimumAge === target.minimumAge &&
		candidate.maximumAge === target.maximumAge
	);
}

function hasEntitlementPrerequisite(
	targetClass: FestivalClassConfiguration,
	requiredSubtypeId: string,
	childId: string,
	ctx: EvaluationContext,
): boolean {
	return ctx.activeEntitlements.some((entitlement) => {
		if (
			entitlement.organizationId !== ctx.organizationId ||
			entitlement.festivalId !== ctx.festivalId ||
			entitlement.childId !== childId ||
			entitlement.status !== "confirmed"
		) {
			return false;
		}
		const prereqClass = ctx.classesMap.get(entitlement.festivalClassId);
		if (!prereqClass) return false;
		return (
			prereqClass.classSubtypeId === requiredSubtypeId &&
			matchesDivisionAndAge(prereqClass, targetClass)
		);
	});
}

function hasProposedItemPrerequisite(
	targetClass: FestivalClassConfiguration,
	requiredSubtypeId: string,
	childId: string,
	itemIndex: number,
	ctx: EvaluationContext,
): boolean {
	return ctx.items.some((otherItem, otherIndex) => {
		if (otherIndex === itemIndex || otherItem.childId !== childId) {
			return false;
		}
		const otherClass = ctx.classesMap.get(otherItem.festivalClassId);
		if (!otherClass?.isActive) return false;
		if (
			otherClass.organizationId !== ctx.organizationId ||
			otherClass.festivalId !== ctx.festivalId
		) {
			return false;
		}
		return (
			otherClass.classSubtypeId === requiredSubtypeId &&
			matchesDivisionAndAge(otherClass, targetClass)
		);
	});
}

function hasWaitlistPrerequisite(
	ctx: EvaluationContext,
	item: ProposedPurchaseLineItem,
	targetClass: FestivalClassConfiguration,
	requiredSubtypeId: string,
): boolean {
	if (!ctx.activeWaitlistEntries || ctx.activeWaitlistEntries.length === 0) {
		return false;
	}
	return ctx.activeWaitlistEntries.some((entry) => {
		if (entry.childId !== item.childId) return false;
		const prereqClass = ctx.classesMap.get(entry.festivalClassId);
		if (!prereqClass?.isActive) return false;
		return (
			prereqClass.organizationId === ctx.organizationId &&
			prereqClass.festivalId === ctx.festivalId &&
			prereqClass.classSubtypeId === requiredSubtypeId &&
			matchesDivisionAndAge(prereqClass, targetClass)
		);
	});
}

function buildDependencyDescriptor(
	targetClass: FestivalClassConfiguration,
	requiredSubtypeId: string,
	ctx: EvaluationContext,
): SubtypeDependencyDescriptor {
	const requiredSubtype = ctx.subtypesMap.get(requiredSubtypeId);
	const matchingClasses: FestivalClassConfiguration[] = [];
	for (const candidate of ctx.classesMap.values()) {
		if (
			candidate.isActive &&
			candidate.organizationId === ctx.organizationId &&
			candidate.festivalId === ctx.festivalId &&
			candidate.classSubtypeId === requiredSubtypeId &&
			matchesDivisionAndAge(candidate, targetClass)
		) {
			matchingClasses.push(candidate);
		}
	}
	return {
		requiredSubtypeId,
		requiredSubtypeName: requiredSubtype?.displayName,
		divisionId: targetClass.divisionId,
		minimumAge: targetClass.minimumAge,
		maximumAge: targetClass.maximumAge,
		classSubtypeId: targetClass.classSubtypeId,
		festivalClassId: targetClass.id,
		...(matchingClasses.length > 0
			? {
					matchingClassIds: matchingClasses.map((c) => c.id),
					matchingClassNames: matchingClasses.map((c) => c.displayName),
				}
			: {}),
	};
}

function checkDuplicateRegistration(
	item: ProposedPurchaseLineItem,
	itemIndex: number,
	ctx: EvaluationContext,
): ClassEligibilityResult | null {
	const isLinkedRegistration = Boolean(
		item.classRegistrationId || item.bypassWindowAndCapacity,
	);
	const hasEntitlement = ctx.activeEntitlements.some(
		(e) =>
			e.childId === item.childId &&
			e.festivalClassId === item.festivalClassId &&
			(isLinkedRegistration
				? isPlacedEntitlement(e.status)
				: isActiveEntitlement(e.status)),
	);
	if (hasEntitlement) {
		return {
			childId: item.childId,
			festivalClassId: item.festivalClassId,
			eligible: false,
			isEligible: false,
			reasonCode: "ALREADY_REGISTERED",
			message: "Performer is already registered for this class.",
			...(item.id ? { lineItemId: item.id } : {}),
		};
	}

	const isDuplicateInItems = ctx.items
		.slice(0, itemIndex)
		.some(
			(prev) =>
				prev.childId === item.childId &&
				prev.festivalClassId === item.festivalClassId,
		);
	if (isDuplicateInItems) {
		return {
			childId: item.childId,
			festivalClassId: item.festivalClassId,
			eligible: false,
			isEligible: false,
			reasonCode: "ALREADY_REGISTERED",
			message:
				"Duplicate class registration for the same performer in this request.",
			...(item.id ? { lineItemId: item.id } : {}),
		};
	}
	return null;
}

function getClassCapacityMetadata(
	targetClass: FestivalClassConfiguration,
	ctx: EvaluationContext,
): {
	availability: ClassAvailabilityStatus;
	capacity: number;
	placedCount: number;
} | null {
	if (targetClass.capacity === undefined || targetClass.capacity === null) {
		return null;
	}
	const activeCount = ctx.activeEntitlements.filter(
		(e) =>
			e.festivalClassId === targetClass.id && isPlacedEntitlement(e.status),
	).length;
	return {
		availability:
			targetClass.capacity <= 0 || activeCount >= targetClass.capacity
				? "waitlist"
				: "open",
		capacity: targetClass.capacity,
		placedCount: activeCount,
	};
}

function checkCapacitySoldOut(
	targetClass: FestivalClassConfiguration,
	item: ProposedPurchaseLineItem,
	itemIndex: number,
	ctx: EvaluationContext,
): ClassEligibilityResult | null {
	const capacityMetadata = getClassCapacityMetadata(targetClass, ctx);
	if (!capacityMetadata) {
		return null;
	}
	const itemsAheadCount = ctx.items
		.slice(0, itemIndex)
		.filter((prev) => prev.festivalClassId === targetClass.id).length;

	if (
		targetClass.capacity <= 0 ||
		capacityMetadata.placedCount + itemsAheadCount >= targetClass.capacity
	) {
		return {
			childId: item.childId,
			festivalClassId: item.festivalClassId,
			eligible: false,
			isEligible: false,
			reasonCode: "SOLD_OUT",
			message: "Class capacity is full.",
			availability: "waitlist",
			capacity: capacityMetadata.capacity,
			placedCount: capacityMetadata.placedCount,
			waitlistEligible: true,
			...(item.id ? { lineItemId: item.id } : {}),
		};
	}
	return null;
}

function evaluateItemEligibility(
	item: ProposedPurchaseLineItem,
	itemIndex: number,
	ctx: EvaluationContext,
): ClassEligibilityResult {
	const targetClass = ctx.classesMap.get(item.festivalClassId);
	const isTargetValid = Boolean(
		targetClass?.isActive &&
			targetClass.organizationId === ctx.organizationId &&
			targetClass.festivalId === ctx.festivalId,
	);
	const capacityMetadata =
		isTargetValid && targetClass
			? getClassCapacityMetadata(targetClass, ctx)
			: null;

	if (!item.bypassWindowAndCapacity && !ctx.isRegistrationOpen) {
		return {
			childId: item.childId,
			festivalClassId: item.festivalClassId,
			eligible: false,
			isEligible: false,
			reasonCode: "REGISTRATION_CLOSED",
			message: "Registration is closed for this festival.",
			...(capacityMetadata ?? {}),
			...(item.id ? { lineItemId: item.id } : {}),
		};
	}

	if (!isTargetValid || !targetClass) {
		return {
			childId: item.childId,
			festivalClassId: item.festivalClassId,
			eligible: false,
			isEligible: false,
			reasonCode: "CLASS_NOT_AVAILABLE",
			message: "Class is not available or inactive.",
			...(item.id ? { lineItemId: item.id } : {}),
		};
	}

	const duplicateResult = checkDuplicateRegistration(item, itemIndex, ctx);
	if (duplicateResult) {
		return capacityMetadata
			? { ...duplicateResult, ...capacityMetadata }
			: duplicateResult;
	}

	const subtype = ctx.subtypesMap.get(targetClass.classSubtypeId);
	const requiredSubtypeId = subtype?.requiredSubtypeId?.trim();
	let dependencyDescriptor: SubtypeDependencyDescriptor | undefined;
	let satisfiedPrerequisites: SubtypeDependencyDescriptor[] | undefined;

	if (requiredSubtypeId) {
		const descriptor = buildDependencyDescriptor(
			targetClass,
			requiredSubtypeId,
			ctx,
		);
		const satisfiedByEntitlement = hasEntitlementPrerequisite(
			targetClass,
			requiredSubtypeId,
			item.childId,
			ctx,
		);
		const satisfiedByProposed = hasProposedItemPrerequisite(
			targetClass,
			requiredSubtypeId,
			item.childId,
			itemIndex,
			ctx,
		);
		if (!satisfiedByEntitlement && !satisfiedByProposed) {
			const hasWaitlistPrereq = hasWaitlistPrerequisite(
				ctx,
				item,
				targetClass,
				requiredSubtypeId,
			);
			return {
				childId: item.childId,
				festivalClassId: item.festivalClassId,
				eligible: false,
				isEligible: false,
				reasonCode: "MISSING_PREREQUISITE",
				message: `Missing prerequisite: class requires subtype "${descriptor.requiredSubtypeName ?? requiredSubtypeId}" in the same division and age group.`,
				waitlistEligible: hasWaitlistPrereq,
				...(capacityMetadata ?? {}),
				dependencyDescriptor: descriptor,
				missingPrerequisite: descriptor,
				...(item.id ? { lineItemId: item.id } : {}),
			};
		}

		dependencyDescriptor = descriptor;
		const satisfiedList: SubtypeDependencyDescriptor[] = [];
		if (satisfiedByEntitlement) {
			satisfiedList.push({
				...descriptor,
				satisfiedBy: "entitlement",
			});
		}
		if (satisfiedByProposed) {
			for (let otherIdx = 0; otherIdx < ctx.items.length; otherIdx++) {
				if (otherIdx === itemIndex) continue;
				const otherItem = ctx.items[otherIdx];
				if (otherItem.childId !== item.childId) continue;
				const otherClass = ctx.classesMap.get(otherItem.festivalClassId);
				if (!otherClass?.isActive) continue;
				if (
					otherClass.organizationId !== ctx.organizationId ||
					otherClass.festivalId !== ctx.festivalId
				) {
					continue;
				}
				if (
					otherClass.classSubtypeId === requiredSubtypeId &&
					matchesDivisionAndAge(otherClass, targetClass)
				) {
					satisfiedList.push({
						...descriptor,
						satisfiedBy: "proposed_item",
						sourceFestivalClassId: otherItem.festivalClassId,
						sourceLineItemId: otherItem.id,
					});
				}
			}
		}
		satisfiedPrerequisites = satisfiedList;
	}

	if (!item.bypassWindowAndCapacity) {
		const soldOutResult = checkCapacitySoldOut(
			targetClass,
			item,
			itemIndex,
			ctx,
		);
		if (soldOutResult) {
			if (
				dependencyDescriptor &&
				!satisfiedPrerequisites?.some(
					(entry) => entry.satisfiedBy === "entitlement",
				) &&
				!hasWaitlistPrerequisite(
					ctx,
					item,
					targetClass,
					dependencyDescriptor.requiredSubtypeId,
				)
			) {
				return {
					...soldOutResult,
					waitlistRequiredPrerequisite: dependencyDescriptor,
				};
			}
			return soldOutResult;
		}
	}

	return {
		childId: item.childId,
		festivalClassId: item.festivalClassId,
		eligible: true,
		isEligible: true,
		reasonCode: "AVAILABLE",
		message: "Class is available for registration.",
		...(capacityMetadata ?? {}),
		...(dependencyDescriptor ? { dependencyDescriptor } : {}),
		...(satisfiedPrerequisites && satisfiedPrerequisites.length > 0
			? { satisfiedPrerequisites }
			: {}),
		...(item.id ? { lineItemId: item.id } : {}),
	};
}

export function isCandidateLineItem(item: ProposedPurchaseLineItem): boolean {
	return Boolean(
		item.isCandidate ||
			(typeof item.id === "string" &&
				(item.id.startsWith("candidate:") ||
					item.id.startsWith("candidate_") ||
					item.id.startsWith("candidate-"))),
	);
}

export function stripCandidateMarker<T extends ProposedPurchaseLineItem>(
	item: T,
): T {
	const { isCandidate: _candidate, id, ...rest } = item;
	let cleanedId: string | undefined = id;
	if (
		typeof cleanedId === "string" &&
		(cleanedId.startsWith("candidate:") ||
			cleanedId.startsWith("candidate_") ||
			cleanedId.startsWith("candidate-"))
	) {
		cleanedId = cleanedId.replace(/^candidate[:_-]/, "");
		if (!cleanedId) {
			cleanedId = undefined;
		}
	}
	return {
		...rest,
		...(cleanedId !== undefined ? { id: cleanedId } : {}),
	} as T;
}

function evaluateCartPurchaseEligibility(
	input: EvaluatePurchaseEligibilityInput,
): EvaluatePurchaseEligibilityResponse {
	const cartItems = input.items.map(stripCandidateMarker);
	const baseCtx: EvaluationContext = {
		organizationId: input.organizationId,
		festivalId: input.festivalId,
		isRegistrationOpen: input.isRegistrationOpen !== false,
		classesMap: normalizeClasses(input.classes),
		subtypesMap: normalizeSubtypes(input.subtypes),
		activeEntitlements: input.activeEntitlements,
		activeWaitlistEntries: input.activeWaitlistEntries,
		items: cartItems,
	};
	const results = cartItems.map((item, index) =>
		evaluateItemEligibility(item, index, baseCtx),
	);
	const isEligible =
		(cartItems.length > 0 || baseCtx.isRegistrationOpen) &&
		results.every((r) => r.reasonCode === "AVAILABLE" && r.isEligible);
	return { isEligible, eligible: isEligible, results, items: results };
}

function evaluateAdvisoryCandidateEligibility(
	input: EvaluatePurchaseEligibilityInput,
): EvaluatePurchaseEligibilityResponse {
	const baseCtx: EvaluationContext = {
		organizationId: input.organizationId,
		festivalId: input.festivalId,
		isRegistrationOpen: input.isRegistrationOpen !== false,
		classesMap: normalizeClasses(input.classes),
		subtypesMap: normalizeSubtypes(input.subtypes),
		activeEntitlements: input.activeEntitlements,
		activeWaitlistEntries: input.activeWaitlistEntries,
		items: input.items,
	};

	if (!input.items.some(isCandidateLineItem)) {
		const results = input.items.map((item, index) =>
			evaluateItemEligibility(item, index, baseCtx),
		);
		const isEligible =
			(input.items.length > 0 || baseCtx.isRegistrationOpen) &&
			results.every((r) => r.reasonCode === "AVAILABLE");
		return { isEligible, eligible: isEligible, results, items: results };
	}

	const cartItems = input.items.filter((item) => !isCandidateLineItem(item));
	const cartCtx: EvaluationContext = { ...baseCtx, items: cartItems };

	const results = input.items.map((item) => {
		if (isCandidateLineItem(item)) {
			const candidateCtx: EvaluationContext = {
				...baseCtx,
				items: [...cartItems, item],
			};
			return evaluateItemEligibility(item, cartItems.length, candidateCtx);
		}
		return evaluateItemEligibility(item, cartItems.indexOf(item), cartCtx);
	});

	const nonCandidates = results.filter(
		(_, i) => !isCandidateLineItem(input.items[i]),
	);
	const isEligible =
		(input.items.length > 0 || baseCtx.isRegistrationOpen) &&
		(nonCandidates.length > 0
			? nonCandidates.every((r) => r.reasonCode === "AVAILABLE")
			: results.every((r) => r.reasonCode === "AVAILABLE"));

	return { isEligible, eligible: isEligible, results, items: results };
}

export function evaluatePurchaseEligibility(
	input: EvaluatePurchaseEligibilityInput,
): EvaluatePurchaseEligibilityResponse {
	if (input.mode === "advisory") {
		return evaluateAdvisoryCandidateEligibility(input);
	}
	return evaluateCartPurchaseEligibility(input);
}

export * from "./catalog-prerequisite-warnings.js";
