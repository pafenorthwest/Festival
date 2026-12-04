import {
	type ClassRegistrationRecord,
	type ClassRegistrationState,
	type FestivalClassConfiguration,
	type FestivalRecord,
	formatPublishedSectionStart,
	formatRegistrationReportStatus,
	type RegistrationReportRole,
	type RegistrationReportRow,
	type RepertoirePiece,
	SCHEDULE_NOT_YET_AVAILABLE,
} from "@festival/common";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import type { RoomRepository } from "../rooms/room-repository.js";
import type { ScheduleRepository } from "../scheduling/schedule-repository.js";
import type { CustomerAccountRepository } from "./customer-account-repository.js";
import type { ClassRegistrationReader } from "./customer-registration-canonical-mappers.js";
import type { CustomerReportRoleFlags } from "./customer-registration-report-queries.js";

export interface InMemoryReportDeps {
	repository: CustomerAccountRepository;
	organizations: OrganizationRepository;
	scheduleRepository?: ScheduleRepository;
	roomRepository?: RoomRepository;
}

export interface InMemoryReportRoleContext {
	flags: CustomerReportRoleFlags;
	ownChildNames: Map<string, string>;
	teacherGrantIds: Set<string>;
	accompanistGrantIds: Set<string>;
}

export interface LoadInMemoryReportRowsInput {
	deps: InMemoryReportDeps;
	organizationId: string;
	customerId: string;
	festival: FestivalRecord | undefined;
	festivals: readonly FestivalRecord[];
	regReader: ClassRegistrationReader;
	roleContext: InMemoryReportRoleContext;
}

interface InMemoryNameLookups {
	festivalsById: Map<string, FestivalRecord>;
	divisionsById: Map<string, string>;
	classesByKey: Map<string, FestivalClassConfiguration>;
	teacherCustomerByGrantId: Map<string, string>;
	accompanistCustomerByGrantId: Map<string, string>;
	teacherProfileNameByCustomerId: Map<string, string>;
	accompanistProfileNameByCustomerId: Map<string, string>;
	organizationTimezone: string;
	publishedAssignmentsByFestivalId: Map<
		string,
		Map<string, { sectionStartLocal: string; roomId: string }>
	>;
	roomNamesByKey: Map<string, string>;
}

export function normalizeDisplayName(
	value: string | null | undefined,
): string | null {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : null;
}

function parseRepertoirePieces(raw: unknown): RepertoirePiece[] {
	if (Array.isArray(raw)) return raw as RepertoirePiece[];
	if (typeof raw === "string") {
		try {
			const parsed = JSON.parse(raw) as unknown;
			return Array.isArray(parsed) ? (parsed as RepertoirePiece[]) : [];
		} catch {
			return [];
		}
	}
	return [];
}

export function formatRepertoireSummary(raw: unknown): string[] {
	const summary: string[] = [];
	for (const piece of parseRepertoirePieces(raw)) {
		const title = typeof piece?.title === "string" ? piece.title.trim() : "";
		if (!title) continue;
		const composer =
			typeof piece?.composer === "string" ? piece.composer.trim() : "";
		summary.push(composer ? `${title} — ${composer}` : title);
	}
	return summary;
}

function isProfessionalVisibleRegistration(
	reg: ClassRegistrationRecord,
): boolean {
	return (
		reg.state === "registered" ||
		(reg.state === "withdrawn" && reg.registeredAt !== null)
	);
}

