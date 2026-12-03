import { describe, expect, it, mock } from "bun:test";
import { ShopifyOrderProjectionService } from "../../../src/commerce/shopify-order-projection-service.js";
import type {
	CheckoutIntentRecord,
	ClassCheckoutStorefrontPort,
	PendingCheckoutOrder,
	PendingClassCheckoutServiceDeps,
} from "../../../src/domains/class-checkout/index.js";
import { PendingClassCheckoutService } from "../../../src/domains/class-checkout/pending-class-checkout-service.js";
import { ShopifySecretKeyring } from "../../../src/shopify/encryption.js";
import type {
	ShopifyPaidOrder,
	ShopifyPaidOrderReader,
} from "../../../src/shopify/types.js";
import {
	createPhase2Fixture,
	type Phase2FixtureOptions,
} from "./phase2-checkout-payment-fixture.js";

const AES_KEY = Buffer.alloc(32, 7).toString("base64");
const STORE_DOMAIN = "phase2-fest.myshopify.com";
const CUSTOMER_GID = "gid://shopify/Customer/700";

type InspectedShopifyCart = NonNullable<
	Awaited<ReturnType<NonNullable<ClassCheckoutStorefrontPort["inspectCart"]>>>
>;

const mapOrderLines = (intent: CheckoutIntentRecord) =>
	(intent.lines ?? []).map((line) => ({
		intentLineId: line.id,
		variantGid: line.shopifyVariantGid,
		quantity: 1,
	}));

function buildCartForIntent(
	intent: CheckoutIntentRecord,
): InspectedShopifyCart {
	return {
		correlationId: intent.correlationId,
		customerGid: CUSTOMER_GID,
		lines: mapOrderLines(intent),
		estimatedTotal: {
			amount: intent.amount,
			currencyCode: intent.currencyCode,
		},
	};
}

function buildPendingOrder(
	intent: CheckoutIntentRecord,
	opts: {
		orderGid: string;
		financialStatus: string;
		fullyPaid: boolean;
		received: string;
		outstanding: string;
	},
): PendingCheckoutOrder {
	const cc = intent.currencyCode;
	return {
		id: opts.orderGid,
		customerGid: CUSTOMER_GID,
		correlationId: intent.correlationId,
		financialStatus: opts.financialStatus,
		fullyPaid: opts.fullyPaid,
		cancelledAtIso: null,
		received: { amount: opts.received, currencyCode: cc },
		outstanding: { amount: opts.outstanding, currencyCode: cc },
		refunded: { amount: "0.00", currencyCode: cc },
		lines: mapOrderLines(intent),
	};
}

