import {
	resolveExistingOutcome,
	validateCheckoutSchemaName,
} from "../domains/class-checkout/checkout-intent-helpers.js";
import {
	createIntentTx,
	loadCartByReference,
	queryIntentByKey,
} from "../domains/class-checkout/checkout-intent-queries.js";
import type { CheckoutIntentOutcome } from "../domains/class-checkout/index.js";
import type { SqlRunner } from "../domains/class-checkout/registration-metadata-queries.js";
import {
	type BeginRecoveryCartReplacementInput,
	type CheckoutCartStorefrontBinding,
	parseCartStorefrontBinding,
	type RetireFailedRecoveryIntentInput,
} from "./recovery-cart-binding.js";

/** Persists the storefront binding metadata onto an attached checkout cart row. */
export async function setCartStorefrontBindingTx(
	tx: SqlRunner,
	schema: string,
	reference: string,
	binding: CheckoutCartStorefrontBinding,
): Promise<void> {
	const safeSchema = validateCheckoutSchemaName(schema);
	await tx.unsafe(
		`UPDATE ${safeSchema}.checkout_carts
		SET storefront_binding = $1::jsonb
		WHERE reference = $2`,
		[binding, reference],
	);
}

/** Reads and parses the stored storefront binding for a tenant-scoped checkout cart. */
export async function getCartStorefrontBindingQuery(
	runner: SqlRunner,
	schema: string,
	reference: string,
	organizationId: string,
): Promise<CheckoutCartStorefrontBinding | null> {
	const safeSchema = validateCheckoutSchemaName(schema);
	const rows = (await runner.unsafe(
		`SELECT storefront_binding
		FROM ${safeSchema}.checkout_carts
		WHERE reference = $1 AND organization_id = $2
		LIMIT 1`,
		[reference, organizationId],
	)) as Array<{ storefront_binding: unknown }>;
	return parseCartStorefrontBinding(rows[0]?.storefront_binding);
}

/** Atomically supersedes a stale ready recovery intent/cart and creates a replacement intent. */
export async function beginRecoveryCartReplacementTx(
	tx: SqlRunner,
	schema: string,
	input: BeginRecoveryCartReplacementInput,
	nowIso: string,
): Promise<CheckoutIntentOutcome> {
	const safeSchema = validateCheckoutSchemaName(schema);
	await tx.unsafe("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
		`${input.organizationId}:${input.customerId}`,
	]);
	const existing = await queryIntentByKey(
		tx,
		safeSchema,
		{
			organizationId: input.organizationId,
			customerId: input.customerId,
			sessionId: input.sessionId,
			idempotencyKey: input.createInput.idempotencyKey,
		},
		true,
	);
	if (!existing) {
		return createIntentTx(tx, safeSchema, input.createInput, nowIso);
	}
	if (
		existing.id === input.staleIntentId &&
		existing.status === "ready" &&
		existing.cartReference === input.staleCartReference
	) {
		await tx.unsafe(
			`UPDATE ${safeSchema}.checkout_carts
			SET status = 'superseded'
			WHERE reference = $1 AND organization_id = $2`,
			[input.staleCartReference, input.organizationId],
		);
		await tx.unsafe(
			`UPDATE ${safeSchema}.checkout_intents
			SET status = 'superseded', idempotency_key = $1
			WHERE id = $2 AND organization_id = $3`,
			[
				`${input.createInput.idempotencyKey}:superseded:${input.staleIntentId}`,
				input.staleIntentId,
				input.organizationId,
			],
		);
		return createIntentTx(tx, safeSchema, input.createInput, nowIso);
	}
	const cart = await loadCartByReference(
		tx,
		safeSchema,
		existing.cartReference,
		existing.organizationId,
	);
	return resolveExistingOutcome(existing, cart, nowIso);
}

/** Retires an unattached creating recovery intent so the idempotency key can be retried. */
export async function retireFailedRecoveryIntentTx(
	tx: SqlRunner,
	schema: string,
	input: RetireFailedRecoveryIntentInput,
): Promise<void> {
	const safeSchema = validateCheckoutSchemaName(schema);
	await tx.unsafe("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
		`${input.organizationId}:${input.customerId}`,
	]);
	await tx.unsafe(
		`UPDATE ${safeSchema}.checkout_intents
		SET status = 'failed', idempotency_key = $1
		WHERE id = $2
			AND organization_id = $3
			AND status = 'creating'
			AND cart_reference IS NULL`,
		[
			`${input.idempotencyKey}:failed:${input.intentId}`,
			input.intentId,
			input.organizationId,
		],
	);
}
