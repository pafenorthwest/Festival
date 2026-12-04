import {
	AppError,
	type FestivalRecord,
	type ScheduleAssignmentInputRow,
	type ScheduleDryRunResult,
	type ScheduleVersionSummary,
	type ScheduleVersionsResponse,
	serializeEligibleRosterCsv,
} from "@festival/common";
import type { CustomerAccountRepository } from "../customer/customer-account-repository.js";
import type { CustomerAvailabilityRepository } from "../customer/customer-availability-repository.js";
import type { ClassRegistrationReader } from "../customer/customer-registration-canonical-mappers.js";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import type { RoomRepository } from "../rooms/room-repository.js";
import {
	type ScheduleRepository,
	ScheduleValidationResultError,
	type SqlRunner,
} from "./schedule-repository.js";
import {
	loadEligibleRosterRowsInMemory,
	loadEligibleRosterRowsPostgres,
	loadValidationContextInMemory,
	loadValidationContextPostgres,
	type ScheduleValidationContext,
} from "./schedule-roster-queries.js";
import { validateScheduleAssignmentRows } from "./schedule-validation.js";

export interface ScheduleServiceDeps {
	repository: ScheduleRepository;
	organizations: OrganizationRepository;
	rooms: RoomRepository;
	availability?: CustomerAvailabilityRepository;
	customers?: CustomerAccountRepository;
	classRegistrations?: ClassRegistrationReader;
}

export interface CreateScheduleDraftOptions {
	sourceFilename?: string | null;
	idempotencyKey?: string | null;
	rows?: readonly ScheduleAssignmentInputRow[];
}

function sanitizeFilenameSegment(value: string): string {
	const cleaned = value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return cleaned || "festival";
}

export class ScheduleService {
	constructor(private readonly deps: ScheduleServiceDeps) {}

	private async requireFestival(
		organizationId: string,
		festivalShortName: string,
	): Promise<FestivalRecord> {
		const trimmed = festivalShortName.trim();
		if (!trimmed) throw new AppError("Festival short name is required.", 400);
		const festival = await this.deps.organizations.findFestivalByShortName(
			organizationId,
			trimmed,
		);
		if (!festival) throw new AppError("Festival not found.", 404);
		return festival;
	}

	private async loadValidationContext(
		organizationId: string,
		festival: FestivalRecord,
		timezone: string,
		tx?: SqlRunner,
	): Promise<ScheduleValidationContext> {
		const schemaName = this.deps.repository.getSchemaName?.();
		if (schemaName) {
			return loadValidationContextPostgres(
				schemaName,
				organizationId,
				festival,
				timezone,
				tx,
			);
		}
		return loadValidationContextInMemory(
			this.deps,
			organizationId,
			festival,
			timezone,
		);
	}

	async exportEligibleRosterCsv(
		organizationId: string,
		festivalShortName: string,
	): Promise<{ filename: string; csv: string; rowCount: number }> {
		const festival = await this.requireFestival(
			organizationId,
			festivalShortName,
		);
		const schemaName = this.deps.repository.getSchemaName?.();
		const rows = schemaName
			? await loadEligibleRosterRowsPostgres(
					schemaName,
					organizationId,
					festival.id,
				)
			: await loadEligibleRosterRowsInMemory(
					this.deps,
					organizationId,
					festival.id,
				);
		return {
			filename: `${sanitizeFilenameSegment(festival.shortName)}-eligible-roster.csv`,
			csv: serializeEligibleRosterCsv(rows),
			rowCount: rows.length,
		};
	}

	async listVersions(
		organizationId: string,
		festivalShortName: string,
	): Promise<ScheduleVersionsResponse> {
		const [festival, timezone] = await Promise.all([
			this.requireFestival(organizationId, festivalShortName),
			this.deps.organizations.getOrganizationTimezone(organizationId),
		]);
		const versions = await this.deps.repository.listVersions(
			organizationId,
			festival.id,
		);
		const activePublishedVersionId =
			versions.find((version) => version.status === "published")?.id ?? null;
		return {
			festivalId: festival.id,
			festivalShortName: festival.shortName,
			timezone,
			activePublishedVersionId,
			versions,
		};
	}

	async createDraft(
		organizationId: string,
		festivalShortName: string,
		actorUid: string,
		input: CreateScheduleDraftOptions = {},
	): Promise<ScheduleVersionSummary> {
		const festival = await this.requireFestival(
			organizationId,
			festivalShortName,
		);
		return this.deps.repository.createDraft({
			organizationId,
			festivalId: festival.id,
			createdByUid: actorUid,
			sourceFilename: input.sourceFilename ?? null,
			idempotencyKey: input.idempotencyKey ?? null,
			rows: input.rows,
		});
	}

	async appendDraftRows(
		organizationId: string,
		festivalShortName: string,
		versionId: string,
		rows: readonly ScheduleAssignmentInputRow[],
	): Promise<{ versionId: string; stagedRowCount: number }> {
		const festival = await this.requireFestival(
			organizationId,
			festivalShortName,
		);
		const result = await this.deps.repository.appendDraftRows(
			organizationId,
			festival.id,
			versionId,
			rows,
		);
		return { versionId, stagedRowCount: result.stagedRowCount };
	}

	async validateDraft(
		organizationId: string,
		festivalShortName: string,
		versionId: string,
	): Promise<ScheduleDryRunResult> {
		const [festival, timezone] = await Promise.all([
			this.requireFestival(organizationId, festivalShortName),
			this.deps.organizations.getOrganizationTimezone(organizationId),
		]);
		const version = await this.deps.repository.getVersion(
			organizationId,
			festival.id,
			versionId,
		);
		if (!version) throw new AppError("Schedule version not found.", 404);
		const [rows, context] = await Promise.all([
			this.deps.repository.listDraftRows(
				organizationId,
				festival.id,
				versionId,
			),
			this.loadValidationContext(organizationId, festival, timezone),
		]);
		const validation = validateScheduleAssignmentRows({ rows, ...context });
		return {
			versionId: version.id,
			versionNumber: version.versionNumber,
			valid: validation.issues.length === 0,
			totalRows: rows.length,
			validRowCount: validation.resolved.length,
			issues: validation.issues,
		};
	}

	async publishDraft(
		organizationId: string,
		festivalShortName: string,
		versionId: string,
		actorUid: string,
		idempotencyKey?: string | null,
	): Promise<ScheduleVersionSummary> {
		const [festival, timezone] = await Promise.all([
			this.requireFestival(organizationId, festivalShortName),
			this.deps.organizations.getOrganizationTimezone(organizationId),
		]);
		return this.deps.repository.publishDraftAtomic({
			organizationId,
			festivalId: festival.id,
			versionId,
			publishedByUid: actorUid,
			publishIdempotencyKey: idempotencyKey ?? null,
			revalidate: async (rows, tx) => {
				const context = await this.loadValidationContext(
					organizationId,
					festival,
					timezone,
					tx,
				);
				const validation = validateScheduleAssignmentRows({
					rows,
					...context,
				});
				if (validation.issues.length > 0) {
					throw new ScheduleValidationResultError(validation.issues);
				}
				return validation.resolved;
			},
		});
	}
}
