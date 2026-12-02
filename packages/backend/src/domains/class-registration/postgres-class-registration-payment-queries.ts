import { randomUUID } from "node:crypto";
import { AppError, type ClassRegistrationState } from "@festival/common";
import {
	type ClassRegistrationRow,
	mapClassRegistrationRow,
	REGISTRATION_SELECT_COLUMNS,
	type SqlRunner,
} from "./postgres-class-registration-read-queries.js";
import {
	acquireClassCapacityLockTx,
	insertTransitionTx,
	isPgUniqueViolation,
	lockClassRegistrationTx,
	upsertRegistrationDetailsTx,
} from "./postgres-class-registration-tx-helpers.js";
import {
	assertValidClassRegistrationTransition,
	isTerminalClassRegistrationState,
} from "./state-machine.js";
import type {
	ClassRegistrationMutationResult,
	ConfirmVerifiedPaymentInput,
} from "./types.js";

export async function confirmVerifiedPaymentTx(
	tx: SqlRunner,
	schema: string,
	input: ConfirmVerifiedPaymentInput,
): Promise<ClassRegistrationMutationResult> {
	if (input.registrationId) {
		await lockClassRegistrationTx(tx, schema, input.organizationId, [
			input.registrationId,
		]);
	} else {
		await acquireClassCapacityLockTx(tx, schema);
	}
	const existingOrderRows = (await tx.unsafe(
		`SELECT ${REGISTRATION_SELECT_COLUMNS}
		 FROM ${schema}.class_registrations
		 WHERE organization_id = $1 AND shopify_order_line_gid = $2
		 FOR UPDATE`,
		[input.organizationId, input.shopifyOrderLineGid],
	)) as ClassRegistrationRow[];
	if (existingOrderRows[0]) {
		return {
			registration: mapClassRegistrationRow(existingOrderRows[0]),
			transition: null,
			idempotent: true,
		};
	}

	const classRows = (await tx.unsafe(
		`SELECT capacity
		 FROM ${schema}.festival_class_configurations
		 WHERE organization_id = $1 AND festival_id = $2 AND id = $3
		 FOR UPDATE`,
		[input.organizationId, input.festivalId, input.festivalClassId],
	)) as Array<{ capacity: number | string }>;
	if (!classRows[0]) throw new AppError("Festival class not found.", 404);
	const capacityAtAllocation = Number(classRows[0].capacity);
	const placedRows = (await tx.unsafe(
		`SELECT COUNT(*)::integer AS placed_count
		 FROM ${schema}.class_registrations
		 WHERE organization_id = $1 AND festival_class_id = $2 AND state = 'registered'`,
		[input.organizationId, input.festivalClassId],
	)) as Array<{ placed_count: number | string }>;
	const placedBefore = Number(placedRows[0]?.placed_count ?? 0);

	if (input.registrationId) {
		const targetRows = (await tx.unsafe(
			`SELECT ${REGISTRATION_SELECT_COLUMNS}
			 FROM ${schema}.class_registrations
			 WHERE organization_id = $1 AND id = $2
			 FOR UPDATE`,
			[input.organizationId, input.registrationId],
		)) as ClassRegistrationRow[];
		const target = targetRows[0];
		if (!target) throw new AppError("Class registration not found.", 404);
		const priorState = target.state as ClassRegistrationState;
		if (isTerminalClassRegistrationState(priorState)) {
			throw new AppError(
				`Cannot confirm verified payment for terminal registration state '${priorState}': manual payment review required.`,
				409,
			);
		}
		assertValidClassRegistrationTransition(priorState, "registered");
		const updatedRows = (await tx.unsafe(
			`UPDATE ${schema}.class_registrations
			 SET state = 'registered',
			     registered_at = NOW(),
			     checkout_intent_id = COALESCE($3, checkout_intent_id),
			     checkout_intent_line_id = COALESCE($4, checkout_intent_line_id),
			     shopify_order_gid = $5,
			     shopify_order_line_gid = $6,
			     paid_amount_cents = $7,
			     paid_currency_code = $8,
			     admitted_cart_reference = COALESCE($9, admitted_cart_reference),
			     capacity_at_allocation = $10,
			     placed_count_before_allocation = $11,
			     updated_at = NOW()
			 WHERE organization_id = $1 AND id = $2
			 RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
			[
				input.organizationId,
				target.id,
				input.checkoutIntentId ?? null,
				input.checkoutIntentLineId ?? null,
				input.shopifyOrderGid,
				input.shopifyOrderLineGid,
				input.paidAmountCents,
				input.paidCurrencyCode,
				input.admittedCartReference ?? null,
				capacityAtAllocation,
				placedBefore,
			],
		)) as ClassRegistrationRow[];
		if (!updatedRows[0]) {
			throw new Error("Unable to confirm registration payment.");
		}
		if (input.details) {
			await upsertRegistrationDetailsTx(tx, schema, {
				organizationId: input.organizationId,
				festivalId: target.festival_id,
				registrationId: target.id,
				details: input.details,
			});
		}
		const transition = await insertTransitionTx(tx, schema, {
			organizationId: input.organizationId,
			registrationId: target.id,
			festivalId: target.festival_id,
			festivalClassId: target.festival_class_id,
			fromState: priorState,
			toState: "registered",
			actor: input.actor,
			metadata: input.metadata,
		});
		return {
			registration: mapClassRegistrationRow(updatedRows[0]),
			transition,
		};
	}

	assertValidClassRegistrationTransition(null, "registered");
	const registrationId = randomUUID();
	let insertedRows: ClassRegistrationRow[];
	try {
		insertedRows = (await tx.unsafe(
			`INSERT INTO ${schema}.class_registrations (
				id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id,
				state, registered_at, checkout_intent_id, checkout_intent_line_id,
				shopify_order_gid, shopify_order_line_gid, paid_amount_cents, paid_currency_code,
				admitted_cart_reference, capacity_at_allocation, placed_count_before_allocation
			) VALUES (
				$1, $2, $3, $4, $5, $6,
				'registered', NOW(), $7, $8,
				$9, $10, $11, $12,
				$13, $14, $15
			)
			RETURNING ${REGISTRATION_SELECT_COLUMNS}`,
			[
				registrationId,
				input.organizationId,
				input.festivalId,
				input.festivalClassId,
				input.parentCustomerId,
				input.childId,
				input.checkoutIntentId ?? null,
				input.checkoutIntentLineId ?? null,
				input.shopifyOrderGid,
				input.shopifyOrderLineGid,
				input.paidAmountCents,
				input.paidCurrencyCode,
				input.admittedCartReference ?? null,
				capacityAtAllocation,
				placedBefore,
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
	const created = insertedRows[0];
	if (!created) {
		throw new Error("Unable to create registered class registration.");
	}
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
		toState: "registered",
		actor: input.actor,
		metadata: input.metadata,
	});
	return { registration: mapClassRegistrationRow(created), transition };
}
