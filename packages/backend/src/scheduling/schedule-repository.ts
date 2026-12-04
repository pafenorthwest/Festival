import { randomUUID } from "node:crypto";
import {
	AppError,
	type ScheduleAssignmentInputRow,
	type ScheduleValidationIssue,
	type ScheduleVersionStatus,
	type ScheduleVersionSummary,
} from "@festival/common";
import type { sql } from "bun";

export type SqlRunner = Pick<typeof sql, "unsafe">;

export interface ScheduleDraftRowRecord {
	id: string;
	organizationId: string;
	festivalId: string;
	scheduleVersionId: string;
	rowNumber: number;
	registrationId: string;
	sectionStartRaw: string;
	roomRaw: string;
	createdAt: string;
}

export interface ScheduleAssignmentRecord {
	id: string;
	organizationId: string;
	festivalId: string;
	scheduleVersionId: string;
	classRegistrationId: string;
	roomId: string;
	sectionStartAt: string;
	sectionStartLocal: string;
	rowNumber: number;
	createdAt: string;
}

export interface ResolvedScheduleAssignment {
	rowNumber: number;
	classRegistrationId: string;
	roomId: string;
	sectionStartAt: Date;
	sectionStartLocal: string;
}

export interface CreateScheduleDraftInput {
	organizationId: string;
	festivalId: string;
	createdByUid: string;
	sourceFilename?: string | null;
	idempotencyKey?: string | null;
	rows?: readonly ScheduleAssignmentInputRow[];
}

export interface PublishScheduleDraftInput {
	organizationId: string;
	festivalId: string;
	versionId: string;
	publishedByUid: string;
	publishIdempotencyKey?: string | null;
	revalidate: (
		rows: readonly ScheduleAssignmentInputRow[],
		tx?: SqlRunner,
	) => Promise<ResolvedScheduleAssignment[]>;
}

export class ScheduleValidationResultError extends AppError {
	readonly issues: ScheduleValidationIssue[];

	constructor(
		issues: readonly ScheduleValidationIssue[],
		message = "Schedule validation failed.",
	) {
		const copy = issues.map((issue) => ({ ...issue }));
		super(message, 422, "schedule_validation_failed", { issues: copy });
		this.name = "ScheduleValidationResultError";
		this.issues = copy;
	}
}

export interface ScheduleRepository {
	getSchemaName?(): string;
	ensureReady?(): Promise<void>;
	listVersions(
		organizationId: string,
		festivalId: string,
	): Promise<ScheduleVersionSummary[]>;
	getVersion(
		organizationId: string,
		festivalId: string,
		versionId: string,
	): Promise<ScheduleVersionSummary | null>;
	createDraft(input: CreateScheduleDraftInput): Promise<ScheduleVersionSummary>;
	appendDraftRows(
		organizationId: string,
		festivalId: string,
		versionId: string,
		rows: readonly ScheduleAssignmentInputRow[],
	): Promise<{ stagedRowCount: number }>;
	listDraftRows(
		organizationId: string,
		festivalId: string,
		versionId: string,
	): Promise<ScheduleAssignmentInputRow[]>;
	getPublishedAssignments(
		organizationId: string,
		festivalId: string,
	): Promise<Map<string, { sectionStartLocal: string; roomId: string }>>;
	publishDraftAtomic(
		input: PublishScheduleDraftInput,
	): Promise<ScheduleVersionSummary>;
}

interface StoredVersion {
	id: string;
	organizationId: string;
	festivalId: string;
	versionNumber: number;
	status: ScheduleVersionStatus;
	sourceFilename: string | null;
	idempotencyKey: string | null;
	publishIdempotencyKey: string | null;
	createdByUid: string;
	publishedByUid: string | null;
	createdAt: string;
	updatedAt: string;
	publishedAt: string | null;
	supersededAt: string | null;
}

function normalizeOptionalKey(value: string | null | undefined): string | null {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : null;
}

export class InMemoryScheduleRepository implements ScheduleRepository {
	private readonly versions = new Map<string, StoredVersion>();
	private readonly draftRows = new Map<
		string,
		Map<number, ScheduleDraftRowRecord>
	>();
	private readonly assignments = new Map<
		string,
		Map<string, ScheduleAssignmentRecord>
	>();

	async ensureReady(): Promise<void> {}

