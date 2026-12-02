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
	upsertRegistrationDetailsTx,
} from "./postgres-class-registration-tx-helpers.js";
import { assertValidClassRegistrationTransition } from "./state-machine.js";
import type {
	ClassRegistrationMutationResult,
	CreateWaitlistRegistrationInput,
	LinkCheckoutIntentInput,
	OfferWaitlistRegistrationInput,
	ReverseOfferInput,
	WithdrawRegistrationInput,
} from "./types.js";

export async function createWaitlistRegistrationTx(
	tx: SqlRunner,
	schema: string,
	input: CreateWaitlistRegistrationInput,
): Promise<ClassRegistrationMutationResult> {
	assertValidClassRegistrationTransition(null, "waitlist");
	assertParentOwnership(input.actor, input.parentCustomerId);
	const registrationId = randomUUID();
	let rows: ClassRegistrationRow[];
	try {
		rows = (await tx.unsafe(
			`INSERT INTO ${schema}.class_registrations (
				id, organization_id, festival_id, festival_class_id,
				parent_customer_id, child_id, state, queued_at
			) VALUES ($1, $2, $3, $4, $5, $6, 'waitlist', NOW())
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
	if (!created) throw new Error("Unable to create waitlist registration.");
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
		toState: "waitlist",
		actor: input.actor,
		metadata: input.metadata,
	});
	return { registration: mapClassRegistrationRow(created), transition };
}

export async function offerWaitlistRegistrationTx(
	tx: SqlRunner,
	schema: string,
	input: OfferWaitlistRegistrationInput,
): Promise<ClassRegistrationMutationResult> {
	if (input.actor.actorType === "parent") {
		throw new AppError(
			"Only festival administrators can offer waitlist registrations.",
			403,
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
	assertValidClassRegistrationTransition(
		current.state as ClassRegistrationState,
		"available_for_registration",
	);
	const updatedRows = (await tx.unsafe(
		`UPDATE ${schema}.class_registrations
		 SET state = 'available_for_registration',
		     offered_at = NOW(),
		     updated_at = NOW()
		 WHERE organization_id = $1 AND id = $2
		 RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
		[input.organizationId, current.id],
	)) as ClassRegistrationRow[];
	if (!updatedRows[0])
		throw new Error("Unable to offer waitlist registration.");
	const transition = await insertTransitionTx(tx, schema, {
		organizationId: input.organizationId,
		registrationId: current.id,
		festivalId: current.festival_id,
		festivalClassId: current.festival_class_id,
		fromState: "waitlist",
		toState: "available_for_registration",
		actor: input.actor,
		reason: input.reason?.trim() || null,
		metadata: input.metadata,
	});
	return { registration: mapClassRegistrationRow(updatedRows[0]), transition };
}

export async function reverseOfferTx(
	tx: SqlRunner,
	schema: string,
	input: ReverseOfferInput,
): Promise<ClassRegistrationMutationResult> {
	if (input.actor.actorType === "parent") {
		throw new AppError(
			"Only festival administrators can reverse registration offers.",
			403,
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
		 SET state = 'waitlist', updated_at = NOW()
		 WHERE organization_id = $1 AND id = $2
		 RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
		[input.organizationId, current.id],
	)) as ClassRegistrationRow[];
	if (!updatedRows[0]) throw new Error("Unable to reverse registration offer.");
	const transition = await insertTransitionTx(tx, schema, {
		organizationId: input.organizationId,
		registrationId: current.id,
		festivalId: current.festival_id,
		festivalClassId: current.festival_class_id,
		fromState: "available_for_registration",
		toState: "waitlist",
		actor: input.actor,
		reason: input.reason?.trim() || null,
		metadata: input.metadata,
	});
	return { registration: mapClassRegistrationRow(updatedRows[0]), transition };
}

export async function withdrawRegistrationTx(
	tx: SqlRunner,
	schema: string,
	input: WithdrawRegistrationInput,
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
	if (current.state === "withdrawn") {
		return {
			registration: mapClassRegistrationRow(current),
			transition: null,
			idempotent: true,
		};
	}
	const priorState = current.state as ClassRegistrationState;
	assertValidClassRegistrationTransition(priorState, "withdrawn");
	if (priorState !== "registered") {
		await assertNoBlockingCheckoutTx(
			tx,
			schema,
			input.organizationId,
			current.id,
			current.checkout_intent_id,
		);
	}
	const updatedRows = (await tx.unsafe(
		`UPDATE ${schema}.class_registrations
		 SET state = 'withdrawn', withdrawn_at = NOW(), updated_at = NOW()
		 WHERE organization_id = $1 AND id = $2
		 RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
		[input.organizationId, current.id],
	)) as ClassRegistrationRow[];
	if (!updatedRows[0]) throw new Error("Unable to withdraw registration.");
	const transition = await insertTransitionTx(tx, schema, {
		organizationId: input.organizationId,
		registrationId: current.id,
		festivalId: current.festival_id,
		festivalClassId: current.festival_class_id,
		fromState: priorState,
		toState: "withdrawn",
		actor: input.actor,
		reason: input.reason?.trim() || null,
		metadata: input.metadata,
	});
	return { registration: mapClassRegistrationRow(updatedRows[0]), transition };
}

export async function linkCheckoutIntentTx(
	tx: SqlRunner,
	schema: string,
	input: LinkCheckoutIntentInput,
) {
	await lockClassRegistrationTx(tx, schema, input.organizationId, [
		input.registrationId,
	]);
	const rows = (await tx.unsafe(
		`UPDATE ${schema}.class_registrations
		 SET checkout_intent_id = $3,
		     checkout_intent_line_id = COALESCE($4, checkout_intent_line_id),
		     updated_at = NOW()
		 WHERE organization_id = $1 AND id = $2
		 RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
		[
			input.organizationId,
			input.registrationId,
			input.checkoutIntentId,
			input.checkoutIntentLineId ?? null,
		],
	)) as ClassRegistrationRow[];
	if (!rows[0]) throw new AppError("Class registration not found.", 404);
	return mapClassRegistrationRow(rows[0]);
}
