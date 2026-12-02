import { randomUUID } from "node:crypto";
import { AppError, type ClassRegistrationState } from "@festival/common";
import {
	type ClassRegistrationRow,
	mapClassRegistrationRow,
	REGISTRATION_SELECT_COLUMNS,
	type SqlRunner,
} from "./postgres-class-registration-read-queries.js";
import {
	assertNoBlockingCheckoutTx,
	assertParentOwnership,
	insertTransitionTx,
	isPgUniqueViolation,
	lockClassRegistrationTx,
	lockCollaborativeClassTx,
	upsertRegistrationDetailsTx,
} from "./postgres-class-registration-tx-helpers.js";
import { assertValidClassRegistrationTransition } from "./state-machine.js";
import type {
	ChangeDraftClassInput,
	ClassRegistrationMutationResult,
	CreateDraftRegistrationInput,
	DiscardDraftInput,
	SubmitDraftToWaitlistInput,
} from "./types.js";

export async function createDraftTx(
	tx: SqlRunner,
	schema: string,
	input: CreateDraftRegistrationInput,
): Promise<ClassRegistrationMutationResult> {
	assertValidClassRegistrationTransition(null, "draft");
	assertParentOwnership(input.actor, input.parentCustomerId);
	await lockCollaborativeClassTx(
		tx,
		schema,
		input.organizationId,
		input.festivalId,
		input.festivalClassId,
	);
	const registrationId = randomUUID();
	let rows: ClassRegistrationRow[];
	try {
		rows = (await tx.unsafe(
			`INSERT INTO ${schema}.class_registrations (
				id, organization_id, festival_id, festival_class_id,
				parent_customer_id, child_id, state
			) VALUES ($1, $2, $3, $4, $5, $6, 'draft')
			RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
			[
				registrationId,
				input.organizationId,
				input.festivalId,
				input.festivalClassId,
				input.parentCustomerId,
				input.childId,
			],
		)) as ClassRegistrationRow[];
	} catch (error) {
		if (isPgUniqueViolation(error, "idx_class_registrations_active_unique")) {
			throw new AppError(
				"An active registration already exists for this performer and class.",
				409,
			);
		}
		throw error;
	}
	const created = rows[0];
	if (!created) throw new Error("Unable to create draft registration.");
	if (input.details) {
		await upsertRegistrationDetailsTx(tx, schema, {
			organizationId: input.organizationId,
			festivalId: input.festivalId,
			registrationId: created.id,
			details: input.details,
		});
	}
	const transition = await insertTransitionTx(tx, schema, {
		organizationId: input.organizationId,
		registrationId: created.id,
		festivalId: input.festivalId,
		festivalClassId: input.festivalClassId,
		fromState: null,
		toState: "draft",
		actor: input.actor,
		metadata: input.metadata,
	});
	return { registration: mapClassRegistrationRow(created), transition };
}

export async function changeDraftClassTx(
	tx: SqlRunner,
	schema: string,
	input: ChangeDraftClassInput,
): Promise<ClassRegistrationMutationResult> {
	await lockClassRegistrationTx(tx, schema, input.organizationId, [
		input.registrationId,
	]);
	const existing = (await tx.unsafe(
		`SELECT festival_id, festival_class_id, parent_customer_id, state, checkout_intent_id
		 FROM ${schema}.class_registrations
		 WHERE organization_id = $1 AND id = $2
		 LIMIT 1`,
		[input.organizationId, input.registrationId],
	)) as Array<{
		festival_id: string;
		festival_class_id: string;
		parent_customer_id: string;
		state: string;
		checkout_intent_id: string | null;
	}>;
	if (!existing[0]) {
		throw new AppError("Class registration not found.", 404);
	}
	await lockCollaborativeClassTx(
		tx,
		schema,
		input.organizationId,
		existing[0].festival_id,
		input.newFestivalClassId,
	);
	const lockedRows = (await tx.unsafe(
		`SELECT ${REGISTRATION_SELECT_COLUMNS}
		 FROM ${schema}.class_registrations
		 WHERE organization_id = $1 AND id = $2
		 FOR UPDATE`,
		[input.organizationId, input.registrationId],
	)) as ClassRegistrationRow[];
	const current = lockedRows[0];
	if (!current) {
		throw new AppError("Class registration not found.", 404);
	}
	assertParentOwnership(input.actor, current.parent_customer_id);
	if (current.state !== "draft") {
		throw new AppError("Only Draft registrations can change class.", 409);
	}
	await assertNoBlockingCheckoutTx(
		tx,
		schema,
		input.organizationId,
		current.id,
		current.checkout_intent_id,
	);
	let updatedRows: ClassRegistrationRow[];
	try {
		updatedRows = (await tx.unsafe(
			`UPDATE ${schema}.class_registrations
			 SET festival_class_id = $3, updated_at = NOW()
			 WHERE organization_id = $1 AND id = $2
			 RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
			[input.organizationId, current.id, input.newFestivalClassId],
		)) as ClassRegistrationRow[];
	} catch (error) {
		if (isPgUniqueViolation(error, "idx_class_registrations_active_unique")) {
			throw new AppError(
				"An active registration already exists for this performer and target class.",
				409,
			);
		}
		throw error;
	}
	if (!updatedRows[0]) throw new Error("Unable to update draft class.");
	return {
		registration: mapClassRegistrationRow(updatedRows[0]),
		transition: null,
	};
}