	private toSummary(version: StoredVersion): ScheduleVersionSummary {
		return {
			id: version.id,
			organizationId: version.organizationId,
			festivalId: version.festivalId,
			versionNumber: version.versionNumber,
			status: version.status,
			sourceFilename: version.sourceFilename,
			assignmentCount: this.assignments.get(version.id)?.size ?? 0,
			stagedRowCount: this.draftRows.get(version.id)?.size ?? 0,
			createdByUid: version.createdByUid,
			publishedByUid: version.publishedByUid,
			createdAt: version.createdAt,
			updatedAt: version.updatedAt,
			publishedAt: version.publishedAt,
			supersededAt: version.supersededAt,
		};
	}

	private findStoredVersion(
		organizationId: string,
		festivalId: string,
		versionId: string,
	): StoredVersion | null {
		const version = this.versions.get(versionId);
		if (
			!version ||
			version.organizationId !== organizationId ||
			version.festivalId !== festivalId
		) {
			return null;
		}
		return version;
	}

	private stageRows(
		version: StoredVersion,
		rows: readonly ScheduleAssignmentInputRow[],
		nowIso: string,
	): number {
		let bucket = this.draftRows.get(version.id);
		if (!bucket) {
			bucket = new Map();
			this.draftRows.set(version.id, bucket);
		}
		for (const row of rows) {
			if (bucket.has(row.rowNumber)) continue;
			bucket.set(row.rowNumber, {
				id: randomUUID(),
				organizationId: version.organizationId,
				festivalId: version.festivalId,
				scheduleVersionId: version.id,
				rowNumber: row.rowNumber,
				registrationId: row.registrationId,
				sectionStartRaw: row.sectionStart,
				roomRaw: row.room,
				createdAt: nowIso,
			});
		}
		return bucket.size;
	}

	async listVersions(
		organizationId: string,
		festivalId: string,
	): Promise<ScheduleVersionSummary[]> {
		return [...this.versions.values()]
			.filter(
				(v) =>
					v.organizationId === organizationId && v.festivalId === festivalId,
			)
			.sort((a, b) => b.versionNumber - a.versionNumber)
			.map((v) => this.toSummary(v));
	}

	async getVersion(
		organizationId: string,
		festivalId: string,
		versionId: string,
	): Promise<ScheduleVersionSummary | null> {
		const version = this.findStoredVersion(
			organizationId,
			festivalId,
			versionId,
		);
		return version ? this.toSummary(version) : null;
	}

	async createDraft(
		input: CreateScheduleDraftInput,
	): Promise<ScheduleVersionSummary> {
		const idempotencyKey = normalizeOptionalKey(input.idempotencyKey);
		if (idempotencyKey) {
			const existing = [...this.versions.values()].find(
				(v) =>
					v.organizationId === input.organizationId &&
					v.festivalId === input.festivalId &&
					v.idempotencyKey === idempotencyKey,
			);
			if (existing) return this.toSummary(existing);
		}

		let maxVersion = 0;
		for (const v of this.versions.values()) {
			if (
				v.organizationId === input.organizationId &&
				v.festivalId === input.festivalId &&
				v.versionNumber > maxVersion
			) {
				maxVersion = v.versionNumber;
			}
		}

		const nowIso = new Date().toISOString();
		const version: StoredVersion = {
			id: randomUUID(),
			organizationId: input.organizationId,
			festivalId: input.festivalId,
			versionNumber: maxVersion + 1,
			status: "draft",
			sourceFilename: normalizeOptionalKey(input.sourceFilename),
			idempotencyKey,
			publishIdempotencyKey: null,
			createdByUid: input.createdByUid,
			publishedByUid: null,
			createdAt: nowIso,
			updatedAt: nowIso,
			publishedAt: null,
			supersededAt: null,
		};
		this.versions.set(version.id, version);
		this.draftRows.set(version.id, new Map());
		this.assignments.set(version.id, new Map());
		if (input.rows && input.rows.length > 0) {
			this.stageRows(version, input.rows, nowIso);
		}
		return this.toSummary(version);
	}

	async appendDraftRows(
		organizationId: string,
		festivalId: string,
		versionId: string,
		rows: readonly ScheduleAssignmentInputRow[],
	): Promise<{ stagedRowCount: number }> {
		const version = this.findStoredVersion(
			organizationId,
			festivalId,
			versionId,
		);
		if (!version) throw new AppError("Schedule version not found.", 404);
		if (version.status !== "draft") {
			throw new AppError(
				"Only draft schedule versions can accept staged rows.",
				409,
			);
		}
		const nowIso = new Date().toISOString();
		const stagedRowCount = this.stageRows(version, rows, nowIso);
		if (rows.length > 0) version.updatedAt = nowIso;
		return { stagedRowCount };
	}

