import {
	type ClassEntitlement,
	type ClassEntitlementStatus,
	type ClassRegistrationMetadata,
	type ClassRegistrationRecord,
	type ClassRegistrationState,
	type CustomerClassEntitlementSummary,
	type CustomerClassRegistrationItem,
	type CustomerClassRegistrationMetadataSummary,
	deriveFestivalMetadataCutoff,
	type FestivalClassConfiguration,
	type FestivalRecord,
	type RegistrationCatalogValue,
} from "@festival/common";
import type {
	CheckoutIntentRecord,
	CheckoutRepository,
} from "../checkout/checkout-repository.js";
import type { MembershipCommerceRepository } from "../commerce/membership-commerce-repository.js";
import type {
	ClassRegistrationDetailsRecord,
	ClassRegistrationService,
} from "../domains/class-registration/index.js";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import {
	buildRegistrationItem,
	loadClassConfigsByFestival,
	loadMetadataMap,
	type RegistrationItemContext,
	toEntitlementSummary,
	toFestivalClassSummary,
	toMetadataSummary,
} from "./customer-registration-legacy-mappers.js";
import {
	extractSnapshotInstrumentId,
	type TeacherOverride,
} from "./teacher-membership-validation.js";

export type ClassRegistrationReader = Pick<
	ClassRegistrationService,
	"listByParent" | "findById" | "findDetailsByRegistrationId"
> &
	Partial<Pick<ClassRegistrationService, "listByOrganization">>;

export interface CustomerClassRegistrationPhase3MetadataSummary
	extends CustomerClassRegistrationMetadataSummary {
	readonly instrumentId?: string | null;
}

export interface CustomerClassRegistrationPhase3Item
	extends CustomerClassRegistrationItem {
	readonly metadata?: CustomerClassRegistrationPhase3MetadataSummary | null;
	readonly instrumentId?: string | null;
	readonly registrationId: string;
	readonly state: Exclude<ClassRegistrationState, "discarded">;
	readonly queuedAt: string | null;
	readonly offeredAt: string | null;
	readonly registeredAt: string | null;
	readonly withdrawnAt: string | null;
	readonly hasBlockingCheckout: boolean;
	readonly isCollaborative: boolean;
	readonly canCompleteOffer: boolean;
	readonly canWithdraw: boolean;
	readonly canDiscard: boolean;
}

type CheckoutWithBlockingHelper = CheckoutRepository & {
	hasBlockingCheckoutForRegistration?: (
		organizationId: string,
		registrationId: string,
		checkoutIntentId: string | null,
	) => boolean | Promise<boolean>;
};

const ACTIVE_CHECKOUT_STATUSES = new Set([
	"creating",
	"ready",
	"checkout_started",
]);
const UNPAID_ACTIVE_STATES = new Set<ClassRegistrationState>([
	"draft",
	"waitlist",
	"available_for_registration",
]);

function isBlockingIntent(
	intent: CheckoutIntentRecord,
	registration: ClassRegistrationRecord,
	nowMs: number,
): boolean {
	const matches =
		(registration.checkoutIntentId !== null &&
			intent.id === registration.checkoutIntentId) ||
		Boolean(
			intent.lines?.some(
				(line) => line.classRegistrationId === registration.id,
			),
		);
	if (!matches) return false;
	if (intent.status === "needs_review") return true;
	return (
		ACTIVE_CHECKOUT_STATUSES.has(intent.status) &&
		Date.parse(intent.expiresAtIso) > nowMs
	);
}

