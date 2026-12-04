import { randomUUID } from "node:crypto";
import {
	AppError,
	type ScheduleAssignmentInputRow,
	type ScheduleVersionStatus,
	type ScheduleVersionSummary,
} from "@festival/common";
import { sql } from "bun";
import {
	defaultPostgresSchemaName,
	initializePostgresSchema,
	postgresSchemaName,
} from "../infra/s09-infra.js";
import {
	type DraftRowSqlRow,
	insertAssignmentsTx,
	insertDraftRowsTx,
	lockFestivalRowTx,
	mapVersionSummary,
	normalizeOptionalKey,
	type PublishedAssignmentSqlRow,
	queryVersionById,
	type ScheduleVersionRow,
} from "./postgres-schedule-queries.js";
import type {
	CreateScheduleDraftInput,
	PublishScheduleDraftInput,
	ScheduleRepository,
} from "./schedule-repository.js";

export class PostgresScheduleRepository implements ScheduleRepository {
	private readonly schema: string;

	constructor(schemaName = defaultPostgresSchemaName()) {
		this.schema = postgresSchemaName(schemaName);
	}

	getSchemaName(): string {
		return this.schema;
	}

	async ensureReady(): Promise<void> {
		await initializePostgresSchema(this.schema);
	}

	async listVersions(
		organizationId: string,
		festivalId: string,
	): Promise<ScheduleVersionSummary[]> {
		const schema = this.schema;
		const rows = (await sql.unsafe(
			`SELECT
				v.id, v.organization_id, v.festival_id, v.version_number, v.status,
				v.source_filename, v.created_by_uid, v.published_by_uid,
				v.created_at, v.updated_at, v.published_at, v.superseded_at,
				(SELECT COUNT(*)::int FROM ${schema}.schedule_assignments sa WHERE sa.schedule_version_id = v.id) AS assignment_count,
				(SELECT COUNT(*)::int FROM ${schema}.schedule_draft_rows sdr WHERE sdr.schedule_version_id = v.id) AS staged_row_count
			FROM ${schema}.schedule_versions v
			WHERE v.organization_id = $1 AND v.festival_id = $2
			ORDER BY v.version_number DESC`,
			[organizationId, festivalId],
		)) as ScheduleVersionRow[];
		return rows.map(mapVersionSummary);
	}

	getVersion(
		organizationId: string,
		festivalId: string,
		versionId: string,
	): Promise<ScheduleVersionSummary | null> {
		return queryVersionById(
			sql,
			this.schema,
			organizationId,
			festivalId,
			versionId,
		);
	}

	async createDraft(
		input: CreateScheduleDraftInput,
	): Promise<ScheduleVersionSummary> {
		const schema = this.schema;
		const idempotencyKey = normalizeOptionalKey(input.idempotencyKey);
		const sourceFilename = normalizeOptionalKey(input.sourceFilename);
		return sql.begin(async (tx) => {
			await lockFestivalRowTx(
				tx,
				schema,
				input.organizationId,
				input.festivalId,
			);
			if (idempotencyKey) {
				const existing = (await tx.unsafe(
					`SELECT id FROM ${schema}.schedule_versions
					WHERE organization_id = $1 AND festival_id = $2 AND idempotency_key = $3`,
					[input.organizationId, input.festivalId, idempotencyKey],
				)) as Array<{ id: string }>;
				if (existing[0]) {
					const summary = await queryVersionById(
						tx,
						schema,
						input.organizationId,
						input.festivalId,
						existing[0].id,
					);
					if (summary) return summary;
				}
			}

			const versionRows = (await tx.unsafe(
				`SELECT COALESCE(MAX(version_number), 0) + 1 AS next_version_number
				FROM ${schema}.schedule_versions
				WHERE organization_id = $1 AND festival_id = $2`,
				[input.organizationId, input.festivalId],
			)) as Array<{ next_version_number: number | string }>;
			const nextVersionNumber = Number(
				versionRows[0]?.next_version_number ?? 1,
			);
			const versionId = randomUUID();

			await tx.unsafe(
				`INSERT INTO ${schema}.schedule_versions (
					id, organization_id, festival_id, version_number,
					status, source_filename, idempotency_key, created_by_uid
				) VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7)`,
				[
					versionId,
					input.organizationId,
					input.festivalId,
					nextVersionNumber,
					sourceFilename,
					idempotencyKey,
					input.createdByUid,
				],
			);

			if (input.rows && input.rows.length > 0) {
				await insertDraftRowsTx(
					tx,
					schema,
					input.organizationId,
					input.festivalId,
					versionId,
					input.rows,
				);
			}

			const created = await queryVersionById(
				tx,
				schema,
				input.organizationId,
				input.festivalId,
				versionId,
			);
			if (!created) throw new AppError("Failed to create schedule draft.", 500);
			return created;
		});
	}

