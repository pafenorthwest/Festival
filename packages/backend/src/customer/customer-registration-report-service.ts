import {
	AppError,
	type FestivalRecord,
	formatPublishedSectionStart,
	formatRegistrationReportStatus,
	isRegistrationReportRole,
	type RegistrationReportResponse,
	type RegistrationReportRole,
	type RegistrationReportRow,
	SCHEDULE_NOT_YET_AVAILABLE,
} from "@festival/common";
import type { CustomerOAuthSessionService } from "../domains/customer-identity/index.js";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import type { RoomRepository } from "../rooms/room-repository.js";
import type { ScheduleRepository } from "../scheduling/schedule-repository.js";
import type { CustomerAccountRepository } from "./customer-account-repository.js";
import type { ClassRegistrationReader } from "./customer-registration-canonical-mappers.js";
import {
	formatRepertoireSummary,
	loadInMemoryParentRows,
	loadInMemoryProfessionalRows,
	loadInMemoryReportRoleFlags,
	normalizeDisplayName,
} from "./customer-registration-report-in-memory.js";
import {
	type CustomerReportRoleFlags,
	queryCustomerReportRoleFlagsSql,
	queryParentRegistrationReportSql,
	queryProfessionalRegistrationReportSql,
	type RawRegistrationReportRow,
} from "./customer-registration-report-queries.js";

export { formatRepertoireSummary };

type SchemaAwareCustomerAccountRepository = CustomerAccountRepository & {
	getSchemaName?: () => string;
};

type ReportSessionPort = Pick<CustomerOAuthSessionService, "validateSession">;

export interface GetRegistrationReportOptions {
	role?: string;
	festivalShortName?: string;
}

export interface CustomerRegistrationReportServiceDeps {
	repository: CustomerAccountRepository;
	organizations: OrganizationRepository;
	oauth: ReportSessionPort;
	classRegistrations?: ClassRegistrationReader;
	scheduleRepository?: ScheduleRepository;
	roomRepository?: RoomRepository;
}

function toIsoOrNull(value: string | Date | null | undefined): string | null {
	if (value === null || value === undefined) return null;
	return value instanceof Date ? value.toISOString() : String(value);
}

function resolveAvailableRoles(
	flags: CustomerReportRoleFlags,
): RegistrationReportRole[] {
	const roles: RegistrationReportRole[] = [];
	if (flags.hasParentData) roles.push("parent");
	if (flags.hasTeacherRole) roles.push("teacher");
	if (flags.hasAccompanistRole) roles.push("accompanist");
	return roles.length > 0 ? roles : ["parent"];
}

function resolveActiveRole(
	requestedRole: RegistrationReportRole | undefined,
	availableRoles: readonly RegistrationReportRole[],
): RegistrationReportRole {
	if (!requestedRole) return availableRoles[0] ?? "parent";
	if (!availableRoles.includes(requestedRole)) {
		throw new AppError(
			"Forbidden: role is not available for this account.",
			403,
		);
	}
	return requestedRole;
}

function compareReportRows(
	a: RegistrationReportRow,
	b: RegistrationReportRow,
): number {
	return (
		a.festivalName.localeCompare(b.festivalName) ||
		a.divisionName.localeCompare(b.divisionName) ||
		a.className.localeCompare(b.className) ||
		a.studentName.localeCompare(b.studentName) ||
		a.registrationId.localeCompare(b.registrationId)
	);
}

function mapSqlRowToReportRow(
	raw: RawRegistrationReportRow,
	activeRole: RegistrationReportRole,
): RegistrationReportRow {
	const state = raw.state;
	const hasPublishedSchedule =
		state === "registered" &&
		Boolean(raw.published_section_start_local) &&
		Boolean(raw.published_room_name);
	const classTime =
		hasPublishedSchedule && raw.published_section_start_local
			? formatPublishedSectionStart(
					raw.published_section_start_local,
					raw.organization_timezone ?? "UTC",
				)
			: SCHEDULE_NOT_YET_AVAILABLE;
	const room =
		hasPublishedSchedule && raw.published_room_name
			? raw.published_room_name
			: SCHEDULE_NOT_YET_AVAILABLE;
	return {
		registrationId: raw.registration_id,
		festivalId: raw.festival_id,
		festivalShortName: raw.festival_short_name,
		festivalName: raw.festival_name,
		divisionId: raw.division_id,
		divisionName: raw.division_name ?? "",
		classId: raw.class_id,
		className: raw.class_name,
		studentName: raw.student_name,
		state,
		statusLabel: formatRegistrationReportStatus(state),
		accompanistName: normalizeDisplayName(raw.accompanist_name),
		teacherName: normalizeDisplayName(raw.teacher_name),
		classTime,
		room,
		isCollaborativeDraft: activeRole === "parent" && state === "draft",
		repertoireSummary: formatRepertoireSummary(raw.repertoire_json),
		queuedAt: toIsoOrNull(raw.queued_at),
		offeredAt: toIsoOrNull(raw.offered_at),
		registeredAt: toIsoOrNull(raw.registered_at),
		withdrawnAt: toIsoOrNull(raw.withdrawn_at),
	};
}

