import { randomUUID } from "node:crypto";
import {
	AppError,
	type ClassEntitlement,
	type ClassRegistrationState,
	type CreateClassEntitlementInput,
} from "@festival/common";
import {
	CLASS_ENTITLEMENT_COLUMNS,
	classEntitlementFromRow,
	mapEntitlementStatusToRegistrationState,
} from "./class-entitlement-repository.js";
import type { SqlRunner } from "./order-projection-membership-tx.js";
import {
	assertMatchingClassEntitlementReplay,
	PaidLineConflictError,
} from "./order-projection-types.js";

async function recordRegistrationTransitionTx(
	tx: SqlRunner,
	schema: string,
	input: {
		organizationId: string;
		registrationId: string;
		festivalId: string;
		festivalClassId: string;
		fromState: ClassRegistrationState | null;
		toState: ClassRegistrationState;
		item: CreateClassEntitlementInput;
	},
): Promise<void> {
	await tx.unsafe(
		`INSERT INTO ${schema}.class_registration_transitions (
			organization_id, registration_id, festival_id, festival_class_id,
			from_state, to_state, actor_type, actor_id, reason, metadata, occurred_at
		) VALUES ($1,$2,$3,$4,$5,$6,'system','shopify_order_projection',NULL,$7::jsonb,clock_timestamp())`,
		[
			input.organizationId,
			input.registrationId,
			input.festivalId,
			input.festivalClassId,
			input.fromState,
			input.toState,
			JSON.stringify({
				shopifyOrderGid: input.item.shopifyOrderGid,
				shopifyOrderLineGid: input.item.shopifyOrderLineGid,
				checkoutIntentId: input.item.checkoutIntentId,
				checkoutIntentLineId: input.item.checkoutIntentLineId ?? null,
			}),
		],
	);
}

async function findLinkedOrEligibleRegistrationTx(
	tx: SqlRunner,
	schema: string,
	item: CreateClassEntitlementInput,
): Promise<Record<string, unknown> | null> {
	let linkedId = item.classRegistrationId?.trim() || null;
	if (!linkedId && item.checkoutIntentLineId) {
		const lineRows = (await tx.unsafe(
			`SELECT class_registration_id FROM ${schema}.checkout_intent_lines WHERE id = $1`,
			[item.checkoutIntentLineId],
		)) as Array<{ class_registration_id: string | null }>;
		linkedId = lineRows[0]?.class_registration_id ?? null;
	}
	if (linkedId) {
		const linkedRows = (await tx.unsafe(
			`SELECT ${CLASS_ENTITLEMENT_COLUMNS} FROM ${schema}.class_registrations WHERE organization_id = $1 AND id = $2 FOR UPDATE`,
			[item.organizationId, linkedId],
		)) as Array<Record<string, unknown>>;
		if (linkedRows[0]) return linkedRows[0];
	}
	const eligibleRows = (await tx.unsafe(
		`SELECT ${CLASS_ENTITLEMENT_COLUMNS}
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_id = $2
			AND festival_class_id = $3
			AND child_id = $4
			AND state IN ('draft', 'available_for_registration')
		LIMIT 1 FOR UPDATE`,
		[item.organizationId, item.festivalId, item.festivalClassId, item.childId],
	)) as Array<Record<string, unknown>>;
	return eligibleRows[0] ?? null;
}

async function promoteExistingRegistrationTx(
	tx: SqlRunner,
	schema: string,
	target: Record<string, unknown>,
	item: CreateClassEntitlementInput,
	nextState: ClassRegistrationState,
): Promise<ClassEntitlement> {
	const priorState = String(target.state) as ClassRegistrationState;
	if (priorState === "withdrawn" || priorState === "discarded") {
		throw new AppError(
			`Cannot confirm paid class registration for terminal state '${priorState}': manual payment review required.`,
			409,
		);
	}
	if (priorState !== "draft" && priorState !== "available_for_registration") {
		throw new PaidLineConflictError();
	}
	const updatedRows = (await tx.unsafe(
		`UPDATE ${schema}.class_registrations
		SET state = $3,
			registered_at = CASE WHEN $3 = 'registered' THEN clock_timestamp() ELSE registered_at END,
			checkout_intent_id = $4,
			checkout_intent_line_id = $5,
			shopify_order_gid = $6,
			shopify_order_line_gid = $7,
			paid_amount_cents = $8,
			paid_currency_code = $9,
			admitted_cart_reference = COALESCE($10, admitted_cart_reference),
			capacity_at_allocation = COALESCE($11, capacity_at_allocation),
			placed_count_before_allocation = COALESCE($12, placed_count_before_allocation),
			updated_at = clock_timestamp()
		WHERE organization_id = $1 AND id = $2
		RETURNING ${CLASS_ENTITLEMENT_COLUMNS}`,
		[
			item.organizationId,
			String(target.id),
			nextState,
			item.checkoutIntentId,
			item.checkoutIntentLineId ?? null,
			item.shopifyOrderGid,
			item.shopifyOrderLineGid,
			item.paidAmountCents,
			item.paidCurrencyCode,
			item.admittedCartReference ?? null,
			item.capacityAtAllocation ?? null,
			item.placedCountBeforeAllocation ?? null,
		],
	)) as Array<Record<string, unknown>>;
	if (!updatedRows[0]) {
		throw new Error("Class registration promotion failed.");
	}
	await recordRegistrationTransitionTx(tx, schema, {
		organizationId: item.organizationId,
		registrationId: String(target.id),
		festivalId: String(target.festival_id),
		festivalClassId: String(target.festival_class_id),
		fromState: priorState,
		toState: nextState,
		item,
	});
	return classEntitlementFromRow(updatedRows[0]);
}

