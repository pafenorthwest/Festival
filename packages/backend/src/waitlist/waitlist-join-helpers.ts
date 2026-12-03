import {
	AppError,
	type ClassRegistrationRecord,
	type ClassRegistrationSnapshot,
	CUSTOMER_STAFF_ACCESS_PRIVACY_NOTICE_VERSION,
	evaluateClassCapacityStatus,
	type FestivalClassConfiguration,
	type FestivalClassWaitlistEntry,
	type RegistrationCatalogValue,
	type RepertoirePiece,
	validateJoinWaitlistInput,
} from "@festival/common";
import { validateAndCanonicalizeRepertoirePieces } from "../customer/repertoire-canonicalize.js";
import {
	type ValidatedTeacherSelection,
	validateActiveTeacherMembership,
} from "../customer/teacher-membership-validation.js";
import type { ClassRegistrationDetailsInput } from "../domains/class-registration/index.js";
import {
	assertChildBelongsToParent,
	assertFestivalAndClass,
	type JoinWaitlistInputParams,
	type WaitlistServiceDependencies,
} from "./waitlist-service-helpers.js";

export interface JoinWaitlistResult {
	entry: FestivalClassWaitlistEntry;
	alreadyJoined: boolean;
	registrationId: string;
	state: "waitlist";
}

async function childHasActiveEntitlement(
	deps: WaitlistServiceDependencies,
	organizationId: string,
	festivalClassId: string,
	childId: string,
): Promise<boolean> {
	if (deps.hasActiveEntitlement) {
		return deps.hasActiveEntitlement(organizationId, festivalClassId, childId);
	}
	if (deps.entitlementRepository) {
		const entitlements = await deps.entitlementRepository.listClassEntitlements(
			{
				organizationId,
				festivalClassId,
				childId,
			},
		);
		return entitlements.some(
			(e) => e.status !== "cancelled" && e.status !== "revoked",
		);
	}
	return false;
}

async function assertWaitlistJoinAllowed(
	deps: WaitlistServiceDependencies,
	classConfig: FestivalClassConfiguration,
	childId: string,
): Promise<void> {
	if (
		await childHasActiveEntitlement(
			deps,
			classConfig.organizationId,
			classConfig.id,
			childId,
		)
	) {
		throw new AppError(
			"Child is already enrolled in this class.",
			409,
			"already_enrolled",
		);
	}
	const placedCount = await deps.entitlementCount(
		classConfig.organizationId,
		classConfig.id,
	);
	const capacityStatus = evaluateClassCapacityStatus(
		classConfig.capacity,
		placedCount,
	);
	if (capacityStatus.availability !== "waitlist") {
		throw new AppError(
			"Class has open capacity and does not require waitlist.",
			400,
			"waitlist_not_open",
		);
	}
}

