import { sql } from "bun";
import { executionIso } from "./checkout-execution-helpers.js";
import {
	advisoryLockExecutionTx,
	appendExecutionEventTx,
} from "./checkout-execution-queries.js";
import {
	ABANDONED_CART_CLEARED,
	ABANDONED_CART_INTENT_STATUSES,
	type AdminAbandonedClassCartMatch,
	type ClearAbandonedClassCartInput,
	type ListAbandonedClassCartsInput,
} from "./checkout-execution-types.js";
import type { SqlRunner } from "./registration-metadata-queries.js";

interface AbandonedCartRow {
	intent_id: string;
	customer_id: string;
	correlation_id: string;
	cart_reference: string;
	recovery_reference: string;
	generation: number | string;
	expires_at: string;
}

async function eligibleAbandonedCarts(
	runner: SqlRunner,
	schema: string,
	input: ListAbandonedClassCartsInput,
	expectedGeneration?: number,
): Promise<AbandonedCartRow[]> {
	const lock = expectedGeneration === undefined ? "" : "FOR UPDATE OF e, i, c";
	return (await runner.unsafe(
		`SELECT e.intent_id, i.customer_id, i.correlation_id, i.cart_reference, e.recovery_reference,
			e.generation, i.expires_at::text
		FROM ${schema}.class_checkout_executions e
		JOIN ${schema}.checkout_intents i ON i.id = e.intent_id
			AND i.organization_id = e.organization_id AND i.customer_id = e.customer_id
		JOIN ${schema}.checkout_carts c ON c.reference = i.cart_reference
			AND c.organization_id = e.organization_id AND c.customer_id = e.customer_id
		WHERE e.organization_id = $1
			AND ($2::text IS NOT NULL OR $3::text IS NOT NULL)
			AND ($2::text IS NULL OR e.customer_id = $2)
			AND ($3::text IS NULL OR e.recovery_reference = $3)
			AND ($4::bigint IS NULL OR e.generation = $4)
			AND e.checkpoint = 'attached' AND e.shopify_cart_id <> ''
			AND c.shopify_cart_id = e.shopify_cart_id
			AND e.state <> 'running' AND e.lease_owner IS NULL AND e.lease_expires_at IS NULL
			AND e.result_code IS DISTINCT FROM $5
			AND i.intent_type = 'class_entry' AND i.status = ANY($6::text[])
			AND i.expires_at <= statement_timestamp() AND c.expires_at <= statement_timestamp()
			AND NOT EXISTS (
				SELECT 1 FROM ${schema}.checkout_intents other
				WHERE other.cart_reference = i.cart_reference AND other.id <> i.id
			)
			AND NOT EXISTS (
				SELECT 1 FROM ${schema}.shopify_order_projections p
				WHERE p.organization_id = i.organization_id AND p.correlation_id = i.correlation_id
			)
			AND NOT EXISTS (
				SELECT 1 FROM ${schema}.membership_validation_decisions d
				WHERE d.organization_id = i.organization_id AND d.checkout_intent_id = i.id
			)
			AND NOT EXISTS (
				SELECT 1 FROM ${schema}.class_registrations a WHERE a.organization_id = i.organization_id
					AND (a.checkout_intent_id = i.id OR a.admitted_cart_reference = i.cart_reference)
					AND (a.state = 'registered' OR a.shopify_order_gid IS NOT NULL)
			)
			AND NOT EXISTS (
				SELECT 1 FROM ${schema}.class_checkout_execution_events ev
				WHERE ev.organization_id = e.organization_id AND ev.intent_id = e.intent_id
					AND (ev.event_type = 'paid_order_observed' OR ev.evidence ->> 'shopifyOrderGid' IS NOT NULL)
			)
		ORDER BY i.expires_at DESC, e.recovery_reference
		LIMIT 50 ${lock}`,
		[
			input.organizationId,
			input.customerId ?? null,
			input.recoveryReference ?? null,
			expectedGeneration ?? null,
			ABANDONED_CART_CLEARED,
			sql.array([...ABANDONED_CART_INTENT_STATUSES], "text"),
		],
	)) as AbandonedCartRow[];
}

export async function listAbandonedCartsQuery(
	runner: SqlRunner,
	schema: string,
	input: ListAbandonedClassCartsInput,
): Promise<AdminAbandonedClassCartMatch[]> {
	const carts = await eligibleAbandonedCarts(runner, schema, input);
	return carts.map((cart) => ({
		recoveryReference: cart.recovery_reference,
		generation: Number(cart.generation),
		expiresAtIso: executionIso(cart.expires_at),
		customerId: cart.customer_id,
		correlationId: cart.correlation_id,
	}));
}

export async function clearAbandonedCartTx(
	tx: SqlRunner,
	schema: string,
	input: ClearAbandonedClassCartInput,
): Promise<{ intentId: string; customerId: string } | null> {
	const { organizationId, recoveryReference, expectedGeneration, actorId } =
		input;
	const targets = (await tx.unsafe(
		`SELECT intent_id, customer_id FROM ${schema}.class_checkout_executions
		WHERE organization_id = $1 AND recovery_reference = $2`,
		[organizationId, recoveryReference],
	)) as Array<{ intent_id: string; customer_id: string }>;
	const target = targets[0];
	if (!target) return null;

	const { intent_id: intentId, customer_id: customerId } = target;
	await tx.unsafe("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
		`${organizationId}:${customerId}`,
	]);
	await advisoryLockExecutionTx(tx, organizationId, intentId);
	const [cart] = await eligibleAbandonedCarts(
		tx,
		schema,
		{ organizationId, customerId, recoveryReference },
		expectedGeneration,
	);
	if (!cart || cart.intent_id !== intentId) return null;

	// Keep the original intent and cart identities for late Shopify payment evidence.
	await tx.unsafe(
		`UPDATE ${schema}.checkout_intents SET status = 'superseded'
		WHERE organization_id = $1 AND id = $2`,
		[organizationId, intentId],
	);
	await tx.unsafe(
		`UPDATE ${schema}.checkout_carts SET status = 'superseded'
		WHERE organization_id = $1 AND reference = $2`,
		[organizationId, cart.cart_reference],
	);
	const generation = expectedGeneration + 1;
	await tx.unsafe(
		`UPDATE ${schema}.class_checkout_executions
		SET state = 'rejected', generation = $3, result_code = $4, updated_at = clock_timestamp()
		WHERE organization_id = $1 AND intent_id = $2`,
		[organizationId, intentId, generation, ABANDONED_CART_CLEARED],
	);
	await appendExecutionEventTx(tx, schema, {
		organizationId,
		intentId,
		generation,
		eventType: ABANDONED_CART_CLEARED,
		evidence: { actorId, resolution: ABANDONED_CART_CLEARED },
	});
	return { intentId, customerId };
}
