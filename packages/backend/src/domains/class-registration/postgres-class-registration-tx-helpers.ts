import { randomUUID } from "node:crypto";
import {
	AppError,
	type ClassRegistrationState,
	type ClassRegistrationTransitionRecord,
} from "@festival/common";
import { sql } from "bun";
import {
	type ClassRegistrationTransitionRow,
	mapTransitionRow,
	type SqlRunner,
} from "./postgres-class-registration-read-queries.js";
import type {
	ClassRegistrationActor,
	ClassRegistrationDetailsInput,
} from "./types.js";

const ABANDONED_CART_CLEARED = "abandoned_cart_cleared";

export function isPgUniqueViolation(
	error: unknown,
	constraintName?: string,
): boolean {
	if (!error || typeof error !== "object") return false;
	const candidate = error as {
		code?: unknown;
		errno?: unknown;
		constraint?: unknown;
		message?: unknown;
	};
	if (candidate.code !== "23505" && candidate.errno !== "23505") return false;
	if (!constraintName) return true;
	return (
		candidate.constraint === constraintName ||
		String(candidate.message ?? "").includes(constraintName)
	);
}

export function assertParentOwnership(
	actor: ClassRegistrationActor,
	parentCustomerId: string,
): void {
	if (actor.actorType === "parent" && actor.actorId !== parentCustomerId) {
		throw new AppError(
			"You are not authorized to modify this class registration.",
			403,
		);
	}
}

export async function lockActivePerformersTx(
	tx: SqlRunner,
	schema: string,
	input: {
		organizationId: string;
		parentCustomerId: string;
		childIds: readonly string[];
	},
	action: "register" | "waitlist",
): Promise<void> {
	if (input.childIds.length === 0) return;
	// A concurrent archive updates this row. Read the archive state after taking the lock.
	const performers = (await tx.unsafe(
		`SELECT archived_at IS NOT NULL AS archived
		 FROM ${schema}.festival_children
		 WHERE organization_id = $1 AND parent_customer_id = $2 AND id = ANY($3::text[])
		 ORDER BY id
		 FOR SHARE`,
		[
			input.organizationId,
			input.parentCustomerId,
			sql.array([...input.childIds], "text"),
		],
	)) as Array<{ archived: boolean }>;
	if (performers.some((performer) => performer.archived)) {
		throw action === "waitlist"
			? new AppError(
					"Archived performer profiles cannot join a waitlist.",
					409,
					"child_archived",
				)
			: new AppError(
					"Archived performer profiles cannot be registered for classes.",
					409,
				);
	}
}

export async function acquireClassCapacityLockTx(
	tx: SqlRunner,
	schema: string,
): Promise<void> {
	await tx.unsafe("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
		`${schema}:class-capacity-cutoff`,
	]);
}

export async function assertWaitlistClassActiveTx(
	tx: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
	festivalClassId: string,
): Promise<void> {
	const [record] = (await tx.unsafe(
		`SELECT is_active FROM ${schema}.festival_class_configurations
		 WHERE organization_id = $1 AND festival_id = $2 AND id = $3
		 FOR SHARE`,
		[organizationId, festivalId, festivalClassId],
	)) as Array<{ is_active: boolean }>;
	if (record?.is_active === false) {
		throw new AppError("This class is inactive.", 409, "class_inactive");
	}
}

export async function acquireClassRegistrationAdvisoryLocksTx(
	tx: SqlRunner,
	organizationId: string,
	registrationIds: readonly (string | null | undefined)[],
): Promise<void> {
	const uniqueSortedIds = [
		...new Set(
			registrationIds
				.map((id) => (typeof id === "string" ? id.trim() : ""))
				.filter((id) => id.length > 0),
		),
	].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	for (const id of uniqueSortedIds) {
		await tx.unsafe("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
			`${organizationId}:class-registration:${id}`,
		]);
	}
}

export async function lockClassRegistrationTx(
	tx: SqlRunner,
	schema: string,
	organizationId: string,
	registrationIds: readonly (string | null | undefined)[],
): Promise<void> {
	await acquireClassCapacityLockTx(tx, schema);
	await acquireClassRegistrationAdvisoryLocksTx(
		tx,
		organizationId,
		registrationIds,
	);
}

export async function assertNoBlockingCheckoutTx(
	tx: SqlRunner,
	schema: string,
	organizationId: string,
	registrationId: string,
	checkoutIntentId: string | null,
): Promise<void> {
	const rows = (await tx.unsafe(
		`SELECT ci.id, ci.status
		 FROM ${schema}.checkout_intents ci
		 LEFT JOIN ${schema}.class_checkout_executions e
		   ON e.organization_id = ci.organization_id AND e.intent_id = ci.id
		 WHERE ci.organization_id = $1
		   AND (
		     ($2::text IS NOT NULL AND ci.id = $2)
		     OR EXISTS (
		       SELECT 1
		       FROM ${schema}.checkout_intent_lines cil
		       WHERE cil.checkout_intent_id = ci.id
		         AND cil.class_registration_id = $3
		     )
		   )
		   AND ci.status <> 'approved'
		   AND NOT (
		     ci.status = 'superseded'
		     AND e.state IS NOT DISTINCT FROM 'rejected'
		     AND e.result_code IS NOT DISTINCT FROM $4
		   )
		   AND NOT (
		     ci.status = 'superseded'
		     AND ci.cart_reference IS NULL
		     AND e.checkpoint IS NOT NULL
		     AND e.checkpoint <> 'attached'
		     AND e.result_code IS NOT NULL
		     AND e.result_code IN ('checkout_restarted_unissued', 'abandoned_unknown', 'checkout_abandoned')
		   )
		   AND (
		     ci.status = 'needs_review'
		     OR ci.cart_reference IS NOT NULL
		     OR e.checkpoint IN ('create_dispatched', 'remote_cart_known', 'attached')
		     OR (
		       ci.status IN ('creating', 'ready', 'checkout_started')
		       AND ci.expires_at > clock_timestamp()
		       AND (e.state IS NULL OR e.state <> 'rejected')
		     )
		   )
		 LIMIT 1`,
		[organizationId, checkoutIntentId, registrationId, ABANDONED_CART_CLEARED],
	)) as Array<{ id: string; status: string }>;
	if (rows[0]) {
		throw new AppError(
			"Registration cannot be modified while an active checkout or unresolved payment exists.",
			409,
		);
	}
}