async function createRecoveryHarness(options: Phase2FixtureOptions = {}) {
	let currentNow = options.now ?? new Date("2026-06-01T12:00:00.000Z");
	const base = await createPhase2Fixture({ ...options, now: currentNow });
	const setNow = (next: Date) => {
		currentNow = next;
		base.setNow(next);
	};

	let inspectedCart: InspectedShopifyCart | null = null;
	let pendingOrders: PendingCheckoutOrder[] = [];
	let orderReaderError: Error | null = null;

	const inspectCart = mock(async () => inspectedCart);
	const resumeCheckout = mock(async () => ({
		checkoutUrl: `https://${STORE_DOMAIN}/checkouts/same-cart`,
	}));
	const createCartGuard = mock(async () => {
		throw new Error("Unexpected replacement cart creation");
	});
	const listCustomerOrders = mock(async () => {
		if (orderReaderError) throw orderReaderError;
		return { orders: structuredClone(pendingOrders), complete: true };
	});

	const pendingService = new PendingClassCheckoutService({
		checkout: base.checkout,
		organizations: base.organizations,
		catalog: base.organizations,
		customers: base.customers,
		storefront: {
			inspectCart,
			checkout: resumeCheckout,
			createCart: createCartGuard,
		},
		orders: { listCustomerOrders },
		now: () => currentNow,
	} as unknown as PendingClassCheckoutServiceDeps);

	const paidOrdersMap = new Map<string, ShopifyPaidOrder>();
	const paidOrdersReader: ShopifyPaidOrderReader = {
		readPaidOrderByGid: async (_ctx, gid) => ({
			value: paidOrdersMap.get(gid) ?? null,
		}),
		listPaidOrdersSince: async () => ({ value: [] }),
		readOrderCustomerProfileByGid: async () => ({ value: null }),
	};
	const keyring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: AES_KEY }),
		"test",
	);
	if (!keyring) throw new Error("Failed to initialize test keyring.");

	const ProjectionCtor = ShopifyOrderProjectionService as unknown as new (
		...args: unknown[]
	) => ShopifyOrderProjectionService;
	const projectionService = new ProjectionCtor(
		base.organizations,
		base.checkout,
		base.commerce,
		paidOrdersReader,
		keyring,
		base.customers,
		() => currentNow,
		base.registrations,
	);

	async function deliverOrder(params: {
		intent: CheckoutIntentRecord;
		orderGid: string;
		webhookId: string;
		fullyPaid: boolean;
		fullyPaidAtIso?: string | null;
		paidAmount?: string;
	}) {
		const suffix = params.orderGid.split("/").pop();
		const order: ShopifyPaidOrder = {
			id: params.orderGid,
			customerGid: CUSTOMER_GID,
			customerEmail: "parent@example.test",
			fullyPaid: params.fullyPaid,
			fullyPaidAtIso: params.fullyPaid
				? (params.fullyPaidAtIso ?? currentNow.toISOString())
				: undefined,
			currencyCode: params.intent.currencyCode,
			customAttributes: [
				{
					key: "festival_checkout_intent_id",
					value: params.intent.correlationId,
				},
			],
			lineItems: (params.intent.lines ?? []).map((line, i) => ({
				id: `gid://shopify/LineItem/${suffix}-${i}`,
				productGid: line.shopifyProductGid,
				variantGid: line.shopifyVariantGid,
				quantity: 1,
				paidAmount: params.paidAmount ?? line.amount,
				paidCurrencyCode: line.currencyCode,
				customAttributes: [
					{ key: "festival_checkout_intent_line_id", value: line.id },
				],
			})),
		};
		paidOrdersMap.set(order.id, order);
		const recorded = await base.commerce.recordDelivery({
			organizationId: base.organization.id,
			shopDomain: STORE_DOMAIN,
			webhookId: params.webhookId,
			topic: "orders/paid",
			apiVersion: "2026-07",
			shopifyOrderGid: order.id,
			payloadSha256: "b".repeat(64),
			receivedAtIso: currentNow.toISOString(),
		});
		if (recorded.kind !== "accepted")
			throw new Error(`Unexpected: ${recorded.kind}`);
		return projectionService.processDelivery(recorded.delivery.id);
	}

	async function expectMutationsBlocked(registrationId: string) {
		const orgId = base.organization.id;
		await expect(
			base.registrationService.withdraw({
				organizationId: orgId,
				registrationId,
				actor: base.parentActor,
			}),
		).rejects.toMatchObject({ status: 409 });
		await expect(
			base.registrationService.reverseOffer({
				organizationId: orgId,
				registrationId,
				actor: base.adminActor,
			}),
		).rejects.toMatchObject({ status: 409 });
	}

	async function getSingleCandidate() {
		const listed = await base.checkout.listPendingClassCheckouts(
			base.organization.id,
			base.customer.id,
		);
		expect(listed.candidates).toHaveLength(1);
		const candidate = listed.candidates[0];
		if (!candidate) {
			throw new Error("Expected a single pending checkout candidate.");
		}
		return candidate;
	}

	async function startPromotedCheckout(displayName: string, price = "50.00") {
		const cls = await base.addClass({ displayName, capacity: 1, price });
		await base.fillClassCapacity(cls, 1);
		const promoted = await base.createPromotedReg(cls);
		const { intent } = await base.startAndGetIntent([
			base.makeLine(cls, { classRegistrationId: promoted.registration.id }),
		]);
		return { cls, promoted, intent };
	}

	const regState = async (id: string) =>
		(await base.registrationService.findById(base.organization.id, id))?.state;

	return {
		...base,
		owner: {
			organizationId: base.organization.id,
			customerId: base.customer.id,
		},
		setNow,
		pendingService,
		createCartGuard,
		deliverOrder,
		expectMutationsBlocked,
		getSingleCandidate,
		startPromotedCheckout,
		regState,
		setInspectedCart: (cart: InspectedShopifyCart | null) => {
			inspectedCart = cart;
		},
		setPendingOrders: (orders: PendingCheckoutOrder[]) => {
			pendingOrders = orders;
			orderReaderError = null;
		},
		setOrderReaderError: (error: Error | null) => {
			orderReaderError = error;
		},
	};
}

