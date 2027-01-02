import type { SqlRunner } from "./registration-metadata-queries.js";

export async function markCheckoutStartedTx(
	tx: SqlRunner,
	schema: string,
	intentId: string,
): Promise<void> {
	const updated = (await tx.unsafe(
		`WITH updated AS (
			UPDATE ${schema}.checkout_intents
			SET status = 'checkout_started'
			WHERE id = $1 AND status = 'ready'
			RETURNING cart_reference
		),
		cart_updated AS (
			UPDATE ${schema}.checkout_carts
			SET status = 'checkout_started'
			WHERE reference IN (
				SELECT cart_reference FROM updated WHERE cart_reference IS NOT NULL
			)
		)
		SELECT cart_reference FROM updated`,
		[intentId],
	)) as Array<{ cart_reference: string | null }>;
	if (updated.length === 0) {
		throw new Error("Checkout intent is not ready.");
	}
}

export async function markIntentFailedQuery(
	runner: SqlRunner,
	schema: string,
	intentId: string,
	organizationId?: string,
): Promise<boolean> {
	const params: unknown[] = [intentId];
	const orgClause =
		organizationId !== undefined ? " AND organization_id = $2" : "";
	if (organizationId !== undefined) params.push(organizationId);
	const updated = (await runner.unsafe(
		`WITH updated AS (
			UPDATE ${schema}.checkout_intents
			SET status = 'failed'
			WHERE id = $1${orgClause}
				AND status IN ('creating', 'ready', 'checkout_started')
			RETURNING cart_reference
		),
		cart_updated AS (
			UPDATE ${schema}.checkout_carts
			SET status = 'superseded'
			WHERE reference IN (
				SELECT cart_reference FROM updated WHERE cart_reference IS NOT NULL
			)
				AND status IN ('ready', 'checkout_started')
		)
		SELECT cart_reference FROM updated`,
		params,
	)) as Array<{ cart_reference: string | null }>;
	return updated.length > 0;
}

export async function resolveIntentQuery(
	runner: SqlRunner,
	schema: string,
	intentId: string,
	resolution: "approved" | "rejected" | "needs_review",
	organizationId?: string,
): Promise<void> {
	const params: unknown[] = [intentId, resolution];
	const orgClause =
		organizationId !== undefined ? " AND organization_id = $3" : "";
	if (organizationId !== undefined) params.push(organizationId);
	await runner.unsafe(
		`UPDATE ${schema}.checkout_intents
		SET status = $2
		WHERE id = $1${orgClause}
			AND (
				status IN ('creating', 'ready', 'checkout_started', 'needs_review')
				OR (
					$2::text IN ('approved', 'needs_review')
					AND status IN ('failed', 'expired', 'superseded')
				)
			)`,
		params,
	);
}