async function buildInMemoryLookups(
	deps: InMemoryReportDeps,
	organizationId: string,
	festivals: readonly FestivalRecord[],
): Promise<InMemoryNameLookups> {
	const { organizations, scheduleRepository, roomRepository } = deps;
	const [
		divisions,
		classLists,
		teacherGrants,
		accompanistGrants,
		teacherProfiles,
		accompanistProfiles,
		organizationTimezone,
		scheduleLists,
		roomLists,
	] = await Promise.all([
		organizations.listDivisions(organizationId),
		Promise.all(
			festivals.map((f) =>
				organizations.listFestivalClassConfigurations(organizationId, f.id),
			),
		),
		organizations.listEntitlementGrantSnapshots(organizationId),
		organizations.listAccompanistMembershipGrants({ organizationId }),
		organizations.listTeacherProfiles(organizationId),
		organizations.listAccompanistProfiles(organizationId),
		organizations.getOrganizationTimezone(organizationId),
		scheduleRepository
			? Promise.all(
					festivals.map(async (f) => ({
						festivalId: f.id,
						assignments: await scheduleRepository.getPublishedAssignments(
							organizationId,
							f.id,
						),
					})),
				)
			: Promise.resolve([]),
		roomRepository
			? Promise.all(
					festivals.map(async (f) => ({
						festivalId: f.id,
						rooms: await roomRepository.listRooms(organizationId, f.id),
					})),
				)
			: Promise.resolve([]),
	]);
	const classesByKey = new Map<string, FestivalClassConfiguration>();
	for (const list of classLists) {
		for (const fc of list) classesByKey.set(`${fc.festivalId}:${fc.id}`, fc);
	}
	const publishedAssignmentsByFestivalId = new Map<
		string,
		Map<string, { sectionStartLocal: string; roomId: string }>
	>();
	for (const entry of scheduleLists) {
		publishedAssignmentsByFestivalId.set(entry.festivalId, entry.assignments);
	}
	const roomNamesByKey = new Map<string, string>();
	for (const entry of roomLists) {
		for (const room of entry.rooms) {
			roomNamesByKey.set(`${entry.festivalId}:${room.id}`, room.name);
		}
	}
	return {
		festivalsById: new Map(festivals.map((f) => [f.id, f])),
		divisionsById: new Map(divisions.map((d) => [d.id, d.displayName])),
		classesByKey,
		teacherCustomerByGrantId: new Map(
			teacherGrants
				.filter((g) => g.entitlementClass === "teacher_membership")
				.map((g) => [g.id, g.customerId]),
		),
		accompanistCustomerByGrantId: new Map(
			accompanistGrants.map((g) => [g.id, g.customerId]),
		),
		teacherProfileNameByCustomerId: new Map(
			teacherProfiles.map((p) => [p.customer_id, p.display_name]),
		),
		accompanistProfileNameByCustomerId: new Map(
			accompanistProfiles.map((p) => [p.customer_id, p.display_name]),
		),
		organizationTimezone,
		publishedAssignmentsByFestivalId,
		roomNamesByKey,
	};
}

async function resolveProfessionalName(
	repository: CustomerAccountRepository,
	organizationId: string,
	membershipId: string | null,
	customerByGrantId: ReadonlyMap<string, string>,
	profileNameByCustomerId: ReadonlyMap<string, string>,
	snapshotName: string | null,
	customerNameCache: Map<string, string | null>,
): Promise<string | null> {
	const targetId = membershipId ? customerByGrantId.get(membershipId) : null;
	if (targetId) {
		const profileName = normalizeDisplayName(
			profileNameByCustomerId.get(targetId),
		);
		if (profileName) return profileName;
		if (!customerNameCache.has(targetId)) {
			const customer = await repository.getCustomer(organizationId, targetId);
			customerNameCache.set(
				targetId,
				normalizeDisplayName(customer?.name.value),
			);
		}
		const customerName = customerNameCache.get(targetId);
		if (customerName) return customerName;
	}
	return normalizeDisplayName(snapshotName);
}

export async function loadInMemoryReportRoleFlags(
	deps: InMemoryReportDeps,
	organizationId: string,
	customerId: string,
	regReader: ClassRegistrationReader | undefined,
): Promise<InMemoryReportRoleContext> {
	const [
		ownChildren,
		parentRegs,
		entitlementGrants,
		teacherProfile,
		accompanistGrants,
		accompanistProfile,
	] = await Promise.all([
		deps.repository.listChildren(organizationId, customerId),
		regReader
			? regReader.listByParent(organizationId, customerId)
			: Promise.resolve([]),
		deps.organizations.listEntitlementGrantSnapshots(
			organizationId,
			customerId,
		),
		deps.organizations.getTeacherProfile(organizationId, customerId),
		deps.organizations.listAccompanistMembershipGrants({
			organizationId,
			customerId,
		}),
		deps.organizations.getAccompanistProfile(organizationId, customerId),
	]);
	const teacherGrants = entitlementGrants.filter(
		(g) =>
			g.entitlementClass === "teacher_membership" && g.status !== "revoked",
	);
	const activeOrHistoricalAccompanistGrants = accompanistGrants.filter(
		(g) => g.status !== "revoked",
	);
	return {
		flags: {
			hasParentData:
				ownChildren.length > 0 ||
				parentRegs.some((r) => r.state !== "discarded"),
			hasTeacherRole:
				teacherGrants.length > 0 ||
				(teacherProfile !== null &&
					teacherProfile.approval_status !== "rejected"),
			hasAccompanistRole:
				activeOrHistoricalAccompanistGrants.length > 0 ||
				(accompanistProfile !== null &&
					accompanistProfile.approval_status !== "rejected"),
		},
		ownChildNames: new Map(ownChildren.map((ch) => [ch.id, ch.displayName])),
		teacherGrantIds: new Set(teacherGrants.map((g) => g.id)),
		accompanistGrantIds: new Set(
			activeOrHistoricalAccompanistGrants.map((g) => g.id),
		),
	};
}

