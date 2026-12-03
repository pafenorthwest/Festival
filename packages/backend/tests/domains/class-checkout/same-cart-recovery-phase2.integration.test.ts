import { describe, expect, test } from "bun:test";
import { sql } from "bun";
import type {
	CheckoutIntentRecord,
	PendingCheckoutOrder,
} from "../../../src/domains/class-checkout/index.js";
import { currentPostgresFixture } from "../../postgres-test-fixture.js";
import {
	createPgRecoveryHarness,
	type InspectedCartSnapshot,
} from "./same-cart-recovery-postgres-fixture.js";

const currentSchema = currentPostgresFixture("same_cart_recovery");
const integrationTest = process.env.POSTGRES_INTEGRATION_URL ? test : test.skip;

const mapOrderLines = (intent: CheckoutIntentRecord) =>
	(intent.lines ?? []).map((line) => ({
		intentLineId: line.id,
		variantGid: line.shopifyVariantGid,
		quantity: 1,
	}));

const buildCartForIntent = (
	intent: CheckoutIntentRecord,
	customerGid: string,
): InspectedCartSnapshot => ({
	correlationId: intent.correlationId,
	customerGid,
	lines: mapOrderLines(intent),
	estimatedTotal: { amount: intent.amount, currencyCode: intent.currencyCode },
});

const buildPendingOrder = (
	intent: CheckoutIntentRecord,
	customerGid: string,
	opts: {
		orderGid: string;
		financialStatus: string;
		fullyPaid: boolean;
		received: string;
		outstanding: string;
	},
): PendingCheckoutOrder => ({
	id: opts.orderGid,
	customerGid,
	correlationId: intent.correlationId,
	financialStatus: opts.financialStatus,
	fullyPaid: opts.fullyPaid,
	cancelledAtIso: null,
	received: { amount: opts.received, currencyCode: intent.currencyCode },
	outstanding: { amount: opts.outstanding, currencyCode: intent.currencyCode },
	refunded: { amount: "0.00", currencyCode: intent.currencyCode },
	lines: mapOrderLines(intent),
});

type PgHarness = Awaited<ReturnType<typeof createPgRecoveryHarness>>;

async function expectMutationsBlocked(h: PgHarness, registrationId: string) {
	await expect(
		h.registrationService.withdraw({
			organizationId: h.organization.id,
			registrationId,
			actor: h.parentActor,
		}),
	).rejects.toMatchObject({ status: 409 });
	await expect(
		h.registrationService.reverseOffer({
			organizationId: h.organization.id,
			registrationId,
			actor: h.adminActor,
		}),
	).rejects.toMatchObject({ status: 409 });
}

const regState = async (h: PgHarness, id: string) =>
	(await h.registrationService.findById(h.organization.id, id))?.state;

const registeredCount = async (h: PgHarness, classId: string) =>
	(await h.registrationService.getCapacitySummary(h.organization.id, classId))
		?.registeredCount ?? 0;

