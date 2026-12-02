import type { CreateClassEntitlementInput } from "@festival/common";
import { acquireClassRegistrationAdvisoryLocksTx } from "../class-registration/index.js";
import type { SqlRunner } from "./order-projection-membership-tx.js";
import type { MembershipReasonCode } from "./order-projection-types.js";

interface PreValidationRow {
	id: string;
	festival_id: string;
	festival_class_id: string;
	child_id: string;
	parent_customer_id: string;
	state: string;
	shopify_order_line_gid: string | null;
}

async function resolveLinkedRegistrationIdsTx(
	tx: SqlRunner,
	schema: string,
	items: readonly CreateClassEntitlementInput[],
): Promise<Array<string | null>> {
	const resolved: Array<string | null> = [];
	for (const item of items) {
		const explicit = item.classRegistrationId?.trim();
		if (explicit) {
			resolved.push(explicit);
			continue;
		}
		if (item.checkoutIntentLineId) {
			const rows = (await tx.unsafe(
				`SELECT class_registration_id FROM ${schema}.checkout_intent_lines WHERE id = $1`,
				[item.checkoutIntentLineId],
			)) as Array<{ class_registration_id: string | null }>;
			resolved.push(rows[0]?.class_registration_id ?? null);
			continue;
		}
		resolved.push(null);
	}
	return resolved;
}

async function validateSingleClassItemTx(
	tx: SqlRunner,
	schema: string,
	item: CreateClassEntitlementInput,
	linkedRegistrationId: string | null,
): Promise<MembershipReasonCode | undefined> {
	const existingOrderRows = (await tx.unsafe(
		`SELECT id, festival_id, festival_class_id, child_id, parent_customer_id, state, shopify_order_line_gid
		FROM ${schema}.class_registrations
		WHERE organization_id = $1 AND shopify_order_line_gid = $2
		FOR UPDATE`,
		[item.organizationId, item.shopifyOrderLineGid],
	)) as PreValidationRow[];
	const existingByLine = existingOrderRows[0];
	if (existingByLine) {
		if (
			existingByLine.festival_id === item.festivalId &&
			existingByLine.festival_class_id === item.festivalClassId &&
			existingByLine.child_id === item.childId &&
			existingByLine.parent_customer_id === item.parentCustomerId
		) {
			return undefined;
		}
		return "policy_mismatch";
	}
	if (linkedRegistrationId) {
		const linkedRows = (await tx.unsafe(
			`SELECT id, festival_id, festival_class_id, child_id, parent_customer_id, state, shopify_order_line_gid
			FROM ${schema}.class_registrations
			WHERE organization_id = $1 AND id = $2
			FOR UPDATE`,
			[item.organizationId, linkedRegistrationId],
		)) as PreValidationRow[];
		const target = linkedRows[0];
		if (
			!target ||
			target.parent_customer_id !== item.parentCustomerId ||
			target.festival_class_id !== item.festivalClassId ||
			target.child_id !== item.childId
		) {
			return "policy_mismatch";
		}
		if (
			target.state === "discarded" ||
			target.state === "withdrawn" ||
			target.state === "waitlist"
		) {
			return "policy_mismatch";
		}
		if (
			target.state === "registered" &&
			target.shopify_order_line_gid !== item.shopifyOrderLineGid
		) {
			return "duplicate_purchase";
		}
		return undefined;
	}
	const activeRows = (await tx.unsafe(
		`SELECT id, festival_id, festival_class_id, child_id, parent_customer_id, state, shopify_order_line_gid
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_id = $2
			AND festival_class_id = $3
			AND child_id = $4
			AND state NOT IN ('withdrawn', 'discarded')
		LIMIT 1 FOR UPDATE`,
		[item.organizationId, item.festivalId, item.festivalClassId, item.childId],
	)) as PreValidationRow[];
	const active = activeRows[0];
	if (!active) return undefined;
	if (active.state === "waitlist") return "policy_mismatch";
	if (
		active.state === "registered" &&
		active.shopify_order_line_gid !== item.shopifyOrderLineGid
	) {
		return "duplicate_purchase";
	}
	return undefined;
}

export async function preValidateClassRegistrationsTx(
	tx: SqlRunner,
	schema: string,
	organizationId: string,
	items: readonly CreateClassEntitlementInput[],
): Promise<{ conflictReason?: MembershipReasonCode }> {
	if (items.length === 0) return {};
	const linkedIds = await resolveLinkedRegistrationIdsTx(tx, schema, items);
	await acquireClassRegistrationAdvisoryLocksTx(tx, organizationId, linkedIds);
	for (let i = 0; i < items.length; i += 1) {
		const item = items[i];
		if (!item) continue;
		const conflictReason = await validateSingleClassItemTx(
			tx,
			schema,
			item,
			linkedIds[i] ?? null,
		);
		if (conflictReason) return { conflictReason };
	}
	return {};
}
