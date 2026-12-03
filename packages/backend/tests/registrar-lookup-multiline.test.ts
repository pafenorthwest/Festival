import { describe, expect, it, spyOn } from "bun:test";
import { sql } from "bun";
import { queryRegistrarLookupEntries } from "../src/routes/admin-registration/registrar-lookup-queries.js";

describe("Registrar Lookup multi-line checkout NOT EXISTS scoping", () => {
	it("scopes direct-checkout NOT EXISTS to checkout_intent_line_id when cil.id IS NOT NULL and preserves both lines on partial multi-line failure", async () => {
		const unsafeSpy = spyOn(sql, "unsafe");
		try {
			const sharedIntentId = "ci-multi-1";
			const sharedCorrelationId = "corr-multi-1";
			const sharedCartRef = "CART-MULTI-1";
			const sharedOrderGid = "gid://shopify/Order/55443322";
			const paidAt = "2026-06-01T10:15:00.000Z";

			unsafeSpy
				.mockResolvedValueOnce([
					{
						id: "reg-line-1",
						state: "registered",
						festival_id: "fest-a1",
						festival_short_name: "spring-2026",
						festival_name: "Spring 2026",
						festival_class_id: "cls-1",
						class_name: "Piano Solo",
						child_id: "ch-1",
						child_name: "Aria Chen",
						parent_customer_id: "p-1",
						parent_name: "Mei Chen",
						parent_email: "mei@example.com",
						queued_at: null,
						offered_at: null,
						registered_at: "2026-06-01T10:16:00.000Z",
						withdrawn_at: null,
						discarded_at: null,
						r_checkout_intent_id: sharedIntentId,
						r_shopify_order_gid: sharedOrderGid,
						r_paid_amount_cents: 5000,
						r_paid_currency_code: "USD",
						r_admitted_cart_reference: sharedCartRef,
						ci_id: sharedIntentId,
						ci_correlation_id: sharedCorrelationId,
						ci_cart_reference: sharedCartRef,
						ci_status: "completed",
						ci_expires_at: "2026-06-02T00:00:00.000Z",
						ci_amount: "50.00",
						ci_currency_code: "USD",
						sop_order_gid: sharedOrderGid,
						sop_fully_paid_at: paidAt,
						sop_currency_code: "USD",
					},
				])
				.mockResolvedValueOnce([
					{
						ci_id: sharedIntentId,
						ci_correlation_id: sharedCorrelationId,
						ci_cart_reference: sharedCartRef,
						ci_status: "completed",
						ci_expires_at: "2026-06-02T00:00:00.000Z",
						amount: "65.00",
						currency_code: "USD",
						sop_order_gid: sharedOrderGid,
						sop_fully_paid_at: paidAt,
						sop_currency_code: "USD",
					},
				]);

			const entries = await queryRegistrarLookupEntries(
				"orgs",
				"org-1",
				"fest-a1",
				"mei@example.com",
			);

			expect(entries).toHaveLength(2);
			expect(entries[0]?.registration?.id).toBe("reg-line-1");
			expect(entries[0]?.paymentEvidence).toMatchObject({
				evidenceCategory: "completed_registration",
				safeOrderReference: "ORD-55443322",
				safeCheckoutReference: sharedCartRef,
				paidAmountCents: 5000,
			});
			expect(entries[1]?.registration).toBeNull();
			expect(entries[1]?.paymentEvidence).toMatchObject({
				evidenceCategory: "verified_payment_awaiting_registration",
				safeOrderReference: "ORD-55443322",
				safeCheckoutReference: sharedCartRef,
				paidAmountCents: 6500,
				isStaleOrUnverifiable: false,
			});

			const directSql = String(unsafeSpy.mock.calls[1]?.[0] ?? "").replace(
				/\s+/g,
				" ",
			);
			const notExistsMatch = directSql.match(/NOT EXISTS \((.*)\)\s*ORDER BY/i);
			expect(notExistsMatch).not.toBeNull();
			const notExistsClause = notExistsMatch?.[1] ?? "";

			expect(notExistsClause).toContain(
				"(cil.id IS NOT NULL AND cr.checkout_intent_line_id = cil.id)",
			);
			expect(notExistsClause).toContain(
				"cil.id IS NULL AND ( cr.checkout_intent_id = ci.id OR (sop.shopify_order_gid IS NOT NULL AND cr.shopify_order_gid = sop.shopify_order_gid) )",
			);
		} finally {
			unsafeSpy.mockRestore();
		}
	});
});