	async listDraftRows(
		organizationId: string,
		festivalId: string,
		versionId: string,
	): Promise<ScheduleAssignmentInputRow[]> {
		const version = this.findStoredVersion(
			organizationId,
			festivalId,
			versionId,
		);
		if (!version) throw new AppError("Schedule version not found.", 404);
		const bucket = this.draftRows.get(version.id);
		if (!bucket) return [];
		return [...bucket.values()]
			.sort((a, b) => a.rowNumber - b.rowNumber)
			.map((row) => ({
				rowNumber: row.rowNumber,
				registrationId: row.registrationId,
				sectionStart: row.sectionStartRaw,
				room: row.roomRaw,
			}));
	}

	async getPublishedAssignments(
		organizationId: string,
		festivalId: string,
	): Promise<Map<string, { sectionStartLocal: string; roomId: string }>> {
		const published = [...this.versions.values()].find(
			(v) =>
				v.organizationId === organizationId &&
				v.festivalId === festivalId &&
				v.status === "published",
		);
		const result = new Map<
			string,
			{ sectionStartLocal: string; roomId: string }
		>();
		if (!published) return result;
		const rows = this.assignments.get(published.id);
		if (!rows) return result;
		for (const assignment of rows.values()) {
			result.set(assignment.classRegistrationId, {
				sectionStartLocal: assignment.sectionStartLocal,
				roomId: assignment.roomId,
			});
		}
		return result;
	}

	async publishDraftAtomic(
		input: PublishScheduleDraftInput,
	): Promise<ScheduleVersionSummary> {
		const publishKey = normalizeOptionalKey(input.publishIdempotencyKey);
		if (publishKey) {
			const existing = [...this.versions.values()].find(
				(v) =>
					v.organizationId === input.organizationId &&
					v.festivalId === input.festivalId &&
					v.publishIdempotencyKey === publishKey,
			);
			if (existing) {
				if (existing.id !== input.versionId) {
					throw new AppError(
						"Publish idempotency key was already used for another schedule version.",
						409,
					);
				}
				if (existing.status === "published") {
					return this.toSummary(existing);
				}
				throw new AppError(
					"Publish idempotency key was already used for a superseded schedule version.",
					409,
				);
			}
		}

		const target = this.findStoredVersion(
			input.organizationId,
			input.festivalId,
			input.versionId,
		);
		if (!target) throw new AppError("Schedule version not found.", 404);
		if (target.status === "published") return this.toSummary(target);
		if (target.status === "superseded") {
			throw new AppError(
				"Superseded schedule versions cannot be published.",
				409,
			);
		}

		const draftRows = await this.listDraftRows(
			input.organizationId,
			input.festivalId,
			input.versionId,
		);
		const resolved = await input.revalidate(draftRows);
		const nowIso = new Date().toISOString();
		const assignmentMap = new Map<string, ScheduleAssignmentRecord>();
		for (const item of resolved) {
			if (assignmentMap.has(item.classRegistrationId)) continue;
			assignmentMap.set(item.classRegistrationId, {
				id: randomUUID(),
				organizationId: input.organizationId,
				festivalId: input.festivalId,
				scheduleVersionId: target.id,
				classRegistrationId: item.classRegistrationId,
				roomId: item.roomId,
				sectionStartAt: item.sectionStartAt.toISOString(),
				sectionStartLocal: item.sectionStartLocal,
				rowNumber: item.rowNumber,
				createdAt: nowIso,
			});
		}

		for (const existing of this.versions.values()) {
			if (
				existing.organizationId === input.organizationId &&
				existing.festivalId === input.festivalId &&
				existing.status === "published" &&
				existing.id !== target.id
			) {
				existing.status = "superseded";
				existing.supersededAt = nowIso;
				existing.updatedAt = nowIso;
			}
		}

		this.assignments.set(target.id, assignmentMap);
		target.status = "published";
		target.publishedAt = nowIso;
		target.updatedAt = nowIso;
		target.publishedByUid = input.publishedByUid;
		target.publishIdempotencyKey = publishKey;
		return this.toSummary(target);
	}
}