async function insertSingleClassEntitlementTx(
	tx: SqlRunner,
	schema: string,
	item: CreateClassEntitlementInput,
): Promise<ClassEntitlement> {
	const existingOrderRows = (await tx.unsafe(
		`SELECT ${CLASS_ENTITLEMENT_COLUMNS} FROM ${schema}.class_registrations WHERE organization_id = $1 AND shopify_order_line_gid = $2 FOR UPDATE`,
		[item.organizationId, item.shopifyOrderLineGid],
	)) as Array<Record<string, unknown>>;
	if (existingOrderRows[0]) {
		const existing = classEntitlementFromRow(existingOrderRows[0]);
		assertMatchingClassEntitlementReplay(existing, item);
		return existing;
	}
	const nextState = mapEntitlementStatusToRegistrationState(
		item.status ?? "confirmed",
	);
	const existingTarget = await findLinkedOrEligibleRegistrationTx(
		tx,
		schema,
		item,
	);
	if (existingTarget) {
		return promoteExistingRegistrationTx(
			tx,
			schema,
			existingTarget,
			item,
			nextState,
		);
	}
	const insertedRows = (await tx.unsafe(
		`INSERT INTO ${schema}.class_registrations (
			id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id,
			checkout_intent_id, checkout_intent_line_id, shopify_order_gid, shopify_order_line_gid,
			paid_amount_cents, paid_currency_code, state, admitted_cart_reference,
			capacity_at_allocation, placed_count_before_allocation,
			queued_at, registered_at, withdrawn_at, discarded_at, created_at, updated_at
		) VALUES (
			$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,
			CASE WHEN $13 = 'waitlist' THEN clock_timestamp() ELSE NULL END,
			CASE WHEN $13 = 'registered' THEN clock_timestamp() ELSE NULL END,
			CASE WHEN $13 = 'withdrawn' THEN clock_timestamp() ELSE NULL END,
			CASE WHEN $13 = 'discarded' THEN clock_timestamp() ELSE NULL END,
			NOW(), NOW()
		)
		ON CONFLICT (organization_id, shopify_order_line_gid) WHERE shopify_order_line_gid IS NOT NULL DO NOTHING
		RETURNING ${CLASS_ENTITLEMENT_COLUMNS}`,
		[
			item.id ?? randomUUID(),
			item.organizationId,
			item.festivalId,
			item.festivalClassId,
			item.parentCustomerId,
			item.childId,
			item.checkoutIntentId,
			item.checkoutIntentLineId ?? null,
			item.shopifyOrderGid,
			item.shopifyOrderLineGid,
			item.paidAmountCents,
			item.paidCurrencyCode,
			nextState,
			item.admittedCartReference ?? null,
			item.capacityAtAllocation ?? null,
			item.placedCountBeforeAllocation ?? null,
		],
	)) as Array<Record<string, unknown>>;
	if (insertedRows[0]) {
		const created = classEntitlementFromRow(insertedRows[0]);
		await recordRegistrationTransitionTx(tx, schema, {
			organizationId: created.organizationId,
			registrationId: created.id,
			festivalId: created.festivalId,
			festivalClassId: created.festivalClassId,
			fromState: null,
			toState: nextState,
			item,
		});
		return created;
	}
	const existingRows = (await tx.unsafe(
		`SELECT ${CLASS_ENTITLEMENT_COLUMNS} FROM ${schema}.class_registrations WHERE organization_id = $1 AND shopify_order_line_gid = $2 FOR UPDATE`,
		[item.organizationId, item.shopifyOrderLineGid],
	)) as Array<Record<string, unknown>>;
	if (!existingRows[0]) {
		throw new Error("Class entitlement paid-line conflict could not be read.");
	}
	const existing = classEntitlementFromRow(existingRows[0]);
	assertMatchingClassEntitlementReplay(existing, item);
	return existing;
}

export async function insertClassEntitlementsTx(
	tx: SqlRunner,
	schema: string,
	classEntitlementInputs: CreateClassEntitlementInput[],
): Promise<ClassEntitlement[]> {
	const created: ClassEntitlement[] = [];
	for (const item of classEntitlementInputs) {
		const classEntitlement = await insertSingleClassEntitlementTx(
			tx,
			schema,
			item,
		);
		created.push(classEntitlement);
		if (item.checkoutIntentLineId) {
			await tx.unsafe(
				`UPDATE ${schema}.registration_metadata
				SET class_registration_id = $1
				WHERE checkout_intent_line_id = $2
					AND class_registration_id IS NULL
					AND NOT EXISTS (
						SELECT 1 FROM ${schema}.registration_metadata existing
						WHERE existing.class_registration_id = $1
					)`,
				[classEntitlement.id, item.checkoutIntentLineId],
			);
		} else {
			await tx.unsafe(
				`UPDATE ${schema}.registration_metadata
				SET class_registration_id = $1
				WHERE checkout_intent_id = $2
					AND class_registration_id IS NULL
					AND NOT EXISTS (
						SELECT 1 FROM ${schema}.registration_metadata existing
						WHERE existing.class_registration_id = $1
					)`,
				[classEntitlement.id, item.checkoutIntentId],
			);
		}
	}
	return created;
}