async function resolveBlockingCheckoutMap(
	checkout: CheckoutRepository,
	organizationId: string,
	customerId: string,
	registrations: readonly ClassRegistrationRecord[],
	nowMs: number,
): Promise<Map<string, boolean>> {
	const result = new Map<string, boolean>();
	const unpaidActive = registrations.filter((reg) =>
		UNPAID_ACTIVE_STATES.has(reg.state),
	);
	if (unpaidActive.length === 0) return result;
	const extendedCheckout = checkout as CheckoutWithBlockingHelper;
	if (extendedCheckout.hasBlockingCheckoutForRegistration) {
		await Promise.all(
			unpaidActive.map(async (reg) => {
				const blocked =
					await extendedCheckout.hasBlockingCheckoutForRegistration?.(
						organizationId,
						reg.id,
						reg.checkoutIntentId,
					);
				result.set(reg.id, Boolean(blocked));
			}),
		);
		return result;
	}
	const pending = checkout.listPendingClassCheckouts
		? await checkout.listPendingClassCheckouts(organizationId, customerId)
		: { candidates: [], complete: true };
	const pendingIntents = pending.candidates.map((c) => c.intent);
	const checkedIntentIds = new Set(pendingIntents.map((i) => i.id));
	await Promise.all(
		unpaidActive.map(async (reg) => {
			if (pendingIntents.some((i) => isBlockingIntent(i, reg, nowMs))) {
				result.set(reg.id, true);
				return;
			}
			if (
				reg.checkoutIntentId &&
				!checkedIntentIds.has(reg.checkoutIntentId) &&
				checkout.findIntentById
			) {
				const intent = await checkout.findIntentById(
					organizationId,
					reg.checkoutIntentId,
				);
				if (intent && isBlockingIntent(intent, reg, nowMs)) {
					result.set(reg.id, true);
					return;
				}
			}
			result.set(reg.id, false);
		}),
	);
	return result;
}

function mapCanonicalStateToLegacyStatus(
	state: ClassRegistrationState,
): ClassEntitlementStatus {
	if (state === "registered") return "confirmed";
	if (state === "withdrawn" || state === "discarded") return "cancelled";
	return "waitlisted";
}

function mapLegacyStatusToCanonicalState(
	status: ClassEntitlementStatus,
): Exclude<ClassRegistrationState, "discarded"> {
	if (status === "confirmed") return "registered";
	if (status === "waitlisted") return "waitlist";
	return "withdrawn";
}

function detailsToMetadataSummary(
	details: ClassRegistrationDetailsRecord,
	override?: TeacherOverride,
): CustomerClassRegistrationPhase3MetadataSummary {
	const instrumentId = extractSnapshotInstrumentId(
		details.registrationSnapshot,
	);
	const teacherName = override
		? override.teacherName
		: (details.registrationSnapshot?.teacher?.name ?? null);
	return {
		id: details.id,
		festivalId: details.festivalId,
		classEntitlementId: details.classRegistrationId,
		teacherMembershipId:
			override?.teacherMembershipId ?? details.teacherMembershipId,
		teacherName,
		accompanistMembershipId: details.accompanistMembershipId,
		...(instrumentId ? { instrumentId } : {}),
		repertoireJson: details.repertoireJson,
		repertoireItems: [],
	};
}

function resolveCanonicalMetadata(
	reg: ClassRegistrationRecord,
	matchedEntitlement: ClassEntitlement | undefined,
	metadataById: ReadonlyMap<string, ClassRegistrationMetadata>,
	detailsByRegId: ReadonlyMap<string, ClassRegistrationDetailsRecord>,
	teacherOverrides?: ReadonlyMap<string, TeacherOverride>,
): CustomerClassRegistrationPhase3MetadataSummary | null {
	const override = teacherOverrides?.get(`${reg.organizationId}:${reg.id}`);
	const details = detailsByRegId.get(reg.id);
	const directMeta =
		metadataById.get(reg.id) ??
		(matchedEntitlement ? metadataById.get(matchedEntitlement.id) : undefined);
	if (!directMeta) {
		return details ? detailsToMetadataSummary(details, override) : null;
	}
	const instrumentId =
		extractSnapshotInstrumentId(directMeta.registrationSnapshot) ??
		extractSnapshotInstrumentId(details?.registrationSnapshot);
	return {
		...toMetadataSummary(directMeta),
		...(instrumentId ? { instrumentId } : {}),
		...(override ?? {}),
	};
}

function computeCanEditMetadata(
	state: ClassRegistrationState,
	hasMetadata: boolean,
	fc: FestivalClassConfiguration | undefined,
	editCutoff: Date | undefined,
	nowMs: number,
): boolean {
	if (state === "waitlist" || state === "available_for_registration") {
		return true;
	}
	if (state === "registered") {
		return Boolean(
			hasMetadata && fc && editCutoff && nowMs < editCutoff.getTime(),
		);
	}
	return false;
}