export async function submitDraftToWaitlistTx(
	tx: SqlRunner,
	schema: string,
	input: SubmitDraftToWaitlistInput,
): Promise<ClassRegistrationMutationResult> {
	await lockClassRegistrationTx(tx, schema, input.organizationId, [
		input.registrationId,
	]);
	const lockedRows = (await tx.unsafe(
		`SELECT ${REGISTRATION_SELECT_COLUMNS}
		 FROM ${schema}.class_registrations
		 WHERE organization_id = $1 AND id = $2
		 FOR UPDATE`,
		[input.organizationId, input.registrationId],
	)) as ClassRegistrationRow[];
	const current = lockedRows[0];
	if (!current) throw new AppError("Class registration not found.", 404);
	assertParentOwnership(input.actor, current.parent_customer_id);
	assertValidClassRegistrationTransition(
		current.state as ClassRegistrationState,
		"waitlist",
	);
	await assertNoBlockingCheckoutTx(
		tx,
		schema,
		input.organizationId,
		current.id,
		current.checkout_intent_id,
	);
	const updatedRows = (await tx.unsafe(
		`UPDATE ${schema}.class_registrations
		 SET state = 'waitlist', queued_at = COALESCE(queued_at, NOW()), updated_at = NOW()
		 WHERE organization_id = $1 AND id = $2
		 RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
		[input.organizationId, current.id],
	)) as ClassRegistrationRow[];
	if (!updatedRows[0]) throw new Error("Unable to submit draft to waitlist.");
	if (input.details) {
		await upsertRegistrationDetailsTx(tx, schema, {
			organizationId: input.organizationId,
			festivalId: current.festival_id,
			registrationId: current.id,
			details: input.details,
		});
	}
	const transition = await insertTransitionTx(tx, schema, {
		organizationId: input.organizationId,
		registrationId: current.id,
		festivalId: current.festival_id,
		festivalClassId: current.festival_class_id,
		fromState: "draft",
		toState: "waitlist",
		actor: input.actor,
		metadata: input.metadata,
	});
	return { registration: mapClassRegistrationRow(updatedRows[0]), transition };
}

export async function discardDraftTx(
	tx: SqlRunner,
	schema: string,
	input: DiscardDraftInput,
): Promise<ClassRegistrationMutationResult> {
	const trimmedReason = input.reason?.trim() || null;
	if (input.actor.actorType === "admin" && !trimmedReason) {
		throw new AppError(
			"A reason is required for administrator draft cleanup.",
			400,
		);
	}
	await lockClassRegistrationTx(tx, schema, input.organizationId, [
		input.registrationId,
	]);
	const lockedRows = (await tx.unsafe(
		`SELECT ${REGISTRATION_SELECT_COLUMNS}
		 FROM ${schema}.class_registrations
		 WHERE organization_id = $1 AND id = $2
		 FOR UPDATE`,
		[input.organizationId, input.registrationId],
	)) as ClassRegistrationRow[];
	const current = lockedRows[0];
	if (!current) throw new AppError("Class registration not found.", 404);
	assertParentOwnership(input.actor, current.parent_customer_id);
	assertValidClassRegistrationTransition(
		current.state as ClassRegistrationState,
		"discarded",
	);
	await assertNoBlockingCheckoutTx(
		tx,
		schema,
		input.organizationId,
		current.id,
		current.checkout_intent_id,
	);
	const updatedRows = (await tx.unsafe(
		`UPDATE ${schema}.class_registrations
		 SET state = 'discarded', discarded_at = NOW(), updated_at = NOW()
		 WHERE organization_id = $1 AND id = $2
		 RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
		[input.organizationId, current.id],
	)) as ClassRegistrationRow[];
	if (!updatedRows[0]) throw new Error("Unable to discard draft registration.");
	const transition = await insertTransitionTx(tx, schema, {
		organizationId: input.organizationId,
		registrationId: current.id,
		festivalId: current.festival_id,
		festivalClassId: current.festival_class_id,
		fromState: "draft",
		toState: "discarded",
		actor: input.actor,
		reason: trimmedReason,
		metadata: input.metadata,
	});
	return { registration: mapClassRegistrationRow(updatedRows[0]), transition };
}