	async appendDraftRows(
		organizationId: string,
		festivalId: string,
		versionId: string,
		rows: readonly ScheduleAssignmentInputRow[],
	): Promise<{ stagedRowCount: number }> {
		const schema = this.schema;
		return sql.begin(async (tx) => {
			const existing = (await tx.unsafe(
				`SELECT id, status FROM ${schema}.schedule_versions
				WHERE organization_id = $1 AND festival_id = $2 AND id = $3 FOR UPDATE`,
				[organizationId, festivalId, versionId],
			)) as Array<{ id: string; status: ScheduleVersionStatus }>;
			if (!existing[0]) throw new AppError("Schedule version not found.", 404);
			if (existing[0].status !== "draft") {
				throw new AppError(
					"Only draft schedule versions can accept staged rows.",
					409,
				);
			}

			if (rows.length > 0) {
				await insertDraftRowsTx(
					tx,
					schema,
					organizationId,
					festivalId,
					versionId,
					rows,
				);
				await tx.unsafe(
					`UPDATE ${schema}.schedule_versions SET updated_at = NOW()
					WHERE organization_id = $1 AND festival_id = $2 AND id = $3`,
					[organizationId, festivalId, versionId],
				);
			}

			const countRows = (await tx.unsafe(
				`SELECT COUNT(*)::int AS staged_row_count FROM ${schema}.schedule_draft_rows
				WHERE organization_id = $1 AND festival_id = $2 AND schedule_version_id = $3`,
				[organizationId, festivalId, versionId],
			)) as Array<{ staged_row_count: number | string }>;
			return { stagedRowCount: Number(countRows[0]?.staged_row_count ?? 0) };
		});
	}

	async listDraftRows(
		organizationId: string,
		festivalId: string,
		versionId: string,
	): Promise<ScheduleAssignmentInputRow[]> {
		const schema = this.schema;
		const version = await queryVersionById(
			sql,
			schema,
			organizationId,
			festivalId,
			versionId,
		);
		if (!version) throw new AppError("Schedule version not found.", 404);
		const rows = (await sql.unsafe(
			`SELECT row_number, registration_id, section_start_raw, room_raw
			FROM ${schema}.schedule_draft_rows
			WHERE organization_id = $1 AND festival_id = $2 AND schedule_version_id = $3
			ORDER BY row_number ASC`,
			[organizationId, festivalId, versionId],
		)) as DraftRowSqlRow[];
		return rows.map((row) => ({
			rowNumber: Number(row.row_number),
			registrationId: row.registration_id,
			sectionStart: row.section_start_raw,
			room: row.room_raw,
		}));
	}

	async getPublishedAssignments(
		organizationId: string,
		festivalId: string,
	): Promise<Map<string, { sectionStartLocal: string; roomId: string }>> {
		const schema = this.schema;
		const rows = (await sql.unsafe(
			`SELECT sa.class_registration_id, sa.section_start_local, sa.room_id
			FROM ${schema}.schedule_assignments sa
			INNER JOIN ${schema}.schedule_versions sv
				ON sv.id = sa.schedule_version_id
				AND sv.organization_id = sa.organization_id
				AND sv.festival_id = sa.festival_id
			WHERE sa.organization_id = $1 AND sa.festival_id = $2 AND sv.status = 'published'`,
			[organizationId, festivalId],
		)) as PublishedAssignmentSqlRow[];
		const result = new Map<
			string,
			{ sectionStartLocal: string; roomId: string }
		>();
		for (const row of rows) {
			result.set(row.class_registration_id, {
				sectionStartLocal: row.section_start_local,
				roomId: row.room_id,
			});
		}
		return result;
	}