function buildCanonicalRegistrationItem(
	reg: ClassRegistrationRecord,
	matchedEntitlement: ClassEntitlement | undefined,
	ctx: RegistrationItemContext,
	extras: {
		detailsByRegId: ReadonlyMap<string, ClassRegistrationDetailsRecord>;
		blockingByRegId: ReadonlyMap<string, boolean>;
		teacherOverrides?: ReadonlyMap<string, TeacherOverride>;
	},
): CustomerClassRegistrationPhase3Item {
	const state = reg.state as Exclude<ClassRegistrationState, "discarded">;
	const fc = ctx.classConfigsByFestival
		.get(reg.festivalId)
		?.get(reg.festivalClassId);
	const subtype = fc ? (ctx.subtypesById.get(fc.classSubtypeId) ?? null) : null;
	const child = ctx.childrenById.get(reg.childId);
	const metadata = resolveCanonicalMetadata(
		reg,
		matchedEntitlement,
		ctx.metadataByEntitlementId,
		extras.detailsByRegId,
		extras.teacherOverrides,
	);
	const editCutoff = ctx.editCutoffs.get(reg.festivalId);
	const festivalShortName = ctx.festivalsById.get(reg.festivalId)?.shortName;
	const entitlement: CustomerClassEntitlementSummary = matchedEntitlement
		? {
				...toEntitlementSummary(matchedEntitlement, festivalShortName),
				id: reg.id,
			}
		: {
				id: reg.id,
				festivalId: reg.festivalId,
				...(festivalShortName ? { festivalShortName } : {}),
				festivalClassId: reg.festivalClassId,
				childId: reg.childId,
				status: mapCanonicalStateToLegacyStatus(state),
				createdAt: reg.createdAt,
				updatedAt: reg.updatedAt,
			};
	const orderGid = reg.shopifyOrderGid ?? matchedEntitlement?.shopifyOrderGid;
	const paidAtIso = orderGid
		? (ctx.paidAtByOrderGid.get(orderGid) ?? null)
		: null;
	return {
		entitlement,
		festivalClass: fc ? toFestivalClassSummary(fc, subtype) : undefined,
		child,
		metadata,
		...(metadata?.instrumentId ? { instrumentId: metadata.instrumentId } : {}),
		paidAtIso,
		metadataEditCutoffIso: editCutoff?.toISOString() ?? null,
		canEditMetadata: computeCanEditMetadata(
			state,
			Boolean(metadata),
			fc,
			editCutoff,
			ctx.nowMs,
		),
		registrationId: reg.id,
		state,
		queuedAt: reg.queuedAt,
		offeredAt: reg.offeredAt,
		registeredAt: reg.registeredAt,
		withdrawnAt: reg.withdrawnAt,
		hasBlockingCheckout: extras.blockingByRegId.get(reg.id) ?? false,
		isCollaborative: Boolean(subtype?.collaborative),
		canCompleteOffer: state === "available_for_registration",
		canWithdraw:
			state === "waitlist" ||
			state === "available_for_registration" ||
			state === "registered",
		canDiscard: state === "draft",
	};
}

function enrichLegacyRegistrationItem(
	entitlement: ClassEntitlement,
	ctx: RegistrationItemContext,
): CustomerClassRegistrationPhase3Item {
	const base = buildRegistrationItem(entitlement, ctx);
	const state = mapLegacyStatusToCanonicalState(entitlement.status);
	const fc = ctx.classConfigsByFestival
		.get(entitlement.festivalId)
		?.get(entitlement.festivalClassId);
	const subtype = fc ? (ctx.subtypesById.get(fc.classSubtypeId) ?? null) : null;
	const editCutoff = ctx.editCutoffs.get(entitlement.festivalId);
	return {
		...base,
		canEditMetadata: computeCanEditMetadata(
			state,
			Boolean(base.metadata),
			fc,
			editCutoff,
			ctx.nowMs,
		),
		registrationId: entitlement.id,
		state,
		queuedAt: state === "waitlist" ? entitlement.createdAt : null,
		offeredAt: null,
		registeredAt:
			state === "registered" ? (base.paidAtIso ?? entitlement.createdAt) : null,
		withdrawnAt: state === "withdrawn" ? entitlement.updatedAt : null,
		hasBlockingCheckout: false,
		isCollaborative: Boolean(subtype?.collaborative),
		canCompleteOffer: false,
		canWithdraw: state === "waitlist" || state === "registered",
		canDiscard: false,
	};
}

