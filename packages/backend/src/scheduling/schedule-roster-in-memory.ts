import {
	type AvailabilitySubjectType,
	type EligibleRosterRow,
	type FestivalRecord,
	formatConfiguredAgeBand,
	formatSavedAvailabilitySummary,
	isEnsembleClassSubtype,
	type ScheduleAvailabilityStatus,
} from "@festival/common";
import type { CustomerAccountRepository } from "../customer/customer-account-repository.js";
import type { CustomerAvailabilityRepository } from "../customer/customer-availability-repository.js";
import type { ClassRegistrationReader } from "../customer/customer-registration-canonical-mappers.js";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import type { RoomRepository } from "../rooms/room-repository.js";
import type { ScheduleRegistrationSnapshot } from "./schedule-validation.js";

export interface ScheduleValidationContext {
	registrationsById: Map<string, ScheduleRegistrationSnapshot>;
	rooms: Array<{ id: string; name: string }>;
	festivalStartDate: string;
	festivalEndDate: string;
	timezone: string;
}

export interface ScheduleRosterDeps {
	organizations: OrganizationRepository;
	rooms: RoomRepository;
	availability?: CustomerAvailabilityRepository;
	customers?: CustomerAccountRepository;
	classRegistrations?: ClassRegistrationReader;
}

export interface AvailabilityDay {
	festivalDate: string;
	availableHours: readonly number[];
}

export function normalizeRosterText(value: string | null | undefined): string {
	return value?.trim() ?? "";
}

export function availabilitySubjectKey(
	subjectType: AvailabilitySubjectType,
	subjectId: string,
): string {
	return `${subjectType}:${subjectId}`;
}

export function resolveStudentAvailability(
	availabilityBySubject: ReadonlyMap<string, AvailabilityDay[]>,
	childId: string,
): {
	status: Exclude<ScheduleAvailabilityStatus, "Not applicable">;
	summary: string;
} {
	const days = availabilityBySubject.get(
		availabilitySubjectKey("child", childId),
	);
	if (!days || days.length === 0) return { status: "Missing", summary: "" };
	return { status: "Saved", summary: formatSavedAvailabilitySummary(days) };
}

export function resolveAccompanistAvailability(
	availabilityBySubject: ReadonlyMap<string, AvailabilityDay[]>,
	accompanistName: string,
	accompanistCustomerId: string | null,
): { status: ScheduleAvailabilityStatus; summary: string } {
	if (!accompanistName && !accompanistCustomerId) {
		return { status: "Not applicable", summary: "" };
	}
	if (!accompanistCustomerId) return { status: "Missing", summary: "" };
	const days = availabilityBySubject.get(
		availabilitySubjectKey("accompanist", accompanistCustomerId),
	);
	if (!days || days.length === 0) return { status: "Missing", summary: "" };
	return { status: "Saved", summary: formatSavedAvailabilitySummary(days) };
}

export function compareRosterRows(
	a: EligibleRosterRow,
	b: EligibleRosterRow,
): number {
	return (
		a.divisionName.localeCompare(b.divisionName) ||
		a.className.localeCompare(b.className) ||
		a.studentName.localeCompare(b.studentName) ||
		a.registrationId.localeCompare(b.registrationId)
	);
}

async function resolveInMemoryName(
	customers: CustomerAccountRepository | undefined,
	organizationId: string,
	customerId: string | undefined,
	profileNames: ReadonlyMap<string, string>,
	snapshotName: string | null | undefined,
	cache: Map<string, string>,
): Promise<string> {
	if (customerId) {
		const profileName = normalizeRosterText(profileNames.get(customerId));
		if (profileName) return profileName;
		if (customers) {
			if (!cache.has(customerId)) {
				const customer = await customers.getCustomer(
					organizationId,
					customerId,
				);
				cache.set(customerId, normalizeRosterText(customer?.name.value));
			}
			const customerName = cache.get(customerId);
			if (customerName) return customerName;
		}
	}
	return normalizeRosterText(snapshotName);
}