describe("Phase 2 Postgres integration: same-cart recovery & unresolved protection (#410)", () => {
	integrationTest(
		"1. Promoted available_for_registration resumes same checkout identity, rejects other customer, blocks mutations",
		async () => {
			const h = await createPgRecoveryHarness({
				schema: await currentSchema(),
			});
			const { promoted, intent } = await h.startPromotedCheckout("PG Promoted");
			h.setInspectedCart(buildCartForIntent(intent, h.shopifyCustomerGid));

			const before = await h.getSingleCandidate();
			expect(before.intent.cartReference).toBeTruthy();
			expect(before.cart?.shopifyCartId).toBeTruthy();
			expect(before.execution?.shopifyCartId).toBe(before.cart?.shopifyCartId);
			expect(before.execution?.generation).toBe(1);

			const recoveryRef = before.execution?.recoveryReference;
			if (!recoveryRef) throw new Error("Expected recoveryReference.");
			expect(await h.pendingService.getPending(h.owner)).toMatchObject({
				state: "ready",
				resumeAllowed: true,
				recoveryReference: recoveryRef,
			});
			const resumed = await h.pendingService.resume({
				...h.owner,
				recoveryReference: recoveryRef,
			});
			expect(resumed.checkoutUrl).toBe(
				`https://${h.storeDomain}/checkouts/same-cart`,
			);

			const after = await h.getSingleCandidate();
			expect(after.intent.id).toBe(before.intent.id);
			expect(after.intent.cartReference).toBe(before.intent.cartReference);
			expect(after.intent.idempotencyKey).toBe(before.intent.idempotencyKey);
			expect(after.execution?.generation).toBe(1);
			expect(after.cart?.shopifyCartId).toBe(before.cart?.shopifyCartId);
			expect(after.execution?.shopifyCartId).toBe(
				before.execution?.shopifyCartId,
			);
			expect(h.createCartGuard).not.toHaveBeenCalled();

			const other = {
				organizationId: h.organization.id,
				customerId: "other-999",
			};
			expect(await h.pendingService.getPending(other)).toBeNull();
			await expect(
				h.pendingService.resume({
					...other,
					recoveryReference: recoveryRef,
				}),
			).rejects.toMatchObject({ status: 404 });
			await expectMutationsBlocked(h, promoted.registration.id);
		},
	);

	integrationTest(
		"2. Unresolved state & Postgres mutation blockers stay active on local expiry, provider failure, and missing cart",
		async () => {
			const h1 = await createPgRecoveryHarness({
				schema: await currentSchema(),
			});
			const { promoted: p1, intent: i1 } =
				await h1.startPromotedCheckout("PG Expired");
			h1.setInspectedCart(buildCartForIntent(i1, h1.shopifyCustomerGid));
			await sql.unsafe(
				`UPDATE ${h1.schema}.checkout_intents SET expires_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`,
				[i1.id],
			);
			h1.setNow(new Date(Date.now() + 60_000));

			const expPending = await h1.pendingService.getPending(h1.owner);
			expect(expPending).not.toBeNull();
			expect(expPending?.resumeAllowed).toBe(false);
			expect(h1.createCartGuard).not.toHaveBeenCalled();
			expect(
				(await h1.getSingleCandidate()).intent.cartReference,
			).not.toBeNull();
			expect(await regState(h1, p1.registration.id)).toBe(
				"available_for_registration",
			);
			await expectMutationsBlocked(h1, p1.registration.id);

			const h2 = await createPgRecoveryHarness({
				schema: await currentSchema(),
			});
			const { promoted: p2, intent: i2 } =
				await h2.startPromotedCheckout("PG Provider Err");
			h2.setOrderReaderError(new Error("Shopify Admin API 503"));
			expect(await h2.pendingService.getPending(h2.owner)).toMatchObject({
				state: "needs_review",
				resumeAllowed: false,
			});
			expect(h2.createCartGuard).not.toHaveBeenCalled();
			expect((await h2.getSingleCandidate()).intent.id).toBe(i2.id);
			await expectMutationsBlocked(h2, p2.registration.id);

			const h3 = await createPgRecoveryHarness({
				schema: await currentSchema(),
			});
			const { promoted: p3, intent: i3 } =
				await h3.startPromotedCheckout("PG Missing Cart");
			h3.setInspectedCart(null);
			h3.setPendingOrders([]);
			const missPending = await h3.pendingService.getPending(h3.owner);
			expect(missPending).not.toBeNull();
			expect(missPending?.resumeAllowed).toBe(false);
			expect(h3.createCartGuard).not.toHaveBeenCalled();
			expect((await h3.getSingleCandidate()).intent.id).toBe(i3.id);
			await expectMutationsBlocked(h3, p3.registration.id);
		},
	);

	integrationTest(
		"3. PENDING/AUTHORIZED -> PARTIALLY_PAID -> PAID confirms in place exactly once on replay in Postgres",
		async () => {
			const h = await createPgRecoveryHarness({
				schema: await currentSchema(),
			});
			const { cls, promoted, intent } = await h.startPromotedCheckout(
				"PG PartialToFull",
				"100.00",
			);
			const orderGid = "gid://shopify/Order/41099";

			for (const financialStatus of ["PENDING", "AUTHORIZED"] as const) {
				h.setPendingOrders([
					buildPendingOrder(intent, h.shopifyCustomerGid, {
						orderGid,
						financialStatus,
						fullyPaid: false,
						received: "0.00",
						outstanding: "100.00",
					}),
				]);
				expect(await h.pendingService.getPending(h.owner)).toMatchObject({
					state: "payment_pending",
					resumeAllowed: false,
				});
			}
			expect(await regState(h, promoted.registration.id)).toBe(
				"available_for_registration",
			);

			h.setPendingOrders([
				buildPendingOrder(intent, h.shopifyCustomerGid, {
					orderGid,
					financialStatus: "PARTIALLY_PAID",
					fullyPaid: false,
					received: "40.00",
					outstanding: "60.00",
				}),
			]);
			expect(await h.pendingService.getPending(h.owner)).toMatchObject({
				state: "partially_paid",
				resumeAllowed: false,
				payment: {
					receivedAmount: "40.00",
					outstandingAmount: "60.00",
					currencyCode: "USD",
				},
			});
			expect(
				await h.deliverOrder({
					intent,
					orderGid,
					webhookId: "wh-pg-sc-partial-1",
					fullyPaid: false,
					paidAmount: "40.00",
				}),
			).toBe("failed");
			const partialDecisions = (await sql.unsafe(
				`SELECT status FROM ${h.schema}.membership_validation_decisions
				 WHERE organization_id = $1 AND shopify_order_gid = $2`,
				[h.organization.id, orderGid],
			)) as Array<{ status: string }>;
			expect(partialDecisions).toEqual([{ status: "pending_validation" }]);
			expect(await regState(h, promoted.registration.id)).toBe(
				"available_for_registration",
			);
			await expectMutationsBlocked(h, promoted.registration.id);

			h.setPendingOrders([
				buildPendingOrder(intent, h.shopifyCustomerGid, {
					orderGid,
					financialStatus: "PAID",
					fullyPaid: true,
					received: "100.00",
					outstanding: "0.00",
				}),
			]);
			expect(await h.pendingService.getPending(h.owner)).toMatchObject({
				state: "processing",
				resumeAllowed: false,
			});
			expect(
				await h.deliverOrder({
					intent,
					orderGid,
					webhookId: "wh-pg-sc-paid-1",
					fullyPaid: true,
					paidAmount: "100.00",
				}),
			).toBe("processed");

			const confirmed = await h.registrationService.findById(
				h.organization.id,
				promoted.registration.id,
			);
			expect(confirmed?.id).toBe(promoted.registration.id);
			expect(confirmed?.state).toBe("registered");
			expect(confirmed?.shopifyOrderGid).toBe(orderGid);

			await h.deliverOrder({
				intent,
				orderGid,
				webhookId: "wh-pg-sc-paid-replay-2",
				fullyPaid: true,
				paidAmount: "100.00",
			});
			const transitions = await h.registrationService.listTransitions(
				h.organization.id,
				promoted.registration.id,
			);
			expect(transitions.map((t) => `${t.fromState}->${t.toState}`)).toEqual([
				"null->waitlist",
				"waitlist->available_for_registration",
				"available_for_registration->registered",
			]);
			const entitlements = (
				await h.commerce.listClassEntitlements({
					organizationId: h.organization.id,
					festivalClassId: cls.id,
				})
			).filter((e) => e.shopifyOrderGid === orderGid);
			expect(entitlements).toHaveLength(1);
			expect(await registeredCount(h, cls.id)).toBe(2);
		},
	);

	integrationTest(
		"4. Post-close deadline continuation resumes pre-close checkout, blocks new ordinary checkout, enforces intent deadline",
		async () => {
			const windowOpts = {
				now: new Date("2026-06-15T17:45:00.000Z"),
				registrationOpensAt: "2026-05-01T00:00:00.000Z",
				registrationClosesAt: "2026-06-15T18:00:00.000Z",
			};
			const h1 = await createPgRecoveryHarness({
				schema: await currentSchema(),
				...windowOpts,
			});
			const cls1 = await h1.addClass({
				displayName: "PG PreClose Valid",
				capacity: 5,
			});
			const { intent: i1 } = await h1.startAndGetIntent([h1.makeLine(cls1)]);
			h1.setInspectedCart(buildCartForIntent(i1, h1.shopifyCustomerGid));
			const before = await h1.getSingleCandidate();

			h1.setNow(new Date("2026-06-15T18:05:00.000Z"));
			expect(Date.parse(i1.expiresAtIso)).toBeGreaterThan(
				Date.parse("2026-06-15T18:05:00.000Z"),
			);
			expect(await h1.pendingService.getPending(h1.owner)).toMatchObject({
				state: "ready",
				resumeAllowed: true,
			});
			const recoveryRef = before.execution?.recoveryReference;
			if (!recoveryRef) throw new Error("Expected recoveryReference.");
			const resumed = await h1.pendingService.resume({
				...h1.owner,
				recoveryReference: recoveryRef,
			});
			expect(resumed.checkoutUrl).toBe(
				`https://${h1.storeDomain}/checkouts/same-cart`,
			);
			const after = await h1.getSingleCandidate();
			expect(after.intent.id).toBe(before.intent.id);
			expect(after.execution?.generation).toBe(1);

			const otherCls = await h1.addClass({
				displayName: "PG PostClose Blocked",
				capacity: 5,
			});
			const otherSessionId = "sess-sc-other-postclose";
			const { customer: otherCustomer } =
				await h1.customers.createCustomerSession({
					sessionId: otherSessionId,
					organizationId: h1.organization.id,
					shopifyCustomerGid: "gid://shopify/Customer/other-postclose",
					encryptedTokens: "enc-other-postclose",
					csrfToken: "csrf-other-postclose",
					integrationVersion: 1,
					createdAtIso: "2026-06-15T18:05:00.000Z",
					lastSeenAtIso: "2026-06-15T18:05:00.000Z",
					expiresAtIso: "2035-01-01T00:00:00.000Z",
				});
			const otherChild = await h1.customers.createChild({
				organizationId: h1.organization.id,
				parentCustomerId: otherCustomer.id,
				displayName: "Other Pianist",
			});
			await h1.customers.createChildAgeSnapshot({
				organizationId: h1.organization.id,
				childId: otherChild.id,
				age: 11,
				createdAtIso: "2026-06-15T18:05:00.000Z",
				validUntilIso: "2035-12-31T00:00:00.000Z",
			});
			await expect(
				h1.checkoutService.start({
					organizationId: h1.organization.id,
					festivalId: h1.festival.id,
					customerId: otherCustomer.id,
					sessionId: otherSessionId,
					idempotencyKey: "idem-other-postclose",
					buyerAccessToken: "buyer-token",
					lineItems: [h1.makeLine(otherCls, { childId: otherChild.id })],
				}),
			).rejects.toMatchObject({
				code: "registration_closed",
			});

			expect(
				await h1.deliverOrder({
					intent: i1,
					orderGid: "gid://shopify/Order/41110",
					webhookId: "wh-pg-postclose-ok",
					fullyPaid: true,
					fullyPaidAtIso: "2026-06-15T18:06:00.000Z",
				}),
			).toBe("processed");
			const regs1 = await h1.registrationService.listByClass(
				h1.organization.id,
				cls1.id,
			);
			expect(regs1).toHaveLength(1);
			expect(regs1[0]?.state).toBe("registered");

			const h2 = await createPgRecoveryHarness({
				schema: await currentSchema(),
				...windowOpts,
			});
			const cls2 = await h2.addClass({
				displayName: "PG PreClose Expired",
				capacity: 5,
			});
			const { intent: i2 } = await h2.startAndGetIntent([h2.makeLine(cls2)]);
			const lateAt = new Date(Date.parse(i2.expiresAtIso) + 60_000);
			h2.setNow(lateAt);

			const lateOrderGid = "gid://shopify/Order/41111";
			expect(
				await h2.deliverOrder({
					intent: i2,
					orderGid: lateOrderGid,
					webhookId: "wh-pg-postclose-late",
					fullyPaid: true,
					fullyPaidAtIso: lateAt.toISOString(),
				}),
			).toBe("processed");
			const lateDecisions = (await sql.unsafe(
				`SELECT status, reason_code FROM ${h2.schema}.membership_validation_decisions
				 WHERE organization_id = $1 AND shopify_order_gid = $2`,
				[h2.organization.id, lateOrderGid],
			)) as Array<{ status: string; reason_code: string | null }>;
			expect(lateDecisions).toEqual([
				{ status: "needs_review", reason_code: "intent_expired" },
			]);
			expect(
				await h2.registrationService.listByClass(h2.organization.id, cls2.id),
			).toHaveLength(0);
		},
	);
});
