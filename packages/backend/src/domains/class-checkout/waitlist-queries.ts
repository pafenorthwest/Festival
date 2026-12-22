import { randomUUID } from "node:crypto";
import {
	AppError,
	type ClassRegistrationState,
	type FestivalClassWaitlistEntry,
	type FestivalClassWaitlistEvent,
} from "@festival/common";
import {
	acquireClassCapacityLockTx,
	assertWaitlistClassActiveTx,
	lockActivePerformersTx,
} from "../class-registration/index.js";
import { ABANDONED_CART_CLEARED } from "./checkout-execution-types.js";
import type { SqlRunner } from "./registration-metadata-queries.js";
import type {
	CreateOrReactivateWaitlistEntryParams,
	CreateOrReactivateWaitlistEntryResult,
	WithdrawWaitlistEntryResult,
} from "./waitlist-repository.js";

interface WaitlistRegistrationRow {
	id: string;
	organization_id: string;
	festival_id: string;
	festival_class_id: string;
	parent_customer_id: string;
	child_id: string;
	state: string;
	checkout_intent_id: string | null;
	queued_at: string | Date | null;
	withdrawn_at: string | Date | null;
	created_at: string | Date;
	updated_at: string | Date;
}

interface WaitlistTransitionRow {
	id: string | number;
	organization_id: string;
	registration_id: string;
	festival_class_id: string;
	to_state: string;
	actor_type: string;
	actor_id: string;
	occurred_at: string | Date;
}

const WAITLIST_SELECT_COLUMNS = `id, organization_id, festival_id, festival_class_id,
	parent_customer_id, child_id, state, checkout_intent_id, queued_at,
	withdrawn_at, created_at, updated_at`;

function iso(value: string | Date): string {
	return value instanceof Date ? value.toISOString() : String(value);
}

function mapWaitlistEntryRow(
	row: WaitlistRegistrationRow,
): FestivalClassWaitlistEntry {
	const status =
		row.state === "waitlist" || row.state === "available_for_registration"
			? "active"
			: "withdrawn";
	return {
		id: String(row.id),
		organizationId: row.organization_id,
		festivalId: row.festival_id,
		festivalClassId: row.festival_class_id,
		parentCustomerId: row.parent_customer_id,
		childId: row.child_id,
		status,
		joinedAt: iso(row.queued_at ?? row.created_at),
		withdrawnAt: row.withdrawn_at ? iso(row.withdrawn_at) : null,
		createdAt: iso(row.created_at),
		updatedAt: iso(row.updated_at),
	};
}

function mapWaitlistEventRow(
	row: WaitlistTransitionRow,
): FestivalClassWaitlistEvent {
	const eventType = row.to_state === "withdrawn" ? "withdrawn" : "joined";
	return {
		id: String(row.id),
		organizationId: row.organization_id,
		festivalClassId: row.festival_class_id,
		waitlistEntryId: String(row.registration_id),
		eventType,
		actorType: row.actor_type === "admin" ? "admin" : "parent",
		actorId: row.actor_id,
		createdAt: iso(row.occurred_at),
	};
}

async function insertWaitlistTransitionTx(
	tx: SqlRunner,
	schema: string,
	entry: WaitlistRegistrationRow,
	fromState: ClassRegistrationState | null,
	toState: ClassRegistrationState,
	actorType: "parent" | "admin",
	actorId: string,
): Promise<void> {
	await tx.unsafe(
		`INSERT INTO ${schema}.class_registration_transitions (
			organization_id, registration_id, festival_id, festival_class_id,
			from_state, to_state, actor_type, actor_id, reason, metadata, occurred_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, '{}'::jsonb, clock_timestamp())`,
		[
			entry.organization_id,
			entry.id,
			entry.festival_id,
			entry.festival_class_id,
			fromState,
			toState,
			actorType,
			actorId,
		],
	);
}

