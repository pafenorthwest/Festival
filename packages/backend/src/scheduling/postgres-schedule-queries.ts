import { randomUUID } from "node:crypto";
import {
	AppError,
	type ScheduleAssignmentInputRow,
	type ScheduleVersionStatus,
	type ScheduleVersionSummary,
} from "@festival/common";
import type {
	ResolvedScheduleAssignment,
	SqlRunner,
} from "./schedule-repository.js";

export interface ScheduleVersionRow {
	id: string;
	organization_id: string;
	festival_id: string;
	version_number: number | string;
	status: ScheduleVersionStatus;
	source_filename: string | null;
	created_by_uid: string;
	published_by_uid: string | null;
	created_at: Date | string;
	updated_at: Date | string;
	published_at: Date | string | null;
	superseded_at: Date | string | null;
	assignment_count: number | string;
	staged_row_count: number | string;
}

export interface DraftRowSqlRow {
	row_number: number | string;
	registration_id: string;
	section_start_raw: string;
	room_raw: string;
}

export interface PublishedAssignmentSqlRow {
	class_registration_id: string;
	section_start_local: string;
	room_id: string;
}

function toIso(value: Date | string): string {
	return value instanceof Date ? value.toISOString() : String(value);
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
	return value === null || value === undefined ? null : toIso(value);
}

export function normalizeOptionalKey(
	value: string | null | undefined,
): string | null {
	const trimmed = value?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : null;
}

export function mapVersionSummary(
	row: ScheduleVersionRow,
): ScheduleVersionSummary {
	return {
		id: row.id,
		organizationId: row.organization_id,
		festivalId: row.festival_id,
		versionNumber: Number(row.version_number),
		status: row.status,
		sourceFilename: row.source_filename,
		assignmentCount: Number(row.assignment_count ?? 0),
		stagedRowCount: Number(row.staged_row_count ?? 0),
		createdByUid: row.created_by_uid,
		publishedByUid: row.published_by_uid,
		createdAt: toIso(row.created_at),
		updatedAt: toIso(row.updated_at),
		publishedAt: toIsoOrNull(row.published_at),
		supersededAt: toIsoOrNull(row.superseded_at),
	};
}

export async function queryVersionById(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
	versionId: string,
): Promise<ScheduleVersionSummary | null> {
	const rows = (await runner.unsafe(
		`SELECT
			v.id, v.organization_id, v.festival_id, v.version_number, v.status,
			v.source_filename, v.created_by_uid, v.published_by_uid,
			v.created_at, v.updated_at, v.published_at, v.superseded_at,
			(SELECT COUNT(*)::int FROM ${schema}.schedule_assignments sa WHERE sa.schedule_version_id = v.id) AS assignment_count,
			(SELECT COUNT(*)::int FROM ${schema}.schedule_draft_rows sdr WHERE sdr.schedule_version_id = v.id) AS staged_row_count
		FROM ${schema}.schedule_versions v
		WHERE v.organization_id = $1 AND v.festival_id = $2 AND v.id = $3`,
		[organizationId, festivalId, versionId],
	)) as ScheduleVersionRow[];
	return rows[0] ? mapVersionSummary(rows[0]) : null;
}

export async function insertDraftRowsTx(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
	versionId: string,
	rows: readonly ScheduleAssignmentInputRow[],
): Promise<void> {
	for (const row of rows) {
		await runner.unsafe(
			`INSERT INTO ${schema}.schedule_draft_rows (
				id, organization_id, festival_id, schedule_version_id,
				row_number, registration_id, section_start_raw, room_raw
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			ON CONFLICT (schedule_version_id, row_number) DO NOTHING`,
			[
				randomUUID(),
				organizationId,
				festivalId,
				versionId,
				row.rowNumber,
				row.registrationId,
				row.sectionStart,
				row.room,
			],
		);
	}
}

export async function insertAssignmentsTx(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
	versionId: string,
	resolved: readonly ResolvedScheduleAssignment[],
): Promise<void> {
	for (const item of resolved) {
		await runner.unsafe(
			`INSERT INTO ${schema}.schedule_assignments (
				id, organization_id, festival_id, schedule_version_id,
				class_registration_id, room_id, section_start_at, section_start_local, row_number
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
			ON CONFLICT (schedule_version_id, class_registration_id) DO NOTHING`,
			[
				randomUUID(),
				organizationId,
				festivalId,
				versionId,
				item.classRegistrationId,
				item.roomId,
				item.sectionStartAt.toISOString(),
				item.sectionStartLocal,
				item.rowNumber,
			],
		);
	}
}

export async function lockFestivalRowTx(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
): Promise<void> {
	const rows = (await runner.unsafe(
		`SELECT id FROM ${schema}.festivals WHERE organization_id = $1 AND id = $2 FOR UPDATE`,
		[organizationId, festivalId],
	)) as Array<{ id: string }>;
	if (rows.length === 0) throw new AppError("Festival not found.", 404);
}
