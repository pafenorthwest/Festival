import {
	AppError,
	type ClassRegistrationRecord,
	type ClassRegistrationSnapshot,
	CUSTOMER_STAFF_ACCESS_PRIVACY_NOTICE_VERSION,
	evaluateClassCapacityStatus,
	type FestivalClassConfiguration,
	type FestivalClassWaitlistEntry,
	isPlacedEntitlement,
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
import { evaluateWaitlistPrerequisite } from "./waitlist-prerequisite-helpers.js";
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
				status: "confirmed",
			},
		);
		return entitlements.some((e) => isPlacedEntitlement(e.status));
	}
	return false;
}

async function assertWaitlistJoinAllowed(
	deps: WaitlistServiceDependencies,
	classConfig: FestivalClassConfiguration,
	childId: string,
	allowOpenCapacityWaitlist = false,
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
	if (
		capacityStatus.availability !== "waitlist" &&
		!allowOpenCapacityWaitlist
	) {
		throw new AppError(
			"Class has open capacity and does not require waitlist.",
			400,
			"waitlist_not_open",
		);
	}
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

async function resolveWaitlistAccompanist(
	deps: WaitlistServiceDependencies,
	organizationId: string,
	selection: string | null,
) {
	if (!selection) return null;
	const grant =
		(await deps.orgRepo.findCurrentAccompanistMembershipGrant({
			organizationId,
			customerId: selection,
		})) ??
		(
			await deps.orgRepo.listAccompanistMembershipGrants({
				organizationId,
				currentOnly: true,
			})
		).find((candidate) => candidate.id === selection);
	if (!grant) {
		throw new AppError(
			"Selected accompanist does not hold a current accompanist membership.",
			400,
			"waitlist_accompanist_required",
		);
	}
	return grant;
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
	if (!deps.classRegistrations) return undefined;
	const accompanistSelection = input.accompanistMembershipId?.trim() || null;
	const instrumentId = input.instrumentId?.trim() || null;
	if (!validatedTeacher) {
		if (!accompanistSelection && !instrumentId && pieces === undefined)
			return undefined;
		throw new AppError(
			"Select an active teacher to save waitlist performance details.",
			400,
			"waitlist_teacher_required",
		);
	}
	const accompanist = await resolveWaitlistAccompanist(
		deps,
		input.organizationId,
		accompanistSelection,
	);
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
		teacher: validatedTeacher,
		accompanist: accompanist
			? {
					customerId: accompanist.customerId,
					membershipId: accompanist.id,
					name: accompanist.contact.name,
				}
			: null,
		repertoire,
	};
	return {
		teacherMembershipId: validatedTeacher.membershipId,
		accompanistMembershipId: accompanist?.id ?? null,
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
): Promise<{
	registration: ClassRegistrationRecord;
	alreadyJoined: boolean;
} | null> {
	const regPort = deps.classRegistrations;
	if (!regPort) return null;
	const actor = {
		actorType: "parent" as const,
		actorId: input.parentCustomerId,
	};
	const draftRegistrationId = input.registrationId?.trim();
	const findScopedRegistration = () =>
		regPort.findActiveByChildAndClass(
			input.organizationId,
			classConfig.festivalId,
			classConfig.id,
			childId,
		);
	const isAlreadyJoined = (
		record: ClassRegistrationRecord | null,
	): record is ClassRegistrationRecord =>
		record?.parentCustomerId === input.parentCustomerId &&
		(!draftRegistrationId || record.id === draftRegistrationId) &&
		(record.state === "waitlist" ||
			record.state === "available_for_registration");
	const existing = await findScopedRegistration();
	if (
		draftRegistrationId &&
		(existing?.id !== draftRegistrationId ||
			existing.parentCustomerId !== input.parentCustomerId)
	) {
		throw new AppError("Class registration not found.", 404);
	}
	if (isAlreadyJoined(existing))
		return { registration: existing, alreadyJoined: true };
	try {
		const joined = draftRegistrationId
			? await regPort.submitDraftToWaitlist({
					organizationId: input.organizationId,
					registrationId: draftRegistrationId,
					actor,
					details,
				})
			: await regPort.createWaitlistRegistration({
					organizationId: input.organizationId,
					festivalId: classConfig.festivalId,
					festivalClassId: classConfig.id,
					parentCustomerId: input.parentCustomerId,
					childId,
					actor,
					details,
				});
		return { registration: joined.registration, alreadyJoined: false };
	} catch (error) {
		if (error instanceof AppError && error.status === 409) {
			const concurrent = await findScopedRegistration();
			if (isAlreadyJoined(concurrent))
				return { registration: concurrent, alreadyJoined: true };
		}
		throw error;
	}
}

function projectCanonicalWaitlistEntry(
	registration: ClassRegistrationRecord,
): FestivalClassWaitlistEntry {
	const status =
		registration.state === "waitlist" ||
		registration.state === "available_for_registration"
			? "active"
			: "withdrawn";
	return {
		id: registration.id,
		organizationId: registration.organizationId,
		festivalId: registration.festivalId,
		festivalClassId: registration.festivalClassId,
		parentCustomerId: registration.parentCustomerId,
		childId: registration.childId,
		status,
		joinedAt: registration.queuedAt ?? registration.createdAt,
		withdrawnAt: registration.withdrawnAt,
		createdAt: registration.createdAt,
		updatedAt: registration.updatedAt,
	};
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
		{ rejectArchived: true },
	);
	const classConfig = await assertFestivalAndClass(
		deps.orgRepo,
		input.organizationId,
		input.festivalClassId,
		input.festivalId,
	);
	if (!classConfig.isActive) {
		throw new AppError("This class is inactive.", 409, "class_inactive");
	}
	const prerequisite = await evaluateWaitlistPrerequisite(deps, {
		organizationId: input.organizationId,
		parentCustomerId: input.parentCustomerId,
		childId: validated.childId,
		classConfig,
	});
	await assertWaitlistJoinAllowed(
		deps,
		classConfig,
		validated.childId,
		prerequisite.allowOpenCapacityWaitlist,
	);
	const validatedTeacher = await resolveWaitlistTeacher(
		deps,
		input.organizationId,
		classConfig.divisionId,
		input.teacherMembershipId,
	);
	const subtype = prerequisite.subtype;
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
	const details = await buildWaitlistDetails(
		deps,
		input,
		classConfig,
		subtype,
		canonicalPieces,
		validatedTeacher,
		nowIso,
	);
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
	// Record consent only once the profile it covers has been saved.
	await deps.customerRepo.recordStaffAccessConsent({
		organizationId: input.organizationId,
		customerId: input.parentCustomerId,
		privacyNoticeVersion: CUSTOMER_STAFF_ACCESS_PRIVACY_NOTICE_VERSION,
		consentedAtIso: nowIso,
	});
	const canonicalRegistration = await persistCanonicalWaitlistRegistration(
		deps,
		input,
		classConfig,
		validated.childId,
		details,
	);
	const canonicalEntry = canonicalRegistration
		? deps.waitlistRepo.sharesCanonicalRegistrationStore
			? projectCanonicalWaitlistEntry(canonicalRegistration.registration)
			: await deps.waitlistRepo.findEntryById?.(
					input.organizationId,
					canonicalRegistration.registration.id,
				)
		: undefined;
	if (canonicalEntry?.status === "withdrawn") {
		throw new AppError(
			"Waitlist entry was withdrawn before joining completed.",
			409,
		);
	}
	// PostgreSQL projects the same row. Only a separate waitlist store needs a write.
	const result =
		canonicalEntry && canonicalRegistration
			? {
					entry: canonicalEntry,
					alreadyJoined: canonicalRegistration.alreadyJoined,
				}
			: await deps.waitlistRepo.createOrReactivateEntry({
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
		registrationId: canonicalRegistration?.registration.id ?? result.entry.id,
		state: "waitlist",
	};
}