async function resolveSubtype(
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

async function resolveInstrumentSnapshot(
	deps: WaitlistServiceDependencies,
	organizationId: string,
	instrumentId: string | null | undefined,
): Promise<{ id: string; name: string } | "unknown"> {
	const trimmed = instrumentId?.trim();
	if (!trimmed) return "unknown";
	const instruments = deps.orgRepo.listRegistrationCatalogValues
		? await deps.orgRepo.listRegistrationCatalogValues(
				organizationId,
				"instrument",
				false,
			)
		: [];
	const match = instruments.find((item) => item.id === trimmed);
	return { id: trimmed, name: match?.displayName ?? trimmed };
}

async function resolveWaitlistTeacher(
	deps: WaitlistServiceDependencies,
	organizationId: string,
	divisionId: string,
	rawTeacherMembershipId: unknown,
): Promise<ValidatedTeacherSelection | null> {
	if (rawTeacherMembershipId === undefined || rawTeacherMembershipId === null) {
		return null;
	}
	if (typeof rawTeacherMembershipId !== "string") {
		throw new AppError("Teacher membership ID is invalid.", 400);
	}
	const trimmed = rawTeacherMembershipId.trim();
	if (!trimmed) return null;
	return validateActiveTeacherMembership(
		deps.orgRepo,
		organizationId,
		trimmed,
		divisionId,
	);
}

async function buildWaitlistDetails(
	deps: WaitlistServiceDependencies,
	input: JoinWaitlistInputParams,
	classConfig: FestivalClassConfiguration,
	subtype: RegistrationCatalogValue | null,
	pieces: RepertoirePiece[] | undefined,
	validatedTeacher: ValidatedTeacherSelection | null,
	nowIso: string,
): Promise<ClassRegistrationDetailsInput | undefined> {
	const teacherMembershipId = validatedTeacher?.membershipId ?? "";
	const accompanistMembershipId = input.accompanistMembershipId?.trim() || null;
	const instrumentId = input.instrumentId?.trim() || null;
	const hasAnyDetails = Boolean(
		teacherMembershipId ||
			accompanistMembershipId ||
			instrumentId ||
			pieces !== undefined,
	);
	if (!hasAnyDetails) return undefined;
	const repertoire = pieces ?? [];
	const instrument = await resolveInstrumentSnapshot(
		deps,
		input.organizationId,
		instrumentId,
	);
	const registrationSnapshot: ClassRegistrationSnapshot = {
		version: 1,
		capturedAtIso: nowIso,
		class: {
			id: classConfig.id,
			festivalId: classConfig.festivalId,
			displayName: classConfig.displayName,
			classSubtypeId: classConfig.classSubtypeId,
			classSubtypeName: subtype?.displayName ?? null,
			minimumAge: classConfig.minimumAge,
			maximumAge: classConfig.maximumAge,
			price: classConfig.price,
			currencyCode: "USD",
			maximumPerformancePieces: classConfig.maximumPerformancePieces,
			performanceMinutes: classConfig.performanceMinutes,
			capacity: classConfig.capacity,
		},
		division: { id: classConfig.divisionId, name: null },
		instrument,
		teacher: validatedTeacher
			? {
					customerId: validatedTeacher.customerId,
					membershipId: validatedTeacher.membershipId,
					name: validatedTeacher.name,
				}
			: {
					customerId: "",
					membershipId: "",
					name: null,
				},
		accompanist: accompanistMembershipId
			? { customerId: "", membershipId: accompanistMembershipId, name: null }
			: null,
		repertoire,
	};
	return {
		teacherMembershipId,
		accompanistMembershipId,
		repertoireJson: repertoire,
		registrationSnapshot,
	};
}

async function persistCanonicalWaitlistRegistration(
	deps: WaitlistServiceDependencies,
	input: JoinWaitlistInputParams,
	classConfig: FestivalClassConfiguration,
	childId: string,
	details: ClassRegistrationDetailsInput | undefined,
): Promise<ClassRegistrationRecord | null> {
	const regPort = deps.classRegistrations;
	if (!regPort) return null;
	const actor = {
		actorType: "parent" as const,
		actorId: input.parentCustomerId,
	};
	const draftRegistrationId = input.registrationId?.trim();
	if (draftRegistrationId) {
		const submitted = await regPort.submitDraftToWaitlist({
			organizationId: input.organizationId,
			registrationId: draftRegistrationId,
			actor,
			...(details ? { details } : {}),
		});
		return submitted.registration;
	}
	const existing = await regPort.findActiveByChildAndClass(
		input.organizationId,
		classConfig.festivalId,
		classConfig.id,
		childId,
	);
	if (
		existing &&
		existing.state === "waitlist" &&
		existing.parentCustomerId === input.parentCustomerId
	) {
		return existing;
	}
	const created = await regPort.createWaitlistRegistration({
		organizationId: input.organizationId,
		festivalId: classConfig.festivalId,
		festivalClassId: classConfig.id,
		parentCustomerId: input.parentCustomerId,
		childId,
		actor,
		...(details ? { details } : {}),
	});
	return created.registration;
}

export async function executeJoinWaitlist(
	deps: WaitlistServiceDependencies,
	input: JoinWaitlistInputParams,
): Promise<JoinWaitlistResult> {
	const validated = validateJoinWaitlistInput({
		childId: input.childId,
		parentName: input.parentName,
		parentEmail: input.parentEmail,
		parentPhone: input.parentPhone,
		staffAccessConsent: input.staffAccessConsent,
		festivalClassId: input.festivalClassId,
	});
	await assertChildBelongsToParent(
		deps.customerRepo,
		input.organizationId,
		input.parentCustomerId,
		validated.childId,
	);
	const classConfig = await assertFestivalAndClass(
		deps.orgRepo,
		input.organizationId,
		input.festivalClassId,
		input.festivalId,
	);
	await assertWaitlistJoinAllowed(deps, classConfig, validated.childId);
	const validatedTeacher = await resolveWaitlistTeacher(
		deps,
		input.organizationId,
		classConfig.divisionId,
		input.teacherMembershipId,
	);
	const subtype =
		input.pieces !== undefined || deps.classRegistrations
			? await resolveSubtype(
					deps,
					input.organizationId,
					classConfig.classSubtypeId,
				)
			: null;
	const canonicalPieces =
		input.pieces !== undefined
			? await validateAndCanonicalizeRepertoirePieces({
					organizationId: input.organizationId,
					pieces: input.pieces,
					classConfig,
					subtype,
					repertoire: deps.repertoire,
				})
			: undefined;
	const nowIso = new Date().toISOString();
	await deps.customerRepo.applyCustomerProfile({
		organizationId: input.organizationId,
		customerId: input.parentCustomerId,
		source: "festival",
		updatedAtIso: nowIso,
		profile: {
			name: validated.parentName,
			email: validated.parentEmail,
			phone: validated.parentPhone,
		},
	});
	await deps.customerRepo.recordStaffAccessConsent({
		organizationId: input.organizationId,
		customerId: input.parentCustomerId,
		privacyNoticeVersion: CUSTOMER_STAFF_ACCESS_PRIVACY_NOTICE_VERSION,
		consentedAtIso: nowIso,
	});
	const details = await buildWaitlistDetails(
		deps,
		input,
		classConfig,
		subtype,
		canonicalPieces,
		validatedTeacher,
		nowIso,
	);
	const canonicalRegistration = await persistCanonicalWaitlistRegistration(
		deps,
		input,
		classConfig,
		validated.childId,
		details,
	);
	const result = await deps.waitlistRepo.createOrReactivateEntry({
		organizationId: input.organizationId,
		festivalId: classConfig.festivalId,
		festivalClassId: classConfig.id,
		parentCustomerId: input.parentCustomerId,
		childId: validated.childId,
	});
	return {
		entry: {
			...result.entry,
			parentName: validated.parentName,
			parentEmail: validated.parentEmail,
			parentPhone: validated.parentPhone,
		},
		alreadyJoined: result.alreadyJoined,
		registrationId: canonicalRegistration?.id ?? result.entry.id,
		state: "waitlist",
	};
}