export async function insertTransitionTx(
	tx: SqlRunner,
	schema: string,
	input: {
		organizationId: string;
		registrationId: string;
		festivalId: string;
		festivalClassId: string;
		fromState: ClassRegistrationState | null;
		toState: ClassRegistrationState;
		actor: ClassRegistrationActor;
		reason?: string | null;
		metadata?: Record<string, unknown>;
	},
): Promise<ClassRegistrationTransitionRecord> {
	const rows = (await tx.unsafe(
		`INSERT INTO ${schema}.class_registration_transitions (
			organization_id, registration_id, festival_id, festival_class_id,
			from_state, to_state, actor_type, actor_id, reason, metadata, occurred_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, clock_timestamp())
		RETURNING id, organization_id, registration_id, festival_id, festival_class_id,
		          from_state, to_state, actor_type, actor_id, reason, metadata, occurred_at`,
		[
			input.organizationId,
			input.registrationId,
			input.festivalId,
			input.festivalClassId,
			input.fromState,
			input.toState,
			input.actor.actorType,
			input.actor.actorId,
			input.reason ?? null,
			JSON.stringify(input.metadata ?? {}),
		],
	)) as ClassRegistrationTransitionRow[];
	if (!rows[0]) throw new Error("Unable to record registration transition.");
	return mapTransitionRow(rows[0]);
}

export async function upsertRegistrationDetailsTx(
	tx: SqlRunner,
	schema: string,
	input: {
		organizationId: string;
		festivalId: string;
		registrationId: string;
		details: ClassRegistrationDetailsInput;
	},
): Promise<void> {
	const existing = (await tx.unsafe(
		`SELECT id
		 FROM ${schema}.registration_metadata
		 WHERE organization_id = $1 AND class_registration_id = $2
		 LIMIT 1`,
		[input.organizationId, input.registrationId],
	)) as Array<{ id: string }>;
	if (existing[0]) {
		await tx.unsafe(
			`UPDATE ${schema}.registration_metadata
			 SET teacher_membership_id = $3,
			     accompanist_membership_id = $4,
			     repertoire_json = $5::jsonb,
			     registration_snapshot = $6::jsonb
			 WHERE organization_id = $1 AND id = $2`,
			[
				input.organizationId,
				existing[0].id,
				input.details.teacherMembershipId,
				input.details.accompanistMembershipId ?? null,
				JSON.stringify(input.details.repertoireJson),
				input.details.registrationSnapshot
					? JSON.stringify(input.details.registrationSnapshot)
					: null,
			],
		);
		return;
	}
	await tx.unsafe(
		`INSERT INTO ${schema}.registration_metadata (
			id, organization_id, festival_id, checkout_intent_id, checkout_intent_line_id,
			class_registration_id, teacher_membership_id, accompanist_membership_id,
			repertoire_json, registration_snapshot
		) VALUES ($1, $2, $3, NULL, NULL, $4, $5, $6, $7::jsonb, $8::jsonb)`,
		[
			randomUUID(),
			input.organizationId,
			input.festivalId,
			input.registrationId,
			input.details.teacherMembershipId,
			input.details.accompanistMembershipId ?? null,
			JSON.stringify(input.details.repertoireJson),
			input.details.registrationSnapshot
				? JSON.stringify(input.details.registrationSnapshot)
				: null,
		],
	);
}

export async function lockCollaborativeClassTx(
	tx: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
	festivalClassId: string,
): Promise<void> {
	const rows = (await tx.unsafe(
		`SELECT c.id, v.collaborative
		 FROM ${schema}.festival_class_configurations c
		 INNER JOIN ${schema}.registration_catalog_values v
		   ON v.id = c.class_subtype_id
		  AND v.organization_id = c.organization_id
		 WHERE c.organization_id = $1
		   AND c.festival_id = $2
		   AND c.id = $3
		 FOR SHARE OF v, c`,
		[organizationId, festivalId, festivalClassId],
	)) as Array<{ id: string; collaborative: boolean }>;
	const target = rows[0];
	if (!target) {
		throw new AppError("Festival class not found.", 404);
	}
	if (!target.collaborative) {
		throw new AppError(
			"Draft registrations are only allowed for classes whose subtype has Collaborative enabled.",
			409,
		);
	}
}