export async function loadMergedRegistrationResponseItems(
	organizations: OrganizationRepository,
	commerce: MembershipCommerceRepository,
	checkout: CheckoutRepository,
	input: {
		organizationId: string;
		customerId: string;
		timezone: string;
		children: Array<{ id: string; displayName: string }>;
		festivals: FestivalRecord[];
		entitlements: ClassEntitlement[];
		canonicalRegistrations: ClassRegistrationRecord[];
		classRegistrations?: ClassRegistrationReader;
		teacherOverrides?: ReadonlyMap<string, TeacherOverride>;
		nowMs: number;
	},
): Promise<CustomerClassRegistrationPhase3Item[]> {
	const canonicalRows = input.canonicalRegistrations.filter(
		(row) => row.state !== "discarded",
	);
	if (canonicalRows.length === 0 && input.entitlements.length === 0) return [];
	const canonicalIds = new Set(canonicalRows.map((r) => r.id));
	const canonicalLineGids = new Set(
		canonicalRows
			.map((r) => r.shopifyOrderLineGid)
			.filter((gid): gid is string => Boolean(gid)),
	);
	const entitlementById = new Map(input.entitlements.map((e) => [e.id, e]));
	const entitlementByLineGid = new Map(
		input.entitlements.map((e) => [e.shopifyOrderLineGid, e]),
	);
	const legacyOnlyEntitlements = input.entitlements.filter(
		(e) =>
			!canonicalIds.has(e.id) && !canonicalLineGids.has(e.shopifyOrderLineGid),
	);
	const allFestivalIds = [
		...new Set([
			...canonicalRows.map((r) => r.festivalId),
			...legacyOnlyEntitlements.map((e) => e.festivalId),
		]),
	];
	const allOrderGids = [
		...new Set([
			...canonicalRows
				.map((r) => r.shopifyOrderGid)
				.filter((gid): gid is string => Boolean(gid)),
			...input.entitlements.map((e) => e.shopifyOrderGid),
		]),
	];
	const allMetadataLookupIds = [
		...new Set([
			...canonicalRows.map((r) => r.id),
			...input.entitlements.map((e) => e.id),
		]),
	];
	const [
		projections,
		classConfigsByFestival,
		metadataByEntitlementId,
		subtypes,
		blockingByRegId,
		detailsEntries,
	] = await Promise.all([
		allOrderGids.length > 0
			? commerce.listOrderProjectionsByGids(input.organizationId, allOrderGids)
			: Promise.resolve([]),
		loadClassConfigsByFestival(
			organizations,
			input.organizationId,
			allFestivalIds,
		),
		loadMetadataMap(checkout, input.organizationId, allMetadataLookupIds),
		organizations.listRegistrationCatalogValues(
			input.organizationId,
			"class_subtype",
			false,
		),
		resolveBlockingCheckoutMap(
			checkout,
			input.organizationId,
			input.customerId,
			canonicalRows,
			input.nowMs,
		),
		input.classRegistrations
			? Promise.all(
					canonicalRows.map(async (r) => {
						const details =
							await input.classRegistrations?.findDetailsByRegistrationId(
								input.organizationId,
								r.id,
							);
						return details ? ([r.id, details] as const) : null;
					}),
				)
			: Promise.resolve([]),
	]);
	const detailsByRegId = new Map(
		detailsEntries.filter((entry) => entry !== null),
	);
	const ctx: RegistrationItemContext = {
		childrenById: new Map(
			input.children.map((c) => [c.id, { id: c.id, name: c.displayName }]),
		),
		classConfigsByFestival,
		festivalsById: new Map(input.festivals.map((f) => [f.id, f])),
		subtypesById: new Map(
			subtypes.map((s: RegistrationCatalogValue) => [s.id, s]),
		),
		metadataByEntitlementId,
		paidAtByOrderGid: new Map(
			projections.map((p) => [p.shopifyOrderGid, p.fullyPaidAtIso ?? null]),
		),
		editCutoffs: new Map(
			input.festivals.map((f) => [
				f.id,
				deriveFestivalMetadataCutoff(f.startDate, input.timezone || "UTC"),
			]),
		),
		nowMs: input.nowMs,
	};
	const canonicalItems = canonicalRows.map((reg) => {
		const matchedEntitlement =
			entitlementById.get(reg.id) ??
			(reg.shopifyOrderLineGid
				? entitlementByLineGid.get(reg.shopifyOrderLineGid)
				: undefined);
		return buildCanonicalRegistrationItem(reg, matchedEntitlement, ctx, {
			detailsByRegId,
			blockingByRegId,
			teacherOverrides: input.teacherOverrides,
		});
	});
	const legacyItems = legacyOnlyEntitlements.map((e) =>
		enrichLegacyRegistrationItem(e, ctx),
	);
	return [...canonicalItems, ...legacyItems];
}
