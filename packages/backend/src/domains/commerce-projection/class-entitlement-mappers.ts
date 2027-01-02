import type {
	ClassEntitlement,
	ClassEntitlementStatus,
	ClassRegistrationState,
	CreateClassEntitlementInput,
} from "@festival/common";

export const CLASS_ENTITLEMENT_COLUMNS = `id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id, checkout_intent_id, checkout_intent_line_id, shopify_order_gid, shopify_order_line_gid, paid_amount_cents, paid_currency_code, state, admitted_cart_reference, capacity_at_allocation, placed_count_before_allocation, created_at::text, updated_at::text`;

const strOr = (v: unknown, fallback: string): string =>
	v !== null && v !== undefined ? String(v) : fallback;
const strOrNull = (v: unknown): string | null =>
	v !== null && v !== undefined ? String(v) : null;
const numOrNull = (v: unknown): number | null =>
	v !== null && v !== undefined ? Number(v) : null;

export function mapRegistrationStateToEntitlementStatus(
	state: string,
): ClassEntitlementStatus {
	if (state === "registered") return "confirmed";
	if (state === "waitlist" || state === "available_for_registration")
		return "waitlisted";
	if (state === "withdrawn") return "cancelled";
	if (state === "discarded" || state === "draft") return "revoked";
	return state as ClassEntitlementStatus;
}

export function mapEntitlementStatusToRegistrationState(
	status: ClassEntitlementStatus,
): ClassRegistrationState {
	if (status === "confirmed") return "registered";
	if (status === "waitlisted") return "waitlist";
	if (status === "cancelled") return "withdrawn";
	return "discarded";
}

export function matchesClassEntitlementInput(
	existing: ClassEntitlement,
	input: CreateClassEntitlementInput,
): boolean {
	return (
		existing.organizationId === input.organizationId &&
		existing.festivalId === input.festivalId &&
		existing.festivalClassId === input.festivalClassId &&
		existing.parentCustomerId === input.parentCustomerId &&
		existing.childId === input.childId &&
		existing.checkoutIntentId === input.checkoutIntentId &&
		existing.checkoutIntentLineId === (input.checkoutIntentLineId ?? null) &&
		existing.shopifyOrderGid === input.shopifyOrderGid &&
		existing.shopifyOrderLineGid === input.shopifyOrderLineGid &&
		existing.paidAmountCents === input.paidAmountCents &&
		existing.paidCurrencyCode === input.paidCurrencyCode &&
		existing.status === (input.status ?? "confirmed")
	);
}

export function classEntitlementFromRow(
	row: Record<string, unknown>,
): ClassEntitlement {
	return {
		id: String(row.id),
		organizationId: String(row.organization_id),
		festivalId: String(row.festival_id),
		festivalClassId: String(row.festival_class_id),
		parentCustomerId: String(row.parent_customer_id),
		childId: String(row.child_id),
		checkoutIntentId: strOr(row.checkout_intent_id, ""),
		checkoutIntentLineId: strOrNull(row.checkout_intent_line_id),
		shopifyOrderGid: strOr(row.shopify_order_gid, ""),
		shopifyOrderLineGid: strOr(row.shopify_order_line_gid, ""),
		paidAmountCents: Number(row.paid_amount_cents ?? 0),
		paidCurrencyCode: strOr(row.paid_currency_code, "USD"),
		status: mapRegistrationStateToEntitlementStatus(
			String(row.state ?? row.status),
		),
		admittedCartReference: strOrNull(row.admitted_cart_reference),
		capacityAtAllocation: numOrNull(row.capacity_at_allocation),
		placedCountBeforeAllocation: numOrNull(row.placed_count_before_allocation),
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
	};
}
