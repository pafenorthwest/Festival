import { AppError } from "@festival/common";
import {
	acquireClassCapacityLockTx,
	acquireClassRegistrationAdvisoryLocksTx,
} from "../class-registration/index.js";
import type {
	CheckoutIntentLineItemRecord,
	CreateCheckoutIntentInput,
} from "./checkout-types.js";
import type { SqlRunner } from "./registration-metadata-queries.js";

interface LockedRegistrationRow {
	id: string;
	organization_id: string;
	festival_id: string;
	festival_class_id: string;
	parent_customer_id: string;
	child_id: string;
	state: string;
}

export function collectLineRegistrationIds(
	input: CreateCheckoutIntentInput,
): string[] {
	const ids = new Set<string>();
	for (const line of input.lines ?? []) {
		const trimmed = line.classRegistrationId?.trim();
		if (trimmed) ids.add(trimmed);
	}
	return [...ids];
}

export async function acquireIntentLocksTx(
	tx: SqlRunner,
	schema: string,
	input: CreateCheckoutIntentInput,
	registrationIds: readonly string[],
): Promise<void> {
	if (registrationIds.length > 0) {
		await acquireClassCapacityLockTx(tx, schema);
	}
	await tx.unsafe("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
		`${input.organizationId}:${input.customerId}`,
	]);
	if (registrationIds.length > 0) {
		await acquireClassRegistrationAdvisoryLocksTx(
			tx,
			input.organizationId,
			registrationIds,
		);
	}
}

export async function lockAndValidateIntentRegistrationsTx(
	tx: SqlRunner,
	schema: string,
	input: CreateCheckoutIntentInput,
): Promise<void> {
	for (const line of input.lines ?? []) {
		const registrationId = line.classRegistrationId?.trim();
		if (!registrationId) continue;
		const rows = (await tx.unsafe(
			`SELECT id, organization_id, festival_id, festival_class_id,
				parent_customer_id, child_id, state
			FROM ${schema}.class_registrations
			WHERE organization_id = $1 AND id = $2
			FOR UPDATE`,
			[input.organizationId, registrationId],
		)) as LockedRegistrationRow[];
		const row = rows[0];
		if (!row) {
			throw new AppError(
				"Class registration not found.",
				404,
				"registration_not_found",
			);
		}
		if (row.parent_customer_id !== input.customerId) {
			throw new AppError(
				"You are not authorized to purchase this class registration.",
				403,
				"registration_forbidden",
			);
		}
		if (row.state === "registered") {
			throw new AppError(
				"Child is already registered for this class.",
				409,
				"already_registered",
			);
		}
		if (row.state !== "draft" && row.state !== "available_for_registration") {
			throw new AppError(
				"Registration is not eligible for purchase.",
				409,
				"registration_not_purchasable",
			);
		}
		if (row.festival_class_id !== (line.festivalClassId ?? null)) {
			throw new AppError(
				"Registration class has changed; refresh your cart.",
				409,
				"registration_class_changed",
			);
		}
		if (row.child_id !== (line.childId ?? null)) {
			throw new AppError(
				"Registration does not match checkout line.",
				409,
				"registration_mismatch",
			);
		}
	}
}

export async function insertIntentLinesTx(
	tx: SqlRunner,
	schema: string,
	lines: CheckoutIntentLineItemRecord[],
): Promise<void> {
	for (const line of lines) {
		await tx.unsafe(
			`INSERT INTO ${schema}.checkout_intent_lines (
				id, checkout_intent_id, line_index, line_type,
				festival_class_id, child_id, class_registration_id, offering_id,
				shopify_product_gid, shopify_variant_gid,
				amount, currency_code, division_id, division_name_snapshot
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
			[
				line.id,
				line.checkoutIntentId,
				line.lineIndex,
				line.lineType,
				line.festivalClassId,
				line.childId,
				line.classRegistrationId ?? null,
				line.offeringId,
				line.shopifyProductGid,
				line.shopifyVariantGid,
				line.amount,
				line.currencyCode,
				line.divisionId,
				line.divisionNameSnapshot,
			],
		);
	}
}

export async function linkIntentLinesToRegistrationsTx(
	tx: SqlRunner,
	schema: string,
	organizationId: string,
	intentId: string,
	lines: readonly CheckoutIntentLineItemRecord[],
): Promise<void> {
	for (const line of lines) {
		const registrationId = line.classRegistrationId?.trim();
		if (!registrationId) continue;
		await tx.unsafe(
			`UPDATE ${schema}.class_registrations
			SET checkout_intent_id = $3,
				checkout_intent_line_id = $4,
				updated_at = NOW()
			WHERE organization_id = $1 AND id = $2`,
			[organizationId, registrationId, intentId, line.id],
		);
	}
}