export async function loadEligibleRosterRowsInMemory(
	deps: ScheduleRosterDeps,
	organizationId: string,
	festivalId: string,
): Promise<EligibleRosterRow[]> {
	const [
		regs,
		divisions,
		classes,
		subtypes,
		teacherGrants,
		accompanistGrants,
		teacherProfiles,
		accompanistProfiles,
		availabilityRecords,
	] = await Promise.all([
		deps.classRegistrations?.listByOrganization?.(organizationId, festivalId) ??
			Promise.resolve([]),
		deps.organizations.listDivisions(organizationId),
		deps.organizations.listFestivalClassConfigurations(
			organizationId,
			festivalId,
		),
		deps.organizations.listRegistrationCatalogValues(
			organizationId,
			"class_subtype",
		),
		deps.organizations.listEntitlementGrantSnapshots(organizationId),
		deps.organizations.listAccompanistMembershipGrants({ organizationId }),
		deps.organizations.listTeacherProfiles(organizationId),
		deps.organizations.listAccompanistProfiles(organizationId),
		deps.availability?.listFestivalAvailability?.(organizationId, festivalId) ??
			Promise.resolve([]),
	]);

	const divisionsById = new Map(divisions.map((d) => [d.id, d.displayName]));
	const classesById = new Map(classes.map((c) => [c.id, c]));
	const subtypesById = new Map(subtypes.map((s) => [s.id, s]));
	const teacherCustomerByGrant = new Map(
		teacherGrants
			.filter((g) => g.entitlementClass === "teacher_membership")
			.map((g) => [g.id, g.customerId]),
	);
	const accompanistCustomerByGrant = new Map(
		accompanistGrants.map((g) => [g.id, g.customerId]),
	);
	const teacherProfileNames = new Map(
		teacherProfiles.map((p) => [p.customer_id, p.display_name]),
	);
	const accompanistProfileNames = new Map(
		accompanistProfiles.map((p) => [p.customer_id, p.display_name]),
	);
	const availabilityBySubject = new Map<string, AvailabilityDay[]>();
	for (const rec of availabilityRecords) {
		const key = availabilitySubjectKey(rec.subjectType, rec.subjectId);
		const list = availabilityBySubject.get(key) ?? [];
		list.push({
			festivalDate: rec.festivalDate,
			availableHours: rec.availableHours,
		});
		availabilityBySubject.set(key, list);
	}

	const childNamesByParent = new Map<string, Map<string, string>>();
	const customerNameCache = new Map<string, string>();
	const rows: EligibleRosterRow[] = [];

	for (const reg of regs) {
		if (reg.state !== "registered") continue;
		const fc = classesById.get(reg.festivalClassId);
		if (!fc) continue;
		const subtype = subtypesById.get(fc.classSubtypeId) ?? null;
		if (isEnsembleClassSubtype(subtype)) continue;

		if (deps.customers && !childNamesByParent.has(reg.parentCustomerId)) {
			const children = await deps.customers.listChildren(
				organizationId,
				reg.parentCustomerId,
			);
			childNamesByParent.set(
				reg.parentCustomerId,
				new Map(children.map((c) => [c.id, c.displayName])),
			);
		}
		const studentName = normalizeRosterText(
			childNamesByParent.get(reg.parentCustomerId)?.get(reg.childId),
		);
		const details = await deps.classRegistrations?.findDetailsByRegistrationId(
			organizationId,
			reg.id,
		);
		const teacherCustomerId = details?.teacherMembershipId
			? teacherCustomerByGrant.get(details.teacherMembershipId)
			: undefined;
		const accompanistCustomerId = details?.accompanistMembershipId
			? (accompanistCustomerByGrant.get(details.accompanistMembershipId) ??
				null)
			: null;
		const teacherName = await resolveInMemoryName(
			deps.customers,
			organizationId,
			teacherCustomerId,
			teacherProfileNames,
			details?.registrationSnapshot?.teacher?.name,
			customerNameCache,
		);
		const accompanistName = await resolveInMemoryName(
			deps.customers,
			organizationId,
			accompanistCustomerId ?? undefined,
			accompanistProfileNames,
			details?.registrationSnapshot?.accompanist?.name,
			customerNameCache,
		);
		const studentAvail = resolveStudentAvailability(
			availabilityBySubject,
			reg.childId,
		);
		const accAvail = resolveAccompanistAvailability(
			availabilityBySubject,
			accompanistName,
			accompanistCustomerId,
		);

		rows.push({
			registrationId: reg.id,
			divisionName: normalizeRosterText(divisionsById.get(fc.divisionId)),
			className: normalizeRosterText(fc.displayName),
			classTypeName: normalizeRosterText(subtype?.displayName),
			ageBand: formatConfiguredAgeBand(fc.minimumAge, fc.maximumAge),
			durationMinutes: fc.performanceMinutes,
			studentName,
			teacherName,
			accompanistName,
			studentAvailabilityStatus: studentAvail.status,
			studentAvailability: studentAvail.summary,
			accompanistAvailabilityStatus: accAvail.status,
			accompanistAvailability: accAvail.summary,
		});
	}

	return rows.sort(compareRosterRows);
}

export async function loadValidationContextInMemory(
	deps: ScheduleRosterDeps,
	organizationId: string,
	festival: FestivalRecord,
	timezone: string,
): Promise<ScheduleValidationContext> {
	const [regs, classes, subtypes, rooms] = await Promise.all([
		deps.classRegistrations?.listByOrganization?.(
			organizationId,
			festival.id,
		) ?? Promise.resolve([]),
		deps.organizations.listFestivalClassConfigurations(
			organizationId,
			festival.id,
		),
		deps.organizations.listRegistrationCatalogValues(
			organizationId,
			"class_subtype",
		),
		deps.rooms.listRooms(organizationId, festival.id),
	]);
	const classesById = new Map(classes.map((c) => [c.id, c]));
	const subtypesById = new Map(subtypes.map((s) => [s.id, s]));
	const registrationsById = new Map<string, ScheduleRegistrationSnapshot>();

	for (const reg of regs) {
		const fc = classesById.get(reg.festivalClassId);
		const subtype = fc ? (subtypesById.get(fc.classSubtypeId) ?? null) : null;
		registrationsById.set(reg.id, {
			id: reg.id,
			state: reg.state,
			subtype: subtype
				? {
						collaborative: subtype.collaborative,
						normalizedName: subtype.displayName.trim().toLowerCase(),
						displayName: subtype.displayName,
					}
				: null,
		});
	}

	return {
		registrationsById,
		rooms: rooms.map((r) => ({ id: r.id, name: r.name })),
		festivalStartDate: festival.startDate,
		festivalEndDate: festival.endDate,
		timezone,
	};
}