export class CustomerRegistrationReportService {
	constructor(private readonly deps: CustomerRegistrationReportServiceDeps) {}

	async getRegistrationReport(
		slug: string,
		sessionToken: string | undefined,
		options: GetRegistrationReportOptions = {},
		classRegistrations?: ClassRegistrationReader,
	): Promise<RegistrationReportResponse> {
		const session = await this.deps.oauth.validateSession(
			slug,
			sessionToken ?? "",
		);
		const requestedRole = this.parseRequestedRole(options.role);
		const festivals = await this.deps.organizations.listFestivals(
			session.organizationId,
		);
		const festival = this.resolveFestivalFilter(
			festivals,
			options.festivalShortName,
		);

		const schemaName = (
			this.deps.repository as SchemaAwareCustomerAccountRepository
		).getSchemaName?.();
		if (schemaName) {
			return this.loadFromPostgres(
				schemaName,
				session.organizationId,
				session.customerId,
				requestedRole,
				festival,
			);
		}

		return this.loadFromInMemory(
			session.organizationId,
			session.customerId,
			requestedRole,
			festival,
			festivals,
			classRegistrations ?? this.deps.classRegistrations,
		);
	}

	private parseRequestedRole(
		rawRole: string | undefined,
	): RegistrationReportRole | undefined {
		const trimmed = rawRole?.trim();
		if (!trimmed) return undefined;
		if (!isRegistrationReportRole(trimmed)) {
			throw new AppError("Invalid registration report role.", 400);
		}
		return trimmed;
	}

	private resolveFestivalFilter(
		festivals: readonly FestivalRecord[],
		festivalShortName: string | undefined,
	): FestivalRecord | undefined {
		const trimmed = festivalShortName?.trim();
		if (!trimmed) return undefined;
		const match = festivals.find((f) => f.shortName === trimmed);
		if (!match) throw new AppError("Festival not found.", 404);
		return match;
	}

	private async loadFromPostgres(
		schemaName: string,
		organizationId: string,
		customerId: string,
		requestedRole: RegistrationReportRole | undefined,
		festival: FestivalRecord | undefined,
	): Promise<RegistrationReportResponse> {
		const flags = await queryCustomerReportRoleFlagsSql(
			schemaName,
			organizationId,
			customerId,
		);
		const availableRoles = resolveAvailableRoles(flags);
		const activeRole = resolveActiveRole(requestedRole, availableRoles);
		const rawRows =
			activeRole === "parent"
				? await queryParentRegistrationReportSql(
						schemaName,
						organizationId,
						customerId,
						festival?.id,
					)
				: await queryProfessionalRegistrationReportSql(
						schemaName,
						organizationId,
						customerId,
						activeRole,
						festival?.id,
					);
		const rows = rawRows
			.map((raw) => mapSqlRowToReportRow(raw, activeRole))
			.sort(compareReportRows);
		return {
			role: activeRole,
			availableRoles,
			festivalShortName: festival?.shortName ?? null,
			rows,
		};
	}

	private async loadFromInMemory(
		organizationId: string,
		customerId: string,
		requestedRole: RegistrationReportRole | undefined,
		festival: FestivalRecord | undefined,
		festivals: readonly FestivalRecord[],
		regReader: ClassRegistrationReader | undefined,
	): Promise<RegistrationReportResponse> {
		const roleContext = await loadInMemoryReportRoleFlags(
			this.deps,
			organizationId,
			customerId,
			regReader,
		);
		const availableRoles = resolveAvailableRoles(roleContext.flags);
		const activeRole = resolveActiveRole(requestedRole, availableRoles);
		if (!regReader) {
			return {
				role: activeRole,
				availableRoles,
				festivalShortName: festival?.shortName ?? null,
				rows: [],
			};
		}

		const rowInput = {
			deps: this.deps,
			organizationId,
			customerId,
			festival,
			festivals,
			regReader,
			roleContext,
		};
		const rows =
			activeRole === "parent"
				? await loadInMemoryParentRows(rowInput)
				: await loadInMemoryProfessionalRows(rowInput, activeRole);

		return {
			role: activeRole,
			availableRoles,
			festivalShortName: festival?.shortName ?? null,
			rows: rows.sort(compareReportRows),
		};
	}
}