async function buildInMemoryRows(
	input: LoadInMemoryReportRowsInput,
	activeRole: RegistrationReportRole,
	candidateRegs: readonly ClassRegistrationRecord[],
): Promise<RegistrationReportRow[]> {
	const {
		deps,
		organizationId,
		customerId,
		festival,
		festivals,
		regReader,
		roleContext,
	} = input;
	const lookups = await buildInMemoryLookups(
		deps,
		organizationId,
		festival ? [festival] : festivals,
	);
	const childrenByParent = new Map<string, Map<string, string>>([
		[customerId, roleContext.ownChildNames],
	]);
	const customerNameCache = new Map<string, string | null>();
	const rows: RegistrationReportRow[] = [];

	for (const reg of candidateRegs) {
		const details = await regReader.findDetailsByRegistrationId(
			organizationId,
			reg.id,
		);
		if (
			activeRole === "teacher" &&
			(!details ||
				!roleContext.teacherGrantIds.has(details.teacherMembershipId))
		) {
			continue;
		}
		if (
			activeRole === "accompanist" &&
			(!details?.accompanistMembershipId ||
				!roleContext.accompanistGrantIds.has(details.accompanistMembershipId))
		) {
			continue;
		}

		let parentChildren = childrenByParent.get(reg.parentCustomerId);
		if (!parentChildren) {
			const loaded = await deps.repository.listChildren(
				organizationId,
				reg.parentCustomerId,
			);
			parentChildren = new Map(loaded.map((ch) => [ch.id, ch.displayName]));
			childrenByParent.set(reg.parentCustomerId, parentChildren);
		}
		const studentName = parentChildren.get(reg.childId);
		const fest = lookups.festivalsById.get(reg.festivalId);
		const fc = lookups.classesByKey.get(
			`${reg.festivalId}:${reg.festivalClassId}`,
		);
		if (!studentName || !fest || !fc || reg.state === "discarded") continue;

		const teacherName = await resolveProfessionalName(
			deps.repository,
			organizationId,
			details?.teacherMembershipId ?? null,
			lookups.teacherCustomerByGrantId,
			lookups.teacherProfileNameByCustomerId,
			details?.registrationSnapshot?.teacher.name ?? null,
			customerNameCache,
		);
		const accompanistName = await resolveProfessionalName(
			deps.repository,
			organizationId,
			details?.accompanistMembershipId ?? null,
			lookups.accompanistCustomerByGrantId,
			lookups.accompanistProfileNameByCustomerId,
			details?.registrationSnapshot?.accompanist?.name ?? null,
			customerNameCache,
		);
		const state = reg.state as Exclude<ClassRegistrationState, "discarded">;
		const publishedAssignment =
			state === "registered"
				? lookups.publishedAssignmentsByFestivalId
						.get(reg.festivalId)
						?.get(reg.id)
				: undefined;
		const publishedRoomName = publishedAssignment
			? lookups.roomNamesByKey.get(
					`${reg.festivalId}:${publishedAssignment.roomId}`,
				)
			: undefined;
		const classTime =
			publishedAssignment && publishedRoomName
				? formatPublishedSectionStart(
						publishedAssignment.sectionStartLocal,
						lookups.organizationTimezone,
					)
				: SCHEDULE_NOT_YET_AVAILABLE;
		const room =
			publishedAssignment && publishedRoomName
				? publishedRoomName
				: SCHEDULE_NOT_YET_AVAILABLE;
		rows.push({
			registrationId: reg.id,
			festivalId: reg.festivalId,
			festivalShortName: fest.shortName,
			festivalName: fest.name,
			divisionId: fc.divisionId,
			divisionName: lookups.divisionsById.get(fc.divisionId) ?? "",
			classId: reg.festivalClassId,
			className: fc.displayName,
			studentName,
			state,
			statusLabel: formatRegistrationReportStatus(state),
			accompanistName,
			teacherName,
			classTime,
			room,
			isCollaborativeDraft: activeRole === "parent" && state === "draft",
			repertoireSummary: formatRepertoireSummary(details?.repertoireJson),
			queuedAt: reg.queuedAt,
			offeredAt: reg.offeredAt,
			registeredAt: reg.registeredAt,
			withdrawnAt: reg.withdrawnAt,
		});
	}

	return rows;
}

export async function loadInMemoryParentRows(
	input: LoadInMemoryReportRowsInput,
): Promise<RegistrationReportRow[]> {
	const candidateRegs = (
		await input.regReader.listByParent(
			input.organizationId,
			input.customerId,
			input.festival?.id,
		)
	).filter((r) => r.state !== "discarded");
	return buildInMemoryRows(input, "parent", candidateRegs);
}

export async function loadInMemoryProfessionalRows(
	input: LoadInMemoryReportRowsInput,
	activeRole: "teacher" | "accompanist",
): Promise<RegistrationReportRow[]> {
	const candidateRegs = (
		(await input.regReader.listByOrganization?.(
			input.organizationId,
			input.festival?.id,
		)) ?? []
	).filter(isProfessionalVisibleRegistration);
	return buildInMemoryRows(input, activeRole, candidateRegs);
}