async function assertNoBlockingCheckoutForWaitlistTx(
	tx: SqlRunner,
	schema: string,
	organizationId: string,
	registrationId: string,
	checkoutIntentId: string | null,
): Promise<void> {
	const rows = (await tx.unsafe(
		`SELECT ci.id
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
	)) as Array<{ id: string }>;
	if (rows[0]) {
		throw new AppError(
			"Registration cannot be withdrawn while an active checkout or unresolved payment exists.",
			409,
		);
	}
}

export async function findWaitlistEntryByIdQuery(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	waitlistEntryId: string,
): Promise<FestivalClassWaitlistEntry | null> {
	const rows = (await runner.unsafe(
		`SELECT ${WAITLIST_SELECT_COLUMNS}
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND id = $2
			AND state IN ('waitlist', 'available_for_registration', 'withdrawn')
		LIMIT 1`,
		[organizationId, waitlistEntryId],
	)) as WaitlistRegistrationRow[];
	return rows[0] ? mapWaitlistEntryRow(rows[0]) : null;
}

export async function findActiveWaitlistEntryQuery(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	classId: string,
	childId: string,
): Promise<FestivalClassWaitlistEntry | null> {
	const rows = (await runner.unsafe(
		`SELECT ${WAITLIST_SELECT_COLUMNS}
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_class_id = $2
			AND child_id = $3
			AND state IN ('waitlist', 'available_for_registration')
		LIMIT 1`,
		[organizationId, classId, childId],
	)) as WaitlistRegistrationRow[];
	return rows[0] ? mapWaitlistEntryRow(rows[0]) : null;
}

async function insertNewWaitlistEntryTx(
	tx: SqlRunner,
	schema: string,
	params: CreateOrReactivateWaitlistEntryParams,
): Promise<CreateOrReactivateWaitlistEntryResult> {
	let inserted: WaitlistRegistrationRow[];
	try {
		inserted = (await tx.unsafe(
			`INSERT INTO ${schema}.class_registrations (
				id, organization_id, festival_id, festival_class_id,
				parent_customer_id, child_id, state, queued_at, created_at, updated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, 'waitlist',
				clock_timestamp(), clock_timestamp(), clock_timestamp()
			)
			RETURNING ${WAITLIST_SELECT_COLUMNS}`,
			[
				randomUUID(),
				params.organizationId,
				params.festivalId,
				params.festivalClassId,
				params.parentCustomerId,
				params.childId,
			],
		)) as WaitlistRegistrationRow[];
	} catch (error) {
		const candidate = error as { code?: unknown; constraint?: unknown };
		if (
			candidate?.code === "23505" &&
			candidate?.constraint === "idx_class_registrations_active_unique"
		) {
			throw new AppError(
				"An active registration already exists for this performer and class.",
				409,
			);
		}
		throw error;
	}
	await insertWaitlistTransitionTx(
		tx,
		schema,
		inserted[0],
		null,
		"waitlist",
		"parent",
		params.parentCustomerId,
	);
	return {
		entry: mapWaitlistEntryRow(inserted[0]),
		alreadyJoined: false,
		action: "joined",
	};
}

async function assertChildNotEnrolledTx(
	tx: SqlRunner,
	schema: string,
	params: CreateOrReactivateWaitlistEntryParams,
): Promise<void> {
	const enrolled = (await tx.unsafe(
		`SELECT 1 FROM ${schema}.class_entitlements
		WHERE organization_id = $1
			AND festival_class_id = $2
			AND child_id = $3
			AND status IN ('confirmed', 'waitlisted')
		LIMIT 1`,
		[params.organizationId, params.festivalClassId, params.childId],
	)) as Array<Record<string, unknown>>;
	if (enrolled[0]) {
		throw new AppError(
			"Child is already enrolled in this class.",
			409,
			"already_enrolled",
		);
	}
}

async function assertClassWaitlistOpenTx(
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
		`SELECT COUNT(*)::int AS count FROM ${schema}.class_entitlements
		WHERE organization_id = $1 AND festival_class_id = $2 AND status = 'confirmed'`,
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

export async function createOrReactivateWaitlistEntryTx(
	tx: SqlRunner,
	schema: string,
	params: CreateOrReactivateWaitlistEntryParams,
): Promise<CreateOrReactivateWaitlistEntryResult> {
	await acquireClassCapacityLockTx(tx, schema);
	await assertWaitlistClassActiveTx(
		tx,
		schema,
		params.organizationId,
		params.festivalId,
		params.festivalClassId,
	);
	await tx.unsafe(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [
		params.organizationId,
		`${params.festivalClassId}:${params.childId}`,
	]);
	await assertChildNotEnrolledTx(tx, schema, params);
	const activeRows = (await tx.unsafe(
		`SELECT ${WAITLIST_SELECT_COLUMNS}
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_id = $2
			AND festival_class_id = $3
			AND child_id = $4
			AND state IN ('waitlist', 'available_for_registration')
		LIMIT 1 FOR UPDATE`,
		[
			params.organizationId,
			params.festivalId,
			params.festivalClassId,
			params.childId,
		],
	)) as WaitlistRegistrationRow[];
	if (activeRows[0]) {
		return {
			entry: mapWaitlistEntryRow(activeRows[0]),
			alreadyJoined: true,
			action: "none",
		};
	}
	await lockActivePerformersTx(
		tx,
		schema,
		{
			organizationId: params.organizationId,
			parentCustomerId: params.parentCustomerId,
			childIds: [params.childId],
		},
		"waitlist",
	);
	await assertClassWaitlistOpenTx(tx, schema, params);
	return insertNewWaitlistEntryTx(tx, schema, params);
}

export async function withdrawWaitlistEntryTx(
	tx: SqlRunner,
	schema: string,
	organizationId: string,
	classId: string,
	childId: string,
	actorType: "parent" | "admin",
	actorId: string,
): Promise<WithdrawWaitlistEntryResult> {
	const activeRows = (await tx.unsafe(
		`SELECT ${WAITLIST_SELECT_COLUMNS}
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_class_id = $2
			AND child_id = $3
			AND state IN ('waitlist', 'available_for_registration')
		LIMIT 1 FOR UPDATE`,
		[organizationId, classId, childId],
	)) as WaitlistRegistrationRow[];
	if (activeRows[0]) {
		const active = activeRows[0];
		await assertNoBlockingCheckoutForWaitlistTx(
			tx,
			schema,
			organizationId,
			active.id,
			active.checkout_intent_id,
		);
		const updated = (await tx.unsafe(
			`UPDATE ${schema}.class_registrations
			SET state = 'withdrawn',
				withdrawn_at = clock_timestamp(),
				updated_at = clock_timestamp()
			WHERE organization_id = $1 AND id = $2
			RETURNING ${WAITLIST_SELECT_COLUMNS}`,
			[organizationId, active.id],
		)) as WaitlistRegistrationRow[];
		await insertWaitlistTransitionTx(
			tx,
			schema,
			updated[0],
			active.state as ClassRegistrationState,
			"withdrawn",
			actorType,
			actorId,
		);
		return { entry: mapWaitlistEntryRow(updated[0]), alreadyWithdrawn: false };
	}
	const withdrawnRows = (await tx.unsafe(
		`SELECT ${WAITLIST_SELECT_COLUMNS}
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_class_id = $2
			AND child_id = $3
			AND state = 'withdrawn'
		ORDER BY updated_at DESC, id DESC
		LIMIT 1`,
		[organizationId, classId, childId],
	)) as WaitlistRegistrationRow[];
	if (withdrawnRows[0]) {
		return {
			entry: mapWaitlistEntryRow(withdrawnRows[0]),
			alreadyWithdrawn: true,
		};
	}
	return { entry: null, alreadyWithdrawn: false };
}

export async function listWaitlistEntriesForParentQuery(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	parentCustomerId: string,
	festivalId?: string,
	classId?: string,
): Promise<FestivalClassWaitlistEntry[]> {
	const rows = (await runner.unsafe(
		`SELECT ${WAITLIST_SELECT_COLUMNS}
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND parent_customer_id = $2
			AND ($3::text IS NULL OR festival_id = $3)
			AND ($4::text IS NULL OR festival_class_id = $4)
			AND state IN ('waitlist', 'available_for_registration', 'withdrawn')
		ORDER BY CASE WHEN state IN ('waitlist', 'available_for_registration') THEN 0 ELSE 1 END,
			COALESCE(queued_at, created_at) ASC, id ASC`,
		[organizationId, parentCustomerId, festivalId ?? null, classId ?? null],
	)) as WaitlistRegistrationRow[];
	return rows.map(mapWaitlistEntryRow);
}

export async function listWaitlistEntriesForRosterQuery(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	classId: string,
): Promise<FestivalClassWaitlistEntry[]> {
	const rows = (await runner.unsafe(
		`SELECT ${WAITLIST_SELECT_COLUMNS}
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_class_id = $2
			AND state IN ('waitlist', 'available_for_registration', 'withdrawn')
		ORDER BY CASE WHEN state IN ('waitlist', 'available_for_registration') THEN 0 ELSE 1 END,
			COALESCE(queued_at, created_at) ASC, id ASC`,
		[organizationId, classId],
	)) as WaitlistRegistrationRow[];
	return rows.map(mapWaitlistEntryRow);
}

export async function listWaitlistEventsForEntryQuery(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	waitlistEntryId: string,
): Promise<FestivalClassWaitlistEvent[]> {
	const rows = (await runner.unsafe(
		`SELECT id, organization_id, registration_id, festival_class_id,
			to_state, actor_type, actor_id, occurred_at
		FROM ${schema}.class_registration_transitions
		WHERE organization_id = $1 AND registration_id = $2
		ORDER BY occurred_at ASC, id ASC`,
		[organizationId, waitlistEntryId],
	)) as WaitlistTransitionRow[];
	return rows.map(mapWaitlistEventRow);
}