describe("Phase 2: Same-cart recovery & unresolved checkout protection (Issue #410)", () => {
	describe("1. Promoted available_for_registration resume after login/reload", () => {
		it("resumes same original checkout identity for owner, rejects other customer, and blocks mutations", async () => {
			const h = await createRecoveryHarness();
			const { promoted, intent } = await h.startPromotedCheckout(
				"Promoted Recovery Class",
			);
			h.setInspectedCart(buildCartForIntent(intent));

			const before = await h.getSingleCandidate();
			expect(before.intent.cartReference).toBeTruthy();
			expect(before.cart?.shopifyCartId).toBeTruthy();
			expect(before.execution?.shopifyCartId).toBe(before.cart?.shopifyCartId);
			expect(before.execution?.generation).toBe(1);

			if (!before.execution) {
				throw new Error("Expected execution on pending candidate.");
			}
			const recoveryReference = before.execution.recoveryReference;

			expect(await h.pendingService.getPending(h.owner)).toMatchObject({
				state: "ready",
				resumeAllowed: true,
				recoveryReference,
			});
			const resumed = await h.pendingService.resume({
				...h.owner,
				recoveryReference,
			});
			expect(resumed.checkoutUrl).toBe(
				`https://${STORE_DOMAIN}/checkouts/same-cart`,
			);

			const after = await h.getSingleCandidate();
			expect(after.intent.id).toBe(before.intent.id);
			expect(after.intent.cartReference).toBe(before.intent.cartReference);
			expect(after.intent.idempotencyKey).toBe(before.intent.idempotencyKey);
			expect(after.execution?.generation).toBe(1);
			expect(after.cart?.shopifyCartId).toBe(before.cart?.shopifyCartId);
			expect(after.execution?.shopifyCartId).toBe(
				before.execution.shopifyCartId,
			);
			expect(h.createCartGuard).not.toHaveBeenCalled();

			const otherOwner = {
				organizationId: h.organization.id,
				customerId: "other-999",
			};
			expect(await h.pendingService.getPending(otherOwner)).toBeNull();
			await expect(
				h.pendingService.resume({
					...otherOwner,
					recoveryReference,
				}),
			).rejects.toMatchObject({ status: 404 });
			await h.expectMutationsBlocked(promoted.registration.id);
		});
	});

	describe("2. Unresolved state preservation on local expiry, missing evidence, and provider failure", () => {
		it("preserves unresolved state and keeps mutation blockers active after local intent expiry", async () => {
			const h = await createRecoveryHarness();
			const { promoted, intent } =
				await h.startPromotedCheckout("Expired Unresolved");
			h.setInspectedCart(buildCartForIntent(intent));
			h.setNow(new Date(Date.parse(intent.expiresAtIso) + 60_000));

			const pending = await h.pendingService.getPending(h.owner);
			expect(pending).not.toBeNull();
			expect(pending?.resumeAllowed).toBe(false);
			expect(h.createCartGuard).not.toHaveBeenCalled();

			const candidate = await h.getSingleCandidate();
			expect(candidate.intent.id).toBe(intent.id);
			expect(candidate.intent.cartReference).not.toBeNull();
			expect(await h.regState(promoted.registration.id)).toBe(
				"available_for_registration",
			);
			await h.expectMutationsBlocked(promoted.registration.id);
		});

		it("fails closed on Shopify provider failure without clearing intent or releasing blockers", async () => {
			const h = await createRecoveryHarness();
			const { promoted, intent } =
				await h.startPromotedCheckout("Provider Failure");
			h.setOrderReaderError(new Error("Shopify Admin API 503"));

			expect(await h.pendingService.getPending(h.owner)).toMatchObject({
				state: "needs_review",
				resumeAllowed: false,
			});
			expect(h.createCartGuard).not.toHaveBeenCalled();
			expect((await h.getSingleCandidate()).intent.id).toBe(intent.id);
			expect(await h.regState(promoted.registration.id)).toBe(
				"available_for_registration",
			);
			await h.expectMutationsBlocked(promoted.registration.id);
		});

		it("preserves unresolved state when Shopify cart evidence is missing with no orders", async () => {
			const h = await createRecoveryHarness();
			const { promoted, intent } = await h.startPromotedCheckout(
				"Missing Cart Evidence",
			);
			h.setInspectedCart(null);
			h.setPendingOrders([]);

			const pending = await h.pendingService.getPending(h.owner);
			expect(pending).not.toBeNull();
			expect(pending?.resumeAllowed).toBe(false);
			expect(h.createCartGuard).not.toHaveBeenCalled();
			expect((await h.getSingleCandidate()).intent.id).toBe(intent.id);
			expect(await h.regState(promoted.registration.id)).toBe(
				"available_for_registration",
			);
			await h.expectMutationsBlocked(promoted.registration.id);
		});
	});

	describe("3. Pending/uncertain evidence and partial-to-full payment on original order", () => {
		it("handles PENDING -> PARTIALLY_PAID -> PAID on original order with exactly-once confirmation", async () => {
			const h = await createRecoveryHarness();
			const { promoted, intent } = await h.startPromotedCheckout(
				"Partial To Full Class",
				"100.00",
			);
			const orderGid = "gid://shopify/Order/41001";

			for (const financialStatus of ["PENDING", "AUTHORIZED"] as const) {
				h.setPendingOrders([
					buildPendingOrder(intent, {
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
			const pendingRes = await h.deliverOrder({
				intent,
				orderGid,
				webhookId: "wh-pending-1",
				fullyPaid: false,
				paidAmount: "0.00",
			});
			expect(pendingRes).toBe("failed");
			expect(await h.regState(promoted.registration.id)).toBe(
				"available_for_registration",
			);
			await h.expectMutationsBlocked(promoted.registration.id);

			h.setPendingOrders([
				buildPendingOrder(intent, {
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
			const partialRes = await h.deliverOrder({
				intent,
				orderGid,
				webhookId: "wh-partial-1",
				fullyPaid: false,
				paidAmount: "40.00",
			});
			expect(partialRes).toBe("failed");
			const unresolved = await h.commerce.listUnresolvedDecisions(
				h.organization.id,
			);
			expect(
				unresolved.find((d) => d.shopifyOrderGid === orderGid)?.status,
			).toBe("pending_validation");
			expect(await h.regState(promoted.registration.id)).toBe(
				"available_for_registration",
			);
			await h.expectMutationsBlocked(promoted.registration.id);

			h.setPendingOrders([
				buildPendingOrder(intent, {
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
			const paidRes = await h.deliverOrder({
				intent,
				orderGid,
				webhookId: "wh-paid-1",
				fullyPaid: true,
				paidAmount: "100.00",
			});
			expect(paidRes).toBe("processed");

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
				webhookId: "wh-paid-replay-2",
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
		});
	});

	describe("4. Post-close deadline continuation", () => {
		it("resumes pre-close checkout after general close, blocks new ordinary checkout, and enforces intent deadline", async () => {
			const windowOpts: Phase2FixtureOptions = {
				now: new Date("2026-06-15T17:45:00.000Z"),
				registrationOpensAt: "2026-05-01T00:00:00.000Z",
				registrationClosesAt: "2026-06-15T18:00:00.000Z",
			};
			const h1 = await createRecoveryHarness(windowOpts);
			const cls1 = await h1.addClass({
				displayName: "Pre-Close Valid",
				capacity: 5,
			});
			const { intent: intent1 } = await h1.startAndGetIntent([
				h1.makeLine(cls1),
			]);
			h1.setInspectedCart(buildCartForIntent(intent1));
			const before = await h1.getSingleCandidate();

			h1.setNow(new Date("2026-06-15T18:05:00.000Z"));
			expect(Date.parse(intent1.expiresAtIso)).toBeGreaterThan(
				Date.parse("2026-06-15T18:05:00.000Z"),
			);
			expect(await h1.pendingService.getPending(h1.owner)).toMatchObject({
				state: "ready",
				resumeAllowed: true,
			});
			if (!before.execution) {
				throw new Error("Expected execution on pre-close candidate.");
			}
			const resumed = await h1.pendingService.resume({
				...h1.owner,
				recoveryReference: before.execution.recoveryReference,
			});
			expect(resumed.checkoutUrl).toBe(
				`https://${STORE_DOMAIN}/checkouts/same-cart`,
			);
			const after = await h1.getSingleCandidate();
			expect(after.intent.id).toBe(before.intent.id);
			expect(after.execution?.generation).toBe(1);

			const okRes = await h1.deliverOrder({
				intent: intent1,
				orderGid: "gid://shopify/Order/41010",
				webhookId: "wh-postclose-ok",
				fullyPaid: true,
				fullyPaidAtIso: "2026-06-15T18:06:00.000Z",
			});
			expect(okRes).toBe("processed");
			const regs1 = await h1.registrationService.listByClass(
				h1.organization.id,
				cls1.id,
			);
			expect(regs1).toHaveLength(1);
			expect(regs1[0]?.state).toBe("registered");

			const otherCls = await h1.addClass({
				displayName: "Post-Close Ordinary",
				capacity: 5,
			});
			await expect(
				h1.startCheckout([h1.makeLine(otherCls)]),
			).rejects.toMatchObject({
				code: "registration_closed",
			});

			const h2 = await createRecoveryHarness(windowOpts);
			const cls2 = await h2.addClass({
				displayName: "Pre-Close Expired",
				capacity: 5,
			});
			const { intent: intent2 } = await h2.startAndGetIntent([
				h2.makeLine(cls2),
			]);
			const lateAt = new Date(Date.parse(intent2.expiresAtIso) + 60_000);
			h2.setNow(lateAt);

			const lateOrderGid = "gid://shopify/Order/41011";
			const lateRes = await h2.deliverOrder({
				intent: intent2,
				orderGid: lateOrderGid,
				webhookId: "wh-postclose-late",
				fullyPaid: true,
				fullyPaidAtIso: lateAt.toISOString(),
			});
			expect(lateRes).toBe("processed");
			expect(await h2.getDecision(lateOrderGid)).toMatchObject({
				status: "needs_review",
				reasonCode: "intent_expired",
			});
			expect(
				await h2.registrationService.listByClass(h2.organization.id, cls2.id),
			).toHaveLength(0);
		});
	});
});
