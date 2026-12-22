import { AppError } from "@festival/common";
import type { SqlRunner } from "./registration-metadata-queries.js";
import type { CreateOrReactivateWaitlistEntryParams } from "./waitlist-repository.js";

export async function assertChildNotEnrolledTx(
	tx: SqlRunner,
	schema: string,
	params: CreateOrReactivateWaitlistEntryParams,
): Promise<void> {
	const enrolled = (await tx.unsafe(
		`SELECT 1 FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_id = $2
			AND festival_class_id = $3
			AND child_id = $4
			AND state = 'registered'
		LIMIT 1`,
		[
			params.organizationId,
			params.festivalId,
			params.festivalClassId,
			params.childId,
		],
	)) as Array<Record<string, unknown>>;
	if (enrolled[0]) {
		throw new AppError(
			"Child is already enrolled in this class.",
			409,
			"already_enrolled",
		);
	}
}

export async function assertClassWaitlistOpenTx(
	tx: SqlRunner,
	schema: string,
	params: CreateOrReactivateWaitlistEntryParams,
): Promise<void> {
	const classRows = (await tx.unsafe(
		`SELECT capacity FROM ${schema}.festival_class_configurations
		WHERE organization_id = $1 AND id = $2
		LIMIT 1`,
		[params.organizationId, params.festivalClassId],
	)) as Array<{ capacity: number }>;
	if (!classRows[0]) {
		throw new AppError(
			"Class configuration not found.",
			404,
			"class_not_found",
		);
	}
	const countRows = (await tx.unsafe(
		`SELECT COUNT(*)::int AS count FROM ${schema}.class_registrations
		WHERE organization_id = $1 AND festival_class_id = $2 AND state = 'registered'`,
		[params.organizationId, params.festivalClassId],
	)) as Array<{ count: number }>;
	const confirmedCount = Number(countRows[0]?.count ?? 0);
	if (confirmedCount < classRows[0].capacity) {
		throw new AppError(
			"Class has open capacity and does not require waitlist.",
			400,
			"waitlist_not_open",
		);
	}
}