	async publishDraftAtomic(
		input: PublishScheduleDraftInput,
	): Promise<ScheduleVersionSummary> {
		const schema = this.schema;
		const publishKey = normalizeOptionalKey(input.publishIdempotencyKey);
		return sql.begin(async (tx) => {
			await lockFestivalRowTx(
				tx,
				schema,
				input.organizationId,
				input.festivalId,
			);
			if (publishKey) {
				const existing = (await tx.unsafe(
					`SELECT id, status FROM ${schema}.schedule_versions
					WHERE organization_id = $1 AND festival_id = $2
					  AND publish_idempotency_key = $3`,
					[input.organizationId, input.festivalId, publishKey],
				)) as Array<{ id: string; status: ScheduleVersionStatus }>;
				if (existing[0]) {
					if (existing[0].id !== input.versionId) {
						throw new AppError(
							"Publish idempotency key was already used for another schedule version.",
							409,
						);
					}
					if (existing[0].status === "published") {
						const summary = await queryVersionById(
							tx,
							schema,
							input.organizationId,
							input.festivalId,
							existing[0].id,
						);
						if (summary) return summary;
					}
					throw new AppError(
						"Publish idempotency key was already used for a superseded schedule version.",
						409,
					);
				}
			}

			const targetRows = (await tx.unsafe(
				`SELECT id, status FROM ${schema}.schedule_versions
				WHERE organization_id = $1 AND festival_id = $2 AND id = $3 FOR UPDATE`,
				[input.organizationId, input.festivalId, input.versionId],
			)) as Array<{ id: string; status: ScheduleVersionStatus }>;
			const target = targetRows[0];
			if (!target) throw new AppError("Schedule version not found.", 404);
			if (target.status === "published") {
				const summary = await queryVersionById(
					tx,
					schema,
					input.organizationId,
					input.festivalId,
					target.id,
				);
				if (summary) return summary;
			}
			if (target.status === "superseded") {
				throw new AppError(
					"Superseded schedule versions cannot be published.",
					409,
				);
			}

			const rawDraftRows = (await tx.unsafe(
				`SELECT row_number, registration_id, section_start_raw, room_raw
				FROM ${schema}.schedule_draft_rows
				WHERE organization_id = $1 AND festival_id = $2 AND schedule_version_id = $3
				ORDER BY row_number ASC`,
				[input.organizationId, input.festivalId, target.id],
			)) as DraftRowSqlRow[];
			const draftRows: ScheduleAssignmentInputRow[] = rawDraftRows.map(
				(row) => ({
					rowNumber: Number(row.row_number),
					registrationId: row.registration_id,
					sectionStart: row.section_start_raw,
					room: row.room_raw,
				}),
			);

			const resolved = await input.revalidate(draftRows, tx);
			await insertAssignmentsTx(
				tx,
				schema,
				input.organizationId,
				input.festivalId,
				target.id,
				resolved,
			);
			await tx.unsafe(
				`UPDATE ${schema}.schedule_versions
				SET status = 'superseded', superseded_at = NOW(), updated_at = NOW()
				WHERE organization_id = $1 AND festival_id = $2 AND status = 'published' AND id <> $3`,
				[input.organizationId, input.festivalId, target.id],
			);
			await tx.unsafe(
				`UPDATE ${schema}.schedule_versions
				SET status = 'published', published_at = NOW(), updated_at = NOW(),
				    published_by_uid = $4, publish_idempotency_key = $5
				WHERE organization_id = $1 AND festival_id = $2 AND id = $3`,
				[
					input.organizationId,
					input.festivalId,
					target.id,
					input.publishedByUid,
					publishKey,
				],
			);

			const published = await queryVersionById(
				tx,
				schema,
				input.organizationId,
				input.festivalId,
				target.id,
			);
			if (!published) {
				throw new AppError("Failed to load published schedule version.", 500);
			}
			return published;
		});
	}
}
