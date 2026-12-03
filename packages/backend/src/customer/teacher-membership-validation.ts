import {
	AppError,
	type ClassRegistrationSnapshot,
	type FestivalClassConfiguration,
	type RepertoirePiece,
	TEACHER_MEMBERSHIP_ENTITLEMENT_CLASS,
} from "@festival/common";
import type { OrganizationRepository } from "../repo/organization-repository.js";

export interface ValidatedTeacherSelection {
	membershipId: string;
	customerId: string;
	name: string | null;
}

export interface TeacherOverride {
	teacherMembershipId: string;
	teacherName: string | null;
}

type TeacherMembershipReader = Pick<
	OrganizationRepository,
	"listEntitlementGrantSnapshots"
> &
	Partial<Pick<OrganizationRepository, "findMembershipCustomerContacts">>;

export async function validateActiveTeacherMembership(
	organizations: TeacherMembershipReader,
	organizationId: string,
	rawTeacherMembershipId: string,
	divisionId?: string,
): Promise<ValidatedTeacherSelection> {
	const trimmed = rawTeacherMembershipId.trim();
	const grants =
		await organizations.listEntitlementGrantSnapshots(organizationId);
	const activeMatches = grants.filter(
		(grant) =>
			grant.organizationId === organizationId &&
			grant.entitlementClass === TEACHER_MEMBERSHIP_ENTITLEMENT_CLASS &&
			grant.status === "active" &&
			(grant.id === trimmed || grant.customerId === trimmed),
	);
	const active =
		(divisionId
			? activeMatches.find((grant) => grant.divisionId === divisionId)
			: undefined) ?? activeMatches[0];
	if (!active) {
		throw new AppError(
			"Selected teacher does not have an active membership.",
			400,
		);
	}
	let name: string | null = null;
	if (organizations.findMembershipCustomerContacts) {
		const contacts = await organizations.findMembershipCustomerContacts(
			organizationId,
			[active.customerId],
		);
		name = contacts.get(active.customerId)?.name ?? null;
	}
	return {
		membershipId: active.id,
		customerId: active.customerId,
		name,
	};
}

export async function resolveOptionalTeacherSelection(
	organizations: TeacherMembershipReader,
	organizationId: string,
	divisionId: string,
	raw: unknown,
): Promise<ValidatedTeacherSelection | undefined> {
	if (raw === undefined) return undefined;
	if (raw === null) return { membershipId: "", customerId: "", name: null };
	if (typeof raw !== "string") {
		throw new AppError("Teacher membership ID is invalid.", 400);
	}
	const trimmed = raw.trim();
	if (!trimmed) return { membershipId: "", customerId: "", name: null };
	return validateActiveTeacherMembership(
		organizations,
		organizationId,
		trimmed,
		divisionId,
	);
}

export function extractSnapshotInstrumentId(
	snapshot: ClassRegistrationSnapshot | null | undefined,
): string | null {
	const instrument = snapshot?.instrument;
	if (!instrument || typeof instrument !== "object") return null;
	const id = typeof instrument.id === "string" ? instrument.id.trim() : "";
	return id || null;
}

export function applyTeacherToRegistrationSnapshot(params: {
	existingSnapshot: ClassRegistrationSnapshot | null | undefined;
	teacher: ValidatedTeacherSelection;
	classConfig: FestivalClassConfiguration;
	accompanistMembershipId: string | null;
	pieces: RepertoirePiece[];
	nowIso: string;
}): ClassRegistrationSnapshot | null {
	const teacherSnapshot = {
		customerId: params.teacher.customerId,
		membershipId: params.teacher.membershipId,
		name: params.teacher.name,
	};
	if (params.existingSnapshot) {
		return {
			...params.existingSnapshot,
			teacher: teacherSnapshot,
		};
	}
	if (!params.teacher.membershipId) return null;
	return {
		version: 1,
		capturedAtIso: params.nowIso,
		class: {
			id: params.classConfig.id,
			festivalId: params.classConfig.festivalId,
			displayName: params.classConfig.displayName,
			classSubtypeId: params.classConfig.classSubtypeId,
			classSubtypeName: null,
			minimumAge: params.classConfig.minimumAge,
			maximumAge: params.classConfig.maximumAge,
			price: params.classConfig.price,
			currencyCode: "USD",
			maximumPerformancePieces: params.classConfig.maximumPerformancePieces,
			performanceMinutes: params.classConfig.performanceMinutes,
			capacity: params.classConfig.capacity,
		},
		division: { id: params.classConfig.divisionId, name: null },
		instrument: "unknown",
		teacher: teacherSnapshot,
		accompanist: params.accompanistMembershipId
			? {
					customerId: "",
					membershipId: params.accompanistMembershipId,
					name: null,
				}
			: null,
		repertoire: params.pieces,
	};
}
