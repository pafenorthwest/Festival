import { describe, expect, it, spyOn } from "bun:test";
import type { ClassRegistrationSnapshot } from "@festival/common";
import {
	CLASS_CHECKOUT_LINE_IDENTITY_PROTOCOL,
	InMemoryCheckoutRepository,
} from "../src/checkout/checkout-repository.js";
import {
	InMemoryMembershipCommerceRepository,
	PaidLineConflictError,
} from "../src/commerce/membership-commerce-repository.js";
import { ShopifyOrderProjectionService } from "../src/commerce/shopify-order-projection-service.js";
import { InMemoryCustomerAccountRepository } from "../src/customer/in-memory-customer-account-repository.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { ShopifySecretKeyring } from "../src/shopify/encryption.js";
import { ShopifyAdminApiError } from "../src/shopify/errors.js";
import type {
	ShopifyOrderCustomerProfile,
	ShopifyPaidOrder,
	ShopifyPaidOrderReader,
} from "../src/shopify/types.js";

const NOW = new Date("2026-09-21T18:00:00.000Z");
const AES_KEY = Buffer.alloc(32, 7).toString("base64");
const SINGLE_INTENT_LINE_ID = "11111111-1111-4111-8111-111111111111";

class Orders implements ShopifyPaidOrderReader {
	readonly reads: string[] = [];
	readonly listed: ShopifyPaidOrder[] = [];
	readonly values = new Map<string, ShopifyPaidOrder>();
	profile: ShopifyOrderCustomerProfile | null = null;
	profileReads = 0;
	profileFailure = false;
	readFailure: Error | undefined;

	async readPaidOrderByGid(_context: unknown, orderGid: string) {
		this.reads.push(orderGid);
		if (this.readFailure) throw this.readFailure;
		return { value: this.values.get(orderGid) ?? null };
	}

	async listPaidOrdersSince(_context: unknown, _sinceIso: string) {
		return { value: [...this.listed] };
	}

	async readOrderCustomerProfileByGid(_context: unknown, _orderGid: string) {
		this.profileReads += 1;
		if (this.profileFailure) throw new Error("Shopify profile read failed.");
		return { value: this.profile };
	}
}

function keyring() {
	const value = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: AES_KEY }),
		"test",
	);
	if (!value) throw new Error("Expected a keyring.");
	return value;
}

async function fixture(
	expiresAtIso = "2030-01-01T00:00:00.000Z",
	options: {
		now?: Date;
		nowFn?: () => Date;
		price?: string;
		currencyCode?: string;
		shopifyCustomerGid?: string;
		shopifyProductGid?: string;
		shopifyVariantGid?: string;
		staffAccessConsent?: boolean;
	} = {},
) {
	const now = options.now ?? NOW;
	const clock = options.nowFn ?? (() => now);
	const organizations = new InMemoryOrganizationRepository();
	const organization = await organizations.createOrganization({
		name: "Seattle Music Festival",
		slug: "seattle-fest",
	});
	await organizations.updateOrganizationTimezone(
		organization.id,
		"America/Los_Angeles",
	);
	const secrets = keyring();
	await organizations.upsertShopifyIntegration({
		organizationId: organization.id,
		storeDomain: "seattle-fest.myshopify.com",
		clientId: "app-client",
		encryptedClientSecret: secrets.encrypt("app-secret", {
			organizationId: organization.id,
			purpose: "shopify-client-secret",
		}),
	});
	await organizations.updateShopifyVerification({
		organizationId: organization.id,
		verificationStatus: "ok",
		verifiedAtIso: now.toISOString(),
		lastTestedAtIso: now.toISOString(),
		verifiedShopGid: "gid://shopify/Shop/10",
		verifiedShopDomain: "seattle-fest.myshopify.com",
		grantedScopes: ["read_orders"],
		capabilities: {
			read_products: "missing",
			write_products: "missing",
			write_inventory: "missing",
			read_orders: "granted",
			write_orders: "disabled",
		},
	});

	const division = await organizations.createDivision({
		organizationId: organization.id,
		displayName: "Strings",
		normalizedName: "strings",
	});

	const festival = await organizations.createFestival({
		id: "fest-2026",
		organizationId: organization.id,
		code: "SEAFEST2026",
		shortName: "SeaFest '26",
		name: "Seattle Spring Festival 2026",
		startDate: "2026-05-01",
		endDate: "2026-05-10",
	});
	await organizations.setPrimaryFestival(organization.id, festival.id);

	const subtype = await organizations.createRegistrationCatalogValue({
		organizationId: organization.id,
		kind: "class_subtype",
		displayName: "Solo Performance",
		normalizedName: "solo-performance",
	});

	const classConfig = await organizations.createFestivalClassConfiguration({
		organizationId: organization.id,
		festivalId: festival.id,
		displayName: "Violin Solo - Advanced",
		classSubtypeId: subtype.id,
		divisionId: division.id,
		minimumAge: 8,
		maximumAge: 18,
		price: options.price ?? "50.00",
		maximumPerformancePieces: 2,
		performanceMinutes: 15,
		capacity: 25,
		isActive: true,
		shopifyProductGid: options.shopifyProductGid ?? "gid://shopify/Product/100",
		shopifyVariantGid:
			options.shopifyVariantGid ?? "gid://shopify/ProductVariant/200",
	});

	const customers = new InMemoryCustomerAccountRepository();
	const { customer } = await customers.createCustomerSession({
		sessionId: "parent-session",
		organizationId: organization.id,
		shopifyCustomerGid:
			options.shopifyCustomerGid ?? "gid://shopify/Customer/500",
		encryptedTokens: "opaque",
		csrfToken: "csrf",
		integrationVersion: 1,
		createdAtIso: now.toISOString(),
		lastSeenAtIso: now.toISOString(),
		expiresAtIso: "2030-01-01T00:00:00.000Z",
	});

	const child = await customers.createChild({
		organizationId: organization.id,
		parentCustomerId: customer.id,
		displayName: "Alice Violinist",
	});

	await customers.createChildAgeSnapshot({
		organizationId: organization.id,
		childId: child.id,
		age: 12,
		createdAtIso: now.toISOString(),
		validUntilIso: "2026-12-31T00:00:00.000Z",
	});

	const checkout = new InMemoryCheckoutRepository();
	const created = await checkout.createIntent({
		organizationId: organization.id,
		customerId: customer.id,
		sessionId: "parent-session",
		idempotencyKey: "class-checkout-idempotency",
		intentType: "class_entry",
		festivalClassId: classConfig.id,
		childId: child.id,
		shopifyProductGid: classConfig.shopifyProductGid,
		shopifyVariantGid: classConfig.shopifyVariantGid,
		staffAccessConsent: options.staffAccessConsent ?? false,
		amount: classConfig.price,
		currencyCode: options.currencyCode ?? "USD",
		expiresAtIso,
		lines: [
			{
				id: SINGLE_INTENT_LINE_ID,
				lineType: "class_entry",
				lineIndex: 0,
				festivalClassId: classConfig.id,
				childId: child.id,
				shopifyProductGid: classConfig.shopifyProductGid,
				shopifyVariantGid: classConfig.shopifyVariantGid,
				amount: classConfig.price,
				currencyCode: options.currencyCode ?? "USD",
			},
		],
	});
	if (created.kind !== "created") {
		throw new Error("Expected checkout intent to be created.");
	}

	const commerce = new InMemoryMembershipCommerceRepository(
		organizations,
		checkout,
		clock,
	);
	const orders = new Orders();
	const service = new ShopifyOrderProjectionService(
		organizations,
		checkout,
		commerce,
		orders,
		secrets,
		customers,
		clock,
	);

	return {
		organizations,
		organization,
		division,
		festival,
		classConfig,
		customers,
		customer,
		child,
		checkout,
		intent: created.intent,
		commerce,
		orders,
		service,
	};
}

function paidClassOrder(
	correlationId: string,
	options: {
		orderGid?: string;
		orderLineGid?: string;
		productGid?: string;
		variantGid?: string;
		customerGid?: string;
		paidAmount?: string;
		paidCurrencyCode?: string;
		fullyPaid?: boolean;
		fullyPaidAtIso?: string;
		intentLineId?: string;
		lineCustomAttributes?: ShopifyPaidOrder["lineItems"][number]["customAttributes"];
	} = {},
): ShopifyPaidOrder {
	return {
		id: options.orderGid ?? "gid://shopify/Order/1000",
		customerGid: options.customerGid ?? "gid://shopify/Customer/500",
		customerEmail: "parent@example.test",
		fullyPaid: options.fullyPaid ?? true,
		fullyPaidAtIso: options.fullyPaidAtIso ?? "2026-09-21T17:30:00.000Z",
		currencyCode: options.paidCurrencyCode ?? "USD",
		customAttributes: [
			{ key: "festival_checkout_intent_id", value: correlationId },
		],
		lineItems: [
			{
				id: options.orderLineGid ?? "gid://shopify/LineItem/2000",
				productGid: options.productGid ?? "gid://shopify/Product/100",
				variantGid: options.variantGid ?? "gid://shopify/ProductVariant/200",
				quantity: 1,
				paidAmount: options.paidAmount ?? "50.00",
				paidCurrencyCode: options.paidCurrencyCode ?? "USD",
				customAttributes: options.lineCustomAttributes ?? [
					{
						key: "festival_checkout_intent_line_id",
						value: options.intentLineId ?? SINGLE_INTENT_LINE_ID,
					},
				],
			},
		],
	};
}

async function delivery(
	commerce: InMemoryMembershipCommerceRepository,
	organizationId: string,
	webhookId: string,
	orderGid = "gid://shopify/Order/1000",
	receivedAtIso = NOW.toISOString(),
) {
	const recorded = await commerce.recordDelivery({
		organizationId,
		shopDomain: "seattle-fest.myshopify.com",
		webhookId,
		topic: "orders/paid",
		apiVersion: "2026-07",
		shopifyOrderGid: orderGid,
		payloadSha256: "b".repeat(64),
		receivedAtIso,
	});
	if (recorded.kind !== "accepted") {
		throw new Error("Expected delivery to be accepted.");
	}
	return recorded.delivery;
}

describe("Class Order Projection and Entitlements", () => {
	it("retains unknown-creation evidence and sends late payment to review without granting admission", async () => {
		const f = await fixture();
		await f.checkout.classExecutions.prepare({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			intentId: f.intent.id,
			fingerprint: "snapshot",
			requestSnapshot: { selections: [] },
		});
		const worker = await f.checkout.classExecutions.claim({
			organizationId: f.organization.id,
			intentId: f.intent.id,
			owner: "worker",
		});
		if (!worker) throw new Error("Expected execution lease.");
		const claim = {
			organizationId: f.organization.id,
			intentId: f.intent.id,
			owner: "worker",
			generation: worker.generation,
		};
		await f.checkout.classExecutions.transition({
			claim,
			checkpoint: "create_dispatched",
		});
		await f.checkout.classExecutions.recordRecoveryRequired({
			claim,
			reason: "checkout_creation_unknown",
		});
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"unknown-creation-paid",
		);
		expect(await f.service.processDelivery(received.id)).toBe("processed");
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(0);
		expect(
			(
				await f.commerce.listCustomerDecisions(f.organization.id, f.customer.id)
			)[0].status,
		).toBe("needs_review");
		const recorded = await f.checkout.classExecutions.get(
			f.organization.id,
			f.intent.id,
		);
		expect(recorded).toMatchObject({
			state: "recovery_required",
			leaseOwner: null,
			leaseExpiresAtIso: null,
		});
		expect(
			(
				await f.checkout.classExecutions.events(f.organization.id, f.intent.id)
			).some(
				(event) =>
					event.eventType === "paid_order_observed" &&
					event.evidence.shopifyOrderGid === order.id,
			),
		).toBe(true);
		expect(
			await f.checkout.classExecutions.transition({
				claim,
				state: "completed",
			}),
		).toBe(false);
	});

	it("keeps abandoned-unknown evidence terminal when a late paid order arrives", async () => {
		const f = await fixture();
		await f.checkout.classExecutions.prepare({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			intentId: f.intent.id,
			fingerprint: "snapshot",
			requestSnapshot: {},
		});
		const worker = await f.checkout.classExecutions.claim({
			organizationId: f.organization.id,
			intentId: f.intent.id,
			owner: "worker",
		});
		if (!worker) throw new Error("Expected execution lease.");
		const claim = {
			organizationId: f.organization.id,
			intentId: f.intent.id,
			owner: "worker",
			generation: worker.generation,
		};
		await f.checkout.classExecutions.transition({
			claim,
			checkpoint: "create_dispatched",
		});
		await f.checkout.classExecutions.recordRecoveryRequired({
			claim,
			reason: "checkout_creation_unknown",
		});
		const abandoned = await f.checkout.classExecutions.resolve({
			organizationId: f.organization.id,
			intentId: f.intent.id,
			expectedGeneration: worker.generation,
			actorId: "admin",
			reason: "Reviewed uncertainty",
			action: "abandon",
		});
		expect(abandoned?.state).toBe("rejected");
		f.orders.profile = { name: "Checkout Name" };
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"abandoned-creation-paid",
		);
		await f.service.processDelivery(received.id);
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(0);
		expect(
			(
				await f.commerce.listCustomerDecisions(f.organization.id, f.customer.id)
			)[0].status,
		).toBe("needs_review");
		expect(
			(await f.checkout.classExecutions.get(f.organization.id, f.intent.id))
				?.state,
		).toBe("rejected");
		// Finalization can downgrade an order to needs_review; projection skips
		// importing checkout contact details when the order is not confirmed.
		expect(
			await f.customers.getCustomer(f.organization.id, f.customer.id),
		).not.toMatchObject({ name: { value: "Checkout Name" } });
	});

	it("fences a live checkout worker when admitted payment completes", async () => {
		const f = await fixture();
		await f.checkout.classExecutions.prepare({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			intentId: f.intent.id,
			fingerprint: "snapshot",
			requestSnapshot: {},
		});
		const worker = await f.checkout.classExecutions.claim({
			organizationId: f.organization.id,
			intentId: f.intent.id,
			owner: "worker",
		});
		if (!worker) throw new Error("Expected execution lease.");
		const claim = {
			organizationId: f.organization.id,
			intentId: f.intent.id,
			owner: "worker",
			generation: worker.generation,
		};
		await f.checkout.attachCart({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			sessionId: f.intent.sessionId,
			intentId: f.intent.id,
			shopifyCartId: "gid://shopify/Cart/admitted",
			integrationVersion: 1,
			expiresAtIso: f.intent.expiresAtIso,
		});
		await f.checkout.classExecutions.transition({
			claim,
			checkpoint: "attached",
			shopifyCartId: "gid://shopify/Cart/admitted",
		});
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"admitted-creation-paid",
		);
		await f.service.processDelivery(received.id);
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(1);
		expect(
			await f.checkout.classExecutions.get(f.organization.id, f.intent.id),
		).toMatchObject({
			state: "completed",
			leaseOwner: null,
			leaseExpiresAtIso: null,
		});
		expect(
			await f.checkout.classExecutions.transition({
				claim,
				state: "retryable",
			}),
		).toBe(false);
	});

	it("links the original selection to the verified paid line and preserves it through edits, replay and reconciliation", async () => {
		const f = await fixture();
		const original: ClassRegistrationSnapshot = {
			version: 1,
			capturedAtIso: NOW.toISOString(),
			class: {
				id: f.classConfig.id,
				festivalId: f.festival.id,
				displayName: f.classConfig.displayName,
				classSubtypeId: f.classConfig.classSubtypeId,
				classSubtypeName: "Solo Performance",
				minimumAge: 8,
				maximumAge: 18,
				price: "50.00",
				currencyCode: "USD",
				maximumPerformancePieces: 2,
				performanceMinutes: 15,
				capacity: 25,
			},
			division: { id: f.division.id, name: f.division.displayName },
			instrument: { id: "violin", name: "Violin" },
			teacher: {
				customerId: "teacher",
				membershipId: "teacher-membership",
				name: "Original Teacher",
			},
			accompanist: {
				customerId: "accompanist",
				membershipId: "accompanist-membership",
				name: "Original Accompanist",
			},
			repertoire: [
				{
					title: "Original piece",
					composer: "Composer",
					movement: "Variation I",
					durationSeconds: 120,
				},
			],
		};
		await f.checkout.insertRegistrationMetadata({
			id: "snapshot-metadata",
			organizationId: f.organization.id,
			festivalId: f.festival.id,
			checkoutIntentId: f.intent.id,
			checkoutIntentLineId: SINGLE_INTENT_LINE_ID,
			teacherMembershipId: original.teacher.membershipId,
			accompanistMembershipId: original.accompanist?.membershipId ?? null,
			repertoireJson: original.repertoire,
			registrationSnapshot: original,
		});
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"snapshot-paid-first",
		);
		expect(await f.service.processDelivery(received.id)).toBe("processed");
		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(1);
		expect(entitlements[0]).toMatchObject({
			parentCustomerId: f.customer.id,
			childId: f.child.id,
			checkoutIntentLineId: SINGLE_INTENT_LINE_ID,
			shopifyOrderLineGid: order.lineItems[0].id,
			status: "confirmed",
		});
		expect(
			(
				await f.checkout.getRegistrationMetadataByEntitlementId(
					f.organization.id,
					entitlements[0].id,
				)
			)?.registrationSnapshot,
		).toEqual(original);
		await f.organizations.updateFestivalClassConfiguration({
			id: f.classConfig.id,
			organizationId: f.organization.id,
			festivalId: f.festival.id,
			displayName: "Changed class",
			capacity: 100,
		});
		f.organizations.setCustomerName("teacher", "Changed Teacher");
		await f.checkout.updateRegistrationMetadata(
			"snapshot-metadata",
			f.organization.id,
			{
				pieces: [
					{ title: "Replacement", composer: "Other", durationSeconds: 90 },
				],
				accompanistMembershipId: null,
			},
		);
		const replay = await delivery(
			f.commerce,
			f.organization.id,
			"snapshot-paid-replay",
		);
		expect(await f.service.processDelivery(replay.id)).toBe("skipped");
		f.orders.listed.push(order);
		await f.service.reconcile(f.organization.id);
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(1);
		const metadata = await f.checkout.getRegistrationMetadataByEntitlementId(
			f.organization.id,
			entitlements[0].id,
		);
		expect(metadata?.registrationSnapshot).toEqual(original);
		expect(metadata?.repertoireJson[0].title).toBe("Replacement");
		expect(metadata?.accompanistMembershipId).toBeNull();
	});

	it("successfully projects a Shopify orders/paid webhook creating a confirmed ClassEntitlement", async () => {
		const f = await fixture();
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-001",
		);

		const result = await f.service.processDelivery(received.id);
		expect(result).toBe("processed");

		// Verify intent is marked as approved
		const intent = await f.checkout.findIntentByCorrelation(
			f.organization.id,
			f.intent.correlationId,
		);
		expect(intent?.status).toBe("approved");

		// Verify ClassEntitlement created
		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(1);
		expect(entitlements[0]).toMatchObject({
			organizationId: f.organization.id,
			festivalId: f.festival.id,
			festivalClassId: f.classConfig.id,
			parentCustomerId: f.customer.id,
			childId: f.child.id,
			checkoutIntentId: f.intent.id,
			checkoutIntentLineId: SINGLE_INTENT_LINE_ID,
			shopifyOrderGid: order.id,
			shopifyOrderLineGid: "gid://shopify/LineItem/2000",
			paidAmountCents: 5000,
			paidCurrencyCode: "USD",
			status: "confirmed",
		});

		// Verify finder methods on commerce repo
		const byLine = await f.commerce.findClassEntitlementByOrderLine(
			f.organization.id,
			"gid://shopify/LineItem/2000",
		);
		expect(byLine).not.toBeNull();
		expect(byLine?.id).toBe(entitlements[0].id);

		const byIntent = await f.commerce.findClassEntitlementByIntentId(
			f.organization.id,
			f.intent.id,
		);
		expect(byIntent).not.toBeNull();
		expect(byIntent?.id).toBe(entitlements[0].id);

		const byId = await f.commerce.getClassEntitlement(
			f.organization.id,
			entitlements[0].id,
		);
		expect(byId).not.toBeNull();
		expect(byId?.id).toBe(entitlements[0].id);

		// Verify status update
		const updated = await f.commerce.updateClassEntitlementStatus(
			f.organization.id,
			entitlements[0].id,
			"waitlisted",
		);
		expect(updated?.status).toBe("waitlisted");

		const finalCheck = await f.commerce.getClassEntitlement(
			f.organization.id,
			entitlements[0].id,
		);
		expect(finalCheck?.status).toBe("waitlisted");
	});

	it("does not project a paid order correlated to another tenant's checkout intent", async () => {
		const f = await fixture();
		const foreignOrganization = await f.organizations.createOrganization({
			name: "Other Festival",
			slug: "other-festival",
		});
		// Keep all other identities matching so tenant-scoped correlation is decisive.
		const foreign = await f.checkout.createIntent({
			organizationId: foreignOrganization.id,
			customerId: f.customer.id,
			sessionId: "foreign-parent-session",
			idempotencyKey: "foreign-checkout",
			intentType: "class_entry",
			festivalClassId: f.classConfig.id,
			childId: f.child.id,
			shopifyProductGid: f.classConfig.shopifyProductGid,
			shopifyVariantGid: f.classConfig.shopifyVariantGid,
			amount: "50.00",
			currencyCode: "USD",
			expiresAtIso: "2030-01-01T00:00:00.000Z",
			lines: f.intent.lines,
		});
		if (foreign.kind !== "created") throw new Error("Expected foreign intent.");
		const order = paidClassOrder(foreign.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-cross-tenant-correlation",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");
		expect(
			await f.commerce.recordPendingDecision({
				organizationId: f.organization.id,
				shopifyOrderGid: order.id,
				updatedAtIso: NOW.toISOString(),
			}),
		).toMatchObject({
			status: "needs_review",
			reasonCode: "correlation_invalid",
		});
		for (const organizationId of [f.organization.id, foreignOrganization.id]) {
			expect(
				await f.commerce.listClassEntitlements({ organizationId }),
			).toEqual([]);
		}
		expect(
			await f.checkout.findIntentByCorrelation(
				foreignOrganization.id,
				foreign.intent.correlationId,
			),
		).toMatchObject({ status: "creating" });
	});

	for (const failureStage of ["order_read", "projection"] as const) {
		it(`redacts sensitive ${failureStage} diagnostics and retries without duplicate registrations`, async () => {
			const errorSpy = spyOn(console, "error").mockImplementation(() => {});
			try {
				const f = await fixture();
				const order = paidClassOrder(f.intent.correlationId);
				f.orders.values.set(order.id, order);
				const canaries = [
					"secret-token-canary",
					"private-parent@example.test",
					"private-child-canary",
				];
				const originalFinalize = f.commerce.finalizeDecision.bind(f.commerce);
				if (failureStage === "order_read") {
					f.orders.readFailure = new ShopifyAdminApiError(canaries.join(" "), {
						requestId: `request-id\n${canaries.join(" ")}`,
					});
				} else {
					f.commerce.finalizeDecision = async () => {
						throw new Error(canaries.join(" "));
					};
				}
				const webhookId = `webhook-sensitive-${failureStage}`;
				const received = await delivery(
					f.commerce,
					f.organization.id,
					webhookId,
				);
				expect(await f.service.processDelivery(received.id)).toBe("failed");
				const recorded = await f.commerce.recordDelivery({
					organizationId: f.organization.id,
					shopDomain: "seattle-fest.myshopify.com",
					webhookId,
					topic: "orders/paid",
					apiVersion: "2026-07",
					shopifyOrderGid: order.id,
					payloadSha256: "b".repeat(64),
					receivedAtIso: NOW.toISOString(),
				});
				expect(recorded).toMatchObject({
					kind: "duplicate",
					delivery: {
						status: "failed",
						failureCategory: "upstream",
						failureStage,
						failureCode:
							failureStage === "order_read" ? "shopify_upstream" : "unexpected",
					},
				});
				const decision = await f.commerce.recordPendingDecision({
					organizationId: f.organization.id,
					shopifyOrderGid: order.id,
					updatedAtIso: NOW.toISOString(),
				});
				const persisted = JSON.stringify({ recorded, decision });
				for (const canary of canaries) expect(persisted).not.toContain(canary);
				if (recorded.kind !== "duplicate")
					throw new Error("Expected duplicate.");
				expect(recorded.delivery.shopifyRequestId).toBeUndefined();
				expect(
					await f.commerce.listClassEntitlements({
						organizationId: f.organization.id,
					}),
				).toEqual([]);

				f.orders.readFailure = undefined;
				f.commerce.finalizeDecision = originalFinalize;
				expect(await f.service.processDelivery(received.id)).toBe("processed");
				expect(await f.service.processDelivery(received.id)).toBe("skipped");
				expect(
					await f.commerce.listClassEntitlements({
						organizationId: f.organization.id,
					}),
				).toMatchObject([
					{ status: "confirmed", checkoutIntentId: f.intent.id },
				]);
				expect(errorSpy).toHaveBeenCalledTimes(
					failureStage === "projection" ? 1 : 0,
				);
				const logged = JSON.stringify(errorSpy.mock.calls);
				for (const canary of canaries) expect(logged).not.toContain(canary);
			} finally {
				errorSpy.mockRestore();
			}
		});
	}

	it("records paid-line conflicts as retryable, diagnosable persistence failures", async () => {
		const errorSpy = spyOn(console, "error").mockImplementation(() => {});
		try {
			const f = await fixture();
			const order = paidClassOrder(f.intent.correlationId);
			f.orders.values.set(order.id, order);
			const received = await delivery(
				f.commerce,
				f.organization.id,
				"webhook-paid-line-conflict",
			);
			f.commerce.finalizeDecision = async () => {
				throw new PaidLineConflictError();
			};

			expect(await f.service.processDelivery(received.id)).toBe("failed");
			const replay = await f.commerce.recordDelivery({
				organizationId: f.organization.id,
				shopDomain: "seattle-fest.myshopify.com",
				webhookId: "webhook-paid-line-conflict",
				topic: "orders/paid",
				apiVersion: "2026-07",
				shopifyOrderGid: order.id,
				payloadSha256: "b".repeat(64),
				receivedAtIso: NOW.toISOString(),
			});
			expect(replay).toMatchObject({
				kind: "duplicate",
				delivery: {
					status: "failed",
					failureCategory: "persistence",
					failureStage: "projection",
					failureCode: "paid_line_conflict",
				},
			});
			expect(await f.commerce.claimDelivery(received.id)).not.toBeNull();
			expect(errorSpy).toHaveBeenCalledTimes(1);
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("reconciles a missed paid class order through the same correlation path", async () => {
		const f = await fixture();
		const order = paidClassOrder(f.intent.correlationId, {
			orderGid: "gid://shopify/Order/1001",
			orderLineGid: "gid://shopify/LineItem/2001",
		});
		f.orders.values.set(order.id, order);
		f.orders.listed.push(order);

		expect(await f.service.reconcile(f.organization.id)).toEqual({
			discoveredCount: 1,
			processedCount: 1,
		});
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toEqual([
			expect.objectContaining({
				checkoutIntentLineId: SINGLE_INTENT_LINE_ID,
				shopifyOrderGid: order.id,
				shopifyOrderLineGid: "gid://shopify/LineItem/2001",
			}),
		]);
		expect(f.commerce.reconciliationRuns).toMatchObject([
			{ status: "completed", discoveredCount: 1, processedCount: 1 },
		]);
	});

	it("recovers a later paid registration when an earlier profile import keeps failing", async () => {
		const f = await fixture();
		const firstOrder = paidClassOrder(f.intent.correlationId);
		const sessionId = "second-parent-session";
		const { customer: secondCustomer } =
			await f.customers.createCustomerSession({
				sessionId,
				organizationId: f.organization.id,
				shopifyCustomerGid: "gid://shopify/Customer/501",
				encryptedTokens: "opaque",
				csrfToken: "csrf",
				integrationVersion: 1,
				createdAtIso: NOW.toISOString(),
				lastSeenAtIso: NOW.toISOString(),
				expiresAtIso: f.intent.expiresAtIso,
			});
		const secondChild = await f.customers.createChild({
			organizationId: f.organization.id,
			parentCustomerId: secondCustomer.id,
			displayName: "Bob Violinist",
		});
		const secondLineId = "22222222-2222-4222-8222-222222222222";
		const secondCreated = await f.checkout.createIntent({
			organizationId: f.organization.id,
			customerId: secondCustomer.id,
			sessionId,
			idempotencyKey: "class-checkout-after-profile-error",
			intentType: "class_entry",
			festivalClassId: f.classConfig.id,
			childId: secondChild.id,
			shopifyProductGid: f.classConfig.shopifyProductGid,
			shopifyVariantGid: f.classConfig.shopifyVariantGid,
			amount: f.classConfig.price,
			currencyCode: "USD",
			expiresAtIso: f.intent.expiresAtIso,
			lines: [
				{
					id: secondLineId,
					lineType: "class_entry",
					lineIndex: 0,
					festivalClassId: f.classConfig.id,
					childId: secondChild.id,
					shopifyProductGid: f.classConfig.shopifyProductGid,
					shopifyVariantGid: f.classConfig.shopifyVariantGid,
					amount: f.classConfig.price,
					currencyCode: "USD",
				},
			],
		});
		if (secondCreated.kind !== "created") {
			throw new Error("Expected second checkout intent to be created.");
		}

		const secondOrder = paidClassOrder(secondCreated.intent.correlationId, {
			orderGid: "gid://shopify/Order/1001",
			orderLineGid: "gid://shopify/LineItem/2001",
			customerGid: secondCustomer.shopifyCustomerGid,
			intentLineId: secondLineId,
		});
		f.orders.values.set(firstOrder.id, firstOrder);
		f.orders.values.set(secondOrder.id, secondOrder);
		f.orders.listed.push(secondOrder);
		const profileRead = spyOn(f.orders, "readOrderCustomerProfileByGid");
		profileRead.mockImplementation(async (_context, orderGid) => {
			if (orderGid === firstOrder.id) {
				throw new ShopifyAdminApiError("Access denied for customer phone.");
			}
			return { value: null };
		});

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-persistent-profile-failure",
			firstOrder.id,
		);
		await f.service.processDelivery(received.id);
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toMatchObject([{ shopifyOrderGid: firstOrder.id, status: "confirmed" }]);

		// A profile import failure keeps the delivery processed so reconciliation
		// still discovers and projects subsequent paid orders.
		await f.service.reconcile(f.organization.id).catch(() => undefined);
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toContainEqual(
			expect.objectContaining({
				shopifyOrderGid: secondOrder.id,
				status: "confirmed",
			}),
		);
	});

	it("idempotently processes duplicate webhook deliveries without duplicate entitlements", async () => {
		const f = await fixture();
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);

		const first = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-dup-1",
		);
		expect(await f.service.processDelivery(first.id)).toBe("processed");

		const entitlementsAfterFirst = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlementsAfterFirst).toHaveLength(1);

		// Replay / second delivery
		const replay = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-dup-2",
		);
		const replayResult = await f.service.processDelivery(replay.id);
		expect(replayResult).toBe("skipped");

		const entitlementsAfterReplay = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlementsAfterReplay).toHaveLength(1);
	});

	it("serializes concurrent webhook deliveries for the same class order", async () => {
		const f = await fixture();
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);

		const [left, right] = await Promise.all([
			delivery(f.commerce, f.organization.id, "webhook-class-con-1"),
			delivery(f.commerce, f.organization.id, "webhook-class-con-2"),
		]);

		const [resLeft, resRight] = await Promise.all([
			f.service.processDelivery(left.id),
			f.service.processDelivery(right.id),
		]);

		expect([resLeft, resRight]).toEqual(["processed", "processed"]);

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(1);
		expect(
			await f.commerce.listCustomerDecisions(f.organization.id, f.customer.id),
		).toHaveLength(1);
	});

	it("rejects order on mismatched product or variant GID", async () => {
		const f = await fixture();
		const mismatched = paidClassOrder(f.intent.correlationId, {
			productGid: "gid://shopify/Product/wrong-product",
			variantGid: "gid://shopify/ProductVariant/wrong-variant",
		});
		f.orders.values.set(mismatched.id, mismatched);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-mismatch-product",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(0);

		const decisions = await f.commerce.listCustomerDecisions(
			f.organization.id,
			f.customer.id,
		);
		expect(decisions).toMatchObject([
			{ status: "needs_review", reasonCode: "offering_mismatch" },
		]);
	});

	it("routes order on mismatched paid price to needs_review", async () => {
		const f = await fixture();
		const mismatched = paidClassOrder(f.intent.correlationId, {
			paidAmount: "10.00", // Intent amount is "50.00"
		});
		f.orders.values.set(mismatched.id, mismatched);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-mismatch-price",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(0);

		const decisions = await f.commerce.listCustomerDecisions(
			f.organization.id,
			f.customer.id,
		);
		expect(decisions).toMatchObject([
			{ status: "needs_review", reasonCode: "payment_mismatch" },
		]);
	});

	it("routes order on mismatched currency code to needs_review", async () => {
		const f = await fixture();
		const mismatched = paidClassOrder(f.intent.correlationId, {
			paidCurrencyCode: "CAD", // Intent currency is "USD"
		});
		f.orders.values.set(mismatched.id, mismatched);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-mismatch-currency",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(0);

		const decisions = await f.commerce.listCustomerDecisions(
			f.organization.id,
			f.customer.id,
		);
		expect(decisions).toMatchObject([
			{ status: "needs_review", reasonCode: "payment_mismatch" },
		]);
	});

	it("keeps incomplete payment retryable and confirms a later full payment once", async () => {
		const f = await fixture();
		const unpaid = paidClassOrder(f.intent.correlationId, {
			fullyPaid: false,
		});
		f.orders.values.set(unpaid.id, unpaid);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-unpaid",
		);

		expect(await f.service.processDelivery(received.id)).toBe("failed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(0);

		const decisions = await f.commerce.listUnresolvedDecisions(
			f.organization.id,
		);
		expect(decisions).toMatchObject([{ status: "pending_validation" }]);
		expect(decisions[0]?.reasonCode).toBeUndefined();
		const unpaidProjection = await f.commerce.listOrderProjectionsByGids(
			f.organization.id,
			[unpaid.id],
		);
		expect(unpaidProjection[0]?.fullyPaidAtIso).toBeUndefined();

		f.orders.values.set(unpaid.id, paidClassOrder(f.intent.correlationId));
		expect(await f.service.processDelivery(received.id)).toBe("processed");
		expect(await f.service.processDelivery(received.id)).toBe("skipped");
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(1);
		expect(
			await f.commerce.listCustomerDecisions(f.organization.id, f.customer.id),
		).toMatchObject([{ status: "approved" }]);

		// An older notification re-reads Shopify; even an incomplete read cannot
		// regress an already approved registration or erase its receipt timestamp.
		const paidProjection = await f.commerce.listOrderProjectionsByGids(
			f.organization.id,
			[unpaid.id],
		);
		f.orders.values.set(unpaid.id, unpaid);
		const late = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-late-unpaid",
		);
		expect(await f.service.processDelivery(late.id)).toBe("skipped");
		expect(
			await f.commerce.listOrderProjectionsByGids(f.organization.id, [
				unpaid.id,
			]),
		).toEqual(paidProjection);
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(1);
	});

	it("retains observed payment history when finalization fails before an incomplete retry", async () => {
		const errorSpy = spyOn(console, "error").mockImplementation(() => {});
		try {
			const f = await fixture();
			const paid = paidClassOrder(f.intent.correlationId);
			f.orders.values.set(paid.id, paid);
			const received = await delivery(
				f.commerce,
				f.organization.id,
				"webhook-class-receipt-retry",
			);
			const finalize = f.commerce.finalizeDecision.bind(f.commerce);
			f.commerce.finalizeDecision = async () => {
				throw new Error("Temporary finalization failure");
			};
			expect(await f.service.processDelivery(received.id)).toBe("failed");
			f.commerce.finalizeDecision = finalize;
			const before = await f.commerce.listOrderProjectionsByGids(
				f.organization.id,
				[paid.id],
			);
			expect(before[0]?.fullyPaidAtIso).toBe(paid.fullyPaidAtIso);
			f.orders.values.set(paid.id, {
				...paid,
				fullyPaid: false,
				fullyPaidAtIso: undefined,
			});
			expect(await f.service.processDelivery(received.id)).toBe("failed");
			const after = await f.commerce.listOrderProjectionsByGids(
				f.organization.id,
				[paid.id],
			);
			expect(after[0]?.fullyPaidAtIso).toBe(paid.fullyPaidAtIso);
			expect(
				await f.commerce.listClassEntitlements({
					organizationId: f.organization.id,
				}),
			).toHaveLength(0);
			expect(errorSpy).toHaveBeenCalledTimes(1);
		} finally {
			errorSpy.mockRestore();
		}
	});

	it("marks incomplete payment as needs_review when fullyPaidAtIso is missing", async () => {
		const f = await fixture();
		const incomplete = paidClassOrder(f.intent.correlationId);
		// @ts-expect-error test undefined fullyPaidAtIso
		incomplete.fullyPaidAtIso = undefined;
		f.orders.values.set(incomplete.id, incomplete);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-incomplete",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(0);

		const decisions = await f.commerce.listCustomerDecisions(
			f.organization.id,
			f.customer.id,
		);
		expect(decisions).toMatchObject([
			{ status: "needs_review", reasonCode: "payment_incomplete" },
		]);
	});

	it("marks decision as needs_review when checkout intent has expired", async () => {
		const f = await fixture("2026-09-21T16:00:00.000Z"); // expired before payment at 17:30
		const order = paidClassOrder(f.intent.correlationId, {
			fullyPaidAtIso: "2026-09-21T17:30:00.000Z",
		});
		f.orders.values.set(order.id, order);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-expired",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(0);

		const decisions = await f.commerce.listCustomerDecisions(
			f.organization.id,
			f.customer.id,
		);
		expect(decisions).toMatchObject([
			{ status: "needs_review", reasonCode: "intent_expired" },
		]);
	});

	it("rejects order when customer GID does not match parent customer", async () => {
		const f = await fixture();
		const wrongCustomer = paidClassOrder(f.intent.correlationId, {
			customerGid: "gid://shopify/Customer/different-customer",
		});
		f.orders.values.set(wrongCustomer.id, wrongCustomer);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-wrong-customer",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(0);

		const decisions = await f.commerce.listCustomerDecisions(
			f.organization.id,
			f.customer.id,
		);
		expect(decisions).toMatchObject([
			{ status: "needs_review", reasonCode: "customer_mismatch" },
		]);
	});

	it("marks missing, blank, malformed, duplicate, or unknown paid-line identities for review", async () => {
		const invalidAttributes = [
			{ name: "missing", attributes: [] },
			{
				name: "blank",
				attributes: [{ key: "festival_checkout_intent_line_id", value: "" }],
			},
			{
				name: "malformed",
				attributes: [
					{
						key: "festival_checkout_intent_line_id",
						value: "not-a-checkout-intent-line-id",
					},
				],
			},
			{
				name: "duplicate",
				attributes: [
					{
						key: "festival_checkout_intent_line_id",
						value: SINGLE_INTENT_LINE_ID,
					},
					{
						key: "festival_checkout_intent_line_id",
						value: SINGLE_INTENT_LINE_ID,
					},
				],
			},
			{
				name: "unknown",
				attributes: [
					{
						key: "festival_checkout_intent_line_id",
						value: "22222222-2222-4222-8222-222222222222",
					},
				],
			},
		] satisfies Array<{
			name: string;
			attributes: ShopifyPaidOrder["lineItems"][number]["customAttributes"];
		}>;

		for (const { name, attributes } of invalidAttributes) {
			const f = await fixture();
			const order = paidClassOrder(f.intent.correlationId, {
				lineCustomAttributes: attributes,
			});
			f.orders.values.set(order.id, order);
			const received = await delivery(
				f.commerce,
				f.organization.id,
				`webhook-class-invalid-line-identity-${name}`,
			);

			expect(await f.service.processDelivery(received.id)).toBe("processed");
			expect(
				await f.commerce.listClassEntitlements({
					organizationId: f.organization.id,
				}),
			).toHaveLength(0);
			expect(
				await f.commerce.listCustomerDecisions(
					f.organization.id,
					f.customer.id,
				),
			).toMatchObject([
				{ status: "needs_review", reasonCode: "correlation_invalid" },
			]);
		}
	});

	it("approves a historical one-line class intent with no durable line record", async () => {
		const f = await fixture();
		const persistedIntent = (
			f.checkout as unknown as {
				intents: Map<
					string,
					{ lines?: unknown; lineIdentityProtocol?: string | null }
				>;
			}
		).intents.get(f.intent.id);
		if (!persistedIntent) throw new Error("Expected persisted checkout intent");
		persistedIntent.lines = [];
		persistedIntent.lineIdentityProtocol = null;

		const order = paidClassOrder(f.intent.correlationId, {
			lineCustomAttributes: [],
		});
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-legacy-single-line",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");
		expect(
			await f.commerce.listCustomerDecisions(f.organization.id, f.customer.id),
		).toMatchObject([{ status: "approved" }]);
		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(1);
		expect(entitlements[0]).toMatchObject({
			checkoutIntentId: f.intent.id,
			checkoutIntentLineId: null,
			shopifyOrderLineGid: order.lineItems[0]?.id,
			paidAmountCents: 5000,
			paidCurrencyCode: "USD",
			status: "confirmed",
		});
	});

	it("does not permit a marked current class intent with zero durable lines to use the legacy path", async () => {
		const f = await fixture();
		const persistedIntent = (
			f.checkout as unknown as {
				intents: Map<
					string,
					{ lines?: unknown; lineIdentityProtocol?: string | null }
				>;
			}
		).intents.get(f.intent.id);
		if (!persistedIntent) throw new Error("Expected persisted checkout intent");
		persistedIntent.lines = [];
		persistedIntent.lineIdentityProtocol =
			CLASS_CHECKOUT_LINE_IDENTITY_PROTOCOL;

		const order = paidClassOrder(f.intent.correlationId, {
			lineCustomAttributes: [],
		});
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-current-zero-lines",
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(0);
		expect(
			await f.commerce.listCustomerDecisions(f.organization.id, f.customer.id),
		).toMatchObject([
			{ status: "needs_review", reasonCode: "correlation_invalid" },
		]);
	});

	it("correlates reordered multi-line paid orders with shifted discounts into their matching class entitlements", async () => {
		const f = await fixture();
		const classConfig2 = await f.organizations.createFestivalClassConfiguration(
			{
				organizationId: f.organization.id,
				festivalId: f.festival.id,
				displayName: "Violin Solo - Intermediate",
				classSubtypeId: f.classConfig.classSubtypeId,
				divisionId: f.division.id,
				minimumAge: 8,
				maximumAge: 18,
				price: "40.00",
				maximumPerformancePieces: 2,
				performanceMinutes: 10,
				capacity: 25,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/101",
				shopifyVariantGid: "gid://shopify/ProductVariant/201",
			},
		);
		const child2 = await f.customers.createChild({
			organizationId: f.organization.id,
			parentCustomerId: f.customer.id,
			displayName: "Bob Violinist",
		});

		const { customer: multiCustomer } = await f.customers.createCustomerSession(
			{
				sessionId: "multi-session",
				organizationId: f.organization.id,
				shopifyCustomerGid: "gid://shopify/Customer/501",
				encryptedTokens: "opaque",
				csrfToken: "csrf",
				integrationVersion: 1,
				createdAtIso: NOW.toISOString(),
				lastSeenAtIso: NOW.toISOString(),
				expiresAtIso: "2030-01-01T00:00:00.000Z",
			},
		);

		const multiIntent = await f.checkout.createIntent({
			organizationId: f.organization.id,
			customerId: multiCustomer.id,
			sessionId: "multi-session",
			idempotencyKey: "multi-class-intent",
			intentType: "class_entry",
			festivalClassId: f.classConfig.id,
			childId: f.child.id,
			shopifyProductGid: f.classConfig.shopifyProductGid,
			shopifyVariantGid: f.classConfig.shopifyVariantGid,
			amount: "90.00",
			currencyCode: "USD",
			expiresAtIso: "2030-01-01T00:00:00.000Z",
			lines: [
				{
					lineType: "class_registration",
					lineIndex: 0,
					festivalClassId: f.classConfig.id,
					childId: f.child.id,
					shopifyProductGid: f.classConfig.shopifyProductGid,
					shopifyVariantGid: f.classConfig.shopifyVariantGid,
					amount: "50.00",
					currencyCode: "USD",
				},
				{
					lineType: "class_registration",
					lineIndex: 1,
					festivalClassId: classConfig2.id,
					childId: child2.id,
					shopifyProductGid: classConfig2.shopifyProductGid,
					shopifyVariantGid: classConfig2.shopifyVariantGid,
					amount: "40.00",
					currencyCode: "USD",
				},
			],
		});
		if (multiIntent.kind !== "created") {
			throw new Error("Expected multi-line intent to be created");
		}
		const [intentLine0, intentLine1] = multiIntent.intent.lines ?? [];
		if (!intentLine0 || !intentLine1) {
			throw new Error("Expected two persisted checkout intent lines");
		}

		const multiOrder: ShopifyPaidOrder = {
			id: "gid://shopify/Order/2000",
			customerGid: "gid://shopify/Customer/501",
			customerEmail: "parent@example.test",
			fullyPaid: true,
			fullyPaidAtIso: "2026-09-21T17:30:00.000Z",
			currencyCode: "USD",
			customAttributes: [
				{
					key: "festival_checkout_intent_id",
					value: multiIntent.intent.correlationId,
				},
			],
			lineItems: [
				{
					id: "gid://shopify/LineItem/2002",
					productGid: classConfig2.shopifyProductGid,
					variantGid: classConfig2.shopifyVariantGid,
					quantity: 1,
					paidAmount: "45.00",
					paidCurrencyCode: "USD",
					customAttributes: [
						{
							key: "festival_checkout_intent_line_id",
							value: intentLine1.id,
						},
					],
				},
				{
					id: "gid://shopify/LineItem/2001",
					productGid: f.classConfig.shopifyProductGid,
					variantGid: f.classConfig.shopifyVariantGid,
					quantity: 1,
					paidAmount: "45.00",
					paidCurrencyCode: "USD",
					customAttributes: [
						{
							key: "festival_checkout_intent_line_id",
							value: intentLine0.id,
						},
					],
				},
			],
		};
		f.orders.values.set(multiOrder.id, multiOrder);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-multi-line-success",
			multiOrder.id,
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(2);

		expect(entitlements).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					organizationId: f.organization.id,
					festivalId: f.festival.id,
					festivalClassId: f.classConfig.id,
					childId: f.child.id,
					shopifyOrderGid: multiOrder.id,
					shopifyOrderLineGid: "gid://shopify/LineItem/2001",
					checkoutIntentLineId: intentLine0.id,
					paidAmountCents: 4500,
					paidCurrencyCode: "USD",
					status: "confirmed",
				}),
				expect.objectContaining({
					organizationId: f.organization.id,
					festivalId: f.festival.id,
					festivalClassId: classConfig2.id,
					childId: child2.id,
					shopifyOrderGid: multiOrder.id,
					shopifyOrderLineGid: "gid://shopify/LineItem/2002",
					checkoutIntentLineId: intentLine1.id,
					paidAmountCents: 4500,
					paidCurrencyCode: "USD",
					status: "confirmed",
				}),
			]),
		);
	});

	it("correlates duplicate product and variant lines to their distinct children by durable line ID", async () => {
		const f = await fixture();
		const { customer: multiCustomer } = await f.customers.createCustomerSession(
			{
				sessionId: "duplicate-variant-session",
				organizationId: f.organization.id,
				shopifyCustomerGid: "gid://shopify/Customer/503",
				encryptedTokens: "opaque",
				csrfToken: "csrf",
				integrationVersion: 1,
				createdAtIso: NOW.toISOString(),
				lastSeenAtIso: NOW.toISOString(),
				expiresAtIso: "2030-01-01T00:00:00.000Z",
			},
		);
		const child = await f.customers.createChild({
			organizationId: f.organization.id,
			parentCustomerId: multiCustomer.id,
			displayName: "Alice Violinist",
		});
		const child2 = await f.customers.createChild({
			organizationId: f.organization.id,
			parentCustomerId: multiCustomer.id,
			displayName: "Bob Violinist",
		});
		const duplicateIntent = await f.checkout.createIntent({
			organizationId: f.organization.id,
			customerId: multiCustomer.id,
			sessionId: "duplicate-variant-session",
			idempotencyKey: "duplicate-variant-class-intent",
			intentType: "class_entry",
			festivalClassId: f.classConfig.id,
			childId: child.id,
			shopifyProductGid: f.classConfig.shopifyProductGid,
			shopifyVariantGid: f.classConfig.shopifyVariantGid,
			amount: "100.00",
			currencyCode: "USD",
			expiresAtIso: "2030-01-01T00:00:00.000Z",
			lines: [
				{
					lineType: "class_entry",
					lineIndex: 0,
					festivalClassId: f.classConfig.id,
					childId: child.id,
					shopifyProductGid: f.classConfig.shopifyProductGid,
					shopifyVariantGid: f.classConfig.shopifyVariantGid,
					amount: "50.00",
					currencyCode: "USD",
				},
				{
					lineType: "class_entry",
					lineIndex: 1,
					festivalClassId: f.classConfig.id,
					childId: child2.id,
					shopifyProductGid: f.classConfig.shopifyProductGid,
					shopifyVariantGid: f.classConfig.shopifyVariantGid,
					amount: "50.00",
					currencyCode: "USD",
				},
			],
		});
		if (duplicateIntent.kind !== "created") {
			throw new Error("Expected duplicate-variant intent to be created");
		}
		const [intentLine0, intentLine1] = duplicateIntent.intent.lines ?? [];
		if (!intentLine0 || !intentLine1) {
			throw new Error("Expected two duplicate-variant intent lines");
		}

		const order: ShopifyPaidOrder = {
			id: "gid://shopify/Order/2005",
			customerGid: "gid://shopify/Customer/503",
			customerEmail: "parent@example.test",
			fullyPaid: true,
			fullyPaidAtIso: "2026-09-21T17:30:00.000Z",
			currencyCode: "USD",
			customAttributes: [
				{
					key: "festival_checkout_intent_id",
					value: duplicateIntent.intent.correlationId,
				},
			],
			lineItems: [
				{
					id: "gid://shopify/LineItem/2006",
					productGid: f.classConfig.shopifyProductGid,
					variantGid: f.classConfig.shopifyVariantGid,
					quantity: 1,
					paidAmount: "50.00",
					paidCurrencyCode: "USD",
					customAttributes: [
						{
							key: "festival_checkout_intent_line_id",
							value: intentLine1.id,
						},
					],
				},
				{
					id: "gid://shopify/LineItem/2007",
					productGid: f.classConfig.shopifyProductGid,
					variantGid: f.classConfig.shopifyVariantGid,
					quantity: 1,
					paidAmount: "50.00",
					paidCurrencyCode: "USD",
					customAttributes: [
						{
							key: "festival_checkout_intent_line_id",
							value: intentLine0.id,
						},
					],
				},
			],
		};
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-duplicate-variant-lines",
			order.id,
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					childId: child.id,
					checkoutIntentLineId: intentLine0.id,
					shopifyOrderLineGid: "gid://shopify/LineItem/2007",
				}),
				expect.objectContaining({
					childId: child2.id,
					checkoutIntentLineId: intentLine1.id,
					shopifyOrderLineGid: "gid://shopify/LineItem/2006",
				}),
			]),
		);
	});

	it("rejects multi-line order on line count mismatch", async () => {
		const f = await fixture();

		const { customer: multiCustomer } = await f.customers.createCustomerSession(
			{
				sessionId: "multi-session-2",
				organizationId: f.organization.id,
				shopifyCustomerGid: "gid://shopify/Customer/502",
				encryptedTokens: "opaque",
				csrfToken: "csrf",
				integrationVersion: 1,
				createdAtIso: NOW.toISOString(),
				lastSeenAtIso: NOW.toISOString(),
				expiresAtIso: "2030-01-01T00:00:00.000Z",
			},
		);

		const multiIntent = await f.checkout.createIntent({
			organizationId: f.organization.id,
			customerId: multiCustomer.id,
			sessionId: "multi-session-2",
			idempotencyKey: "multi-class-line-mismatch",
			intentType: "class_entry",
			festivalClassId: f.classConfig.id,
			childId: f.child.id,
			shopifyProductGid: f.classConfig.shopifyProductGid,
			shopifyVariantGid: f.classConfig.shopifyVariantGid,
			amount: "90.00",
			currencyCode: "USD",
			expiresAtIso: "2030-01-01T00:00:00.000Z",
			lines: [
				{
					lineType: "class_registration",
					lineIndex: 0,
					festivalClassId: f.classConfig.id,
					childId: f.child.id,
					shopifyProductGid: f.classConfig.shopifyProductGid,
					shopifyVariantGid: f.classConfig.shopifyVariantGid,
					amount: "50.00",
					currencyCode: "USD",
				},
				{
					lineType: "class_registration",
					lineIndex: 1,
					festivalClassId: f.classConfig.id,
					childId: f.child.id,
					shopifyProductGid: f.classConfig.shopifyProductGid,
					shopifyVariantGid: f.classConfig.shopifyVariantGid,
					amount: "40.00",
					currencyCode: "USD",
				},
			],
		});
		if (multiIntent.kind !== "created") {
			throw new Error("Expected multi-line intent to be created");
		}
		const [intentLine0] = multiIntent.intent.lines ?? [];
		if (!intentLine0) {
			throw new Error("Expected persisted checkout intent line");
		}

		// Order with missing line
		const orderWithMissingLine: ShopifyPaidOrder = {
			id: "gid://shopify/Order/2003",
			customerGid: "gid://shopify/Customer/502",
			customerEmail: "parent@example.test",
			fullyPaid: true,
			fullyPaidAtIso: "2026-09-21T17:30:00.000Z",
			currencyCode: "USD",
			customAttributes: [
				{
					key: "festival_checkout_intent_id",
					value: multiIntent.intent.correlationId,
				},
			],
			lineItems: [
				{
					id: "gid://shopify/LineItem/2004",
					productGid: f.classConfig.shopifyProductGid,
					variantGid: f.classConfig.shopifyVariantGid,
					quantity: 1,
					paidAmount: "50.00",
					paidCurrencyCode: "USD",
					customAttributes: [
						{
							key: "festival_checkout_intent_line_id",
							value: intentLine0.id,
						},
					],
				},
			],
		};
		f.orders.values.set(orderWithMissingLine.id, orderWithMissingLine);

		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-multi-line-mismatch",
			orderWithMissingLine.id,
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
		});
		expect(entitlements).toHaveLength(0);

		const decisions = await f.commerce.listCustomerDecisions(
			f.organization.id,
			multiCustomer.id,
		);
		expect(decisions).toMatchObject([
			{ status: "needs_review", reasonCode: "correlation_invalid" },
		]);
	});

	it("grandfathers concurrent attached carts when paid order arrives after class reaches capacity", async () => {
		const f = await fixture();
		await f.organizations.updateFestivalClassConfiguration({
			id: f.classConfig.id,
			organizationId: f.organization.id,
			festivalId: f.festival.id,
			capacity: 1,
		});
		const attachedFirst = await f.checkout.attachCart({
			intentId: f.intent.id,
			organizationId: f.organization.id,
			customerId: f.customer.id,
			sessionId: "parent-session",
			integrationVersion: 1,
			shopifyCartId: "gid://shopify/Cart/cart-a",
			expiresAtIso: "2030-01-01T00:00:00.000Z",
		});

		const { customer: secondCustomer } =
			await f.customers.createCustomerSession({
				sessionId: "parent-session-2",
				organizationId: f.organization.id,
				shopifyCustomerGid: "gid://shopify/Customer/501",
				encryptedTokens: "opaque",
				csrfToken: "csrf",
				integrationVersion: 1,
				createdAtIso: NOW.toISOString(),
				lastSeenAtIso: NOW.toISOString(),
				expiresAtIso: "2030-01-01T00:00:00.000Z",
			});
		const secondChild = await f.customers.createChild({
			organizationId: f.organization.id,
			parentCustomerId: secondCustomer.id,
			displayName: "Bob Violinist",
		});
		const secondLineId = "22222222-2222-4222-8222-222222222222";
		const secondCreated = await f.checkout.createIntent({
			organizationId: f.organization.id,
			customerId: secondCustomer.id,
			sessionId: "parent-session-2",
			idempotencyKey: "second-grandfathered-cart",
			intentType: "class_entry",
			festivalClassId: f.classConfig.id,
			childId: secondChild.id,
			shopifyProductGid: f.classConfig.shopifyProductGid,
			shopifyVariantGid: f.classConfig.shopifyVariantGid,
			amount: f.classConfig.price,
			currencyCode: "USD",
			expiresAtIso: "2030-01-01T00:00:00.000Z",
			lines: [
				{
					id: secondLineId,
					lineType: "class_entry",
					lineIndex: 0,
					festivalClassId: f.classConfig.id,
					childId: secondChild.id,
					shopifyProductGid: f.classConfig.shopifyProductGid,
					shopifyVariantGid: f.classConfig.shopifyVariantGid,
					amount: f.classConfig.price,
					currencyCode: "USD",
				},
			],
		});
		if (secondCreated.kind !== "created") {
			throw new Error("Expected second checkout intent to be created");
		}
		const attachedSecond = await f.checkout.attachCart({
			intentId: secondCreated.intent.id,
			organizationId: f.organization.id,
			customerId: secondCustomer.id,
			sessionId: "parent-session-2",
			integrationVersion: 1,
			shopifyCartId: "gid://shopify/Cart/cart-b",
			expiresAtIso: "2030-01-01T00:00:00.000Z",
		});

		const firstOrder = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(firstOrder.id, firstOrder);
		const firstDelivery = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-cap-1",
			firstOrder.id,
		);
		expect(await f.service.processDelivery(firstDelivery.id)).toBe("processed");

		const secondOrder: ShopifyPaidOrder = {
			id: "gid://shopify/Order/1001",
			customerGid: "gid://shopify/Customer/501",
			customerEmail: "parent2@example.test",
			fullyPaid: true,
			fullyPaidAtIso: "2026-09-21T17:35:00.000Z",
			currencyCode: "USD",
			customAttributes: [
				{
					key: "festival_checkout_intent_id",
					value: secondCreated.intent.correlationId,
				},
			],
			lineItems: [
				{
					id: "gid://shopify/LineItem/1001",
					productGid: f.classConfig.shopifyProductGid,
					variantGid: f.classConfig.shopifyVariantGid,
					quantity: 1,
					paidAmount: f.classConfig.price,
					paidCurrencyCode: "USD",
					customAttributes: [
						{
							key: "festival_checkout_intent_line_id",
							value: secondLineId,
						},
					],
				},
			],
		};
		f.orders.values.set(secondOrder.id, secondOrder);
		const secondDelivery = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-cap-2",
			secondOrder.id,
		);
		expect(await f.service.processDelivery(secondDelivery.id)).toBe(
			"processed",
		);

		const entitlements = await f.commerce.listClassEntitlements({
			organizationId: f.organization.id,
			festivalClassId: f.classConfig.id,
		});
		expect(entitlements).toHaveLength(2);
		expect(entitlements).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					checkoutIntentId: f.intent.id,
					status: "confirmed",
					admittedCartReference: attachedFirst.reference,
					capacityAtAllocation: 1,
					placedCountBeforeAllocation: 0,
				}),
				expect.objectContaining({
					checkoutIntentId: secondCreated.intent.id,
					status: "confirmed",
					admittedCartReference: attachedSecond.reference,
					capacityAtAllocation: 1,
					placedCountBeforeAllocation: 1,
				}),
			]),
		);
	});

	it("marks unattached checkout intents for review when class is already at capacity", async () => {
		const f = await fixture();
		await f.organizations.updateFestivalClassConfiguration({
			id: f.classConfig.id,
			organizationId: f.organization.id,
			festivalId: f.festival.id,
			capacity: 1,
		});
		await f.commerce.createClassEntitlement({
			organizationId: f.organization.id,
			festivalId: f.festival.id,
			festivalClassId: f.classConfig.id,
			parentCustomerId: "existing-parent",
			childId: "existing-child",
			checkoutIntentId: "existing-intent",
			shopifyOrderGid: "gid://shopify/Order/999",
			shopifyOrderLineGid: "gid://shopify/LineItem/999",
			paidAmountCents: 5000,
			paidCurrencyCode: "USD",
			status: "confirmed",
		});

		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-unattached-over-cap",
			order.id,
		);
		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const decisions = await f.commerce.listCustomerDecisions(
			f.organization.id,
			f.customer.id,
		);
		expect(decisions).toMatchObject([
			{ status: "needs_review", reasonCode: "correlation_invalid" },
		]);
		expect(
			await f.commerce.countConfirmedClassEntitlements(
				f.organization.id,
				f.classConfig.id,
			),
		).toBe(1);
	});

	it("projects Shopify checkout contact details for paid class_entry without staffAccessConsent while preserving consent boundary", async () => {
		const f = await fixture();
		await f.checkout.attachCart({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			sessionId: f.intent.sessionId,
			intentId: f.intent.id,
			shopifyCartId: "gid://shopify/Cart/class-contact-1",
			integrationVersion: 1,
			expiresAtIso: f.intent.expiresAtIso,
		});
		f.orders.profile = {
			name: "Alex Parent",
			email: "alex.parent@example.com",
			phone: "+12065550101",
			mailingAddress: {
				line1: "456 Billing Ave",
				city: "Seattle",
				region: "WA",
				postalCode: "98101",
				countryCode: "US",
			},
		};
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-contact-default-consent",
			order.id,
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const expectedProfile = {
			name: { value: "Alex Parent" },
			email: { value: "alex.parent@example.com" },
			phone: { value: "+12065550101" },
			mailingAddress: {
				value: {
					line1: "456 Billing Ave",
					city: "Seattle",
					region: "WA",
					postalCode: "98101",
					countryCode: "US",
				},
			},
		};
		const firstRead = await f.customers.getCustomer(
			f.organization.id,
			f.customer.id,
		);
		const secondRead = await f.customers.getCustomer(
			f.organization.id,
			f.customer.id,
		);
		expect(firstRead).toMatchObject(expectedProfile);
		expect(secondRead).toMatchObject(expectedProfile);
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toMatchObject([{ checkoutIntentId: f.intent.id, status: "confirmed" }]);
		expect(
			await f.customers.getConsentedCustomer(
				f.organization.id,
				f.customer.id,
				"festival-customer-profile-v1",
			),
		).toBeNull();
	});

	it("persists minimal MM name and checkout contact details for paid class_entry across subsequent reads", async () => {
		const f = await fixture();
		await f.checkout.attachCart({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			sessionId: f.intent.sessionId,
			intentId: f.intent.id,
			shopifyCartId: "gid://shopify/Cart/class-contact-mm",
			integrationVersion: 1,
			expiresAtIso: f.intent.expiresAtIso,
		});
		f.orders.profile = {
			name: "MM",
			email: "mm.parent@example.com",
			phone: "+12065550102",
			mailingAddress: {
				line1: "789 Minimal Rd",
				city: "Tacoma",
				region: "WA",
				postalCode: "98402",
				countryCode: "US",
			},
		};
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-contact-mm",
			order.id,
		);

		expect(await f.service.processDelivery(received.id)).toBe("processed");

		const expectedProfile = {
			name: { value: "MM" },
			email: { value: "mm.parent@example.com" },
			phone: { value: "+12065550102" },
			mailingAddress: {
				value: {
					line1: "789 Minimal Rd",
					city: "Tacoma",
					region: "WA",
					postalCode: "98402",
					countryCode: "US",
				},
			},
		};
		const firstRead = await f.customers.getCustomer(
			f.organization.id,
			f.customer.id,
		);
		const secondRead = await f.customers.getCustomer(
			f.organization.id,
			f.customer.id,
		);
		expect(firstRead).toMatchObject(expectedProfile);
		expect(secondRead).toMatchObject(expectedProfile);
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toMatchObject([{ checkoutIntentId: f.intent.id, status: "confirmed" }]);
	});

	it("finalizes class registration and retries contact projection without duplicating entitlements when profile read fails", async () => {
		const f = await fixture();
		await f.checkout.attachCart({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			sessionId: f.intent.sessionId,
			intentId: f.intent.id,
			shopifyCartId: "gid://shopify/Cart/class-contact-retry",
			integrationVersion: 1,
			expiresAtIso: f.intent.expiresAtIso,
		});
		f.orders.profile = {
			name: "Alex Parent",
			email: "alex.parent@example.com",
			phone: "+12065550101",
			mailingAddress: {
				line1: "456 Billing Ave",
				city: "Seattle",
				region: "WA",
				postalCode: "98101",
				countryCode: "US",
			},
		};
		f.orders.profileFailure = true;
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const received = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-contact-retry",
			order.id,
		);

		expect(await f.service.processDelivery(received.id)).toBe("failed");
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toMatchObject([{ checkoutIntentId: f.intent.id, status: "confirmed" }]);

		f.orders.profileFailure = false;
		expect(await f.service.processDelivery(received.id)).toBe("processed");
		expect(
			await f.customers.getCustomer(f.organization.id, f.customer.id),
		).toMatchObject({
			name: { value: "Alex Parent" },
			email: { value: "alex.parent@example.com" },
			phone: { value: "+12065550101" },
			mailingAddress: {
				value: {
					line1: "456 Billing Ave",
					city: "Seattle",
					region: "WA",
					postalCode: "98101",
					countryCode: "US",
				},
			},
		});
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(1);
	});

	it("reclaims a stale processing delivery after worker stop between finalization and profile import", async () => {
		let currentTime = new Date(NOW.getTime());
		const f = await fixture("2030-01-01T00:00:00.000Z", {
			nowFn: () => currentTime,
		});
		await f.checkout.attachCart({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			sessionId: f.intent.sessionId,
			intentId: f.intent.id,
			shopifyCartId: "gid://shopify/Cart/class-worker-stop",
			integrationVersion: 1,
			expiresAtIso: f.intent.expiresAtIso,
		});
		f.orders.profile = {
			name: "Alex Parent",
			email: "alex.parent@example.com",
			phone: "+12065550101",
			mailingAddress: {
				line1: "456 Billing Ave",
				city: "Seattle",
				region: "WA",
				postalCode: "98101",
				countryCode: "US",
			},
		};
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const webhookId = "webhook-class-worker-stop";
		const received = await delivery(
			f.commerce,
			f.organization.id,
			webhookId,
			order.id,
		);

		let signalProfileReadStarted!: () => void;
		const profileReadStarted = new Promise<void>((resolve) => {
			signalProfileReadStarted = resolve;
		});
		const profileSpy = spyOn(f.orders, "readOrderCustomerProfileByGid");
		profileSpy.mockImplementationOnce(async () => {
			signalProfileReadStarted();
			return new Promise(() => {});
		});

		void f.service.processDelivery(received.id);
		await profileReadStarted;

		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toMatchObject([{ checkoutIntentId: f.intent.id, status: "confirmed" }]);
		expect(
			(await f.customers.getCustomer(f.organization.id, f.customer.id))?.email
				.value,
		).toBeNull();
		const duringStop = await f.commerce.recordDelivery({
			organizationId: f.organization.id,
			shopDomain: "seattle-fest.myshopify.com",
			webhookId,
			topic: "orders/paid",
			apiVersion: "2026-07",
			shopifyOrderGid: order.id,
			payloadSha256: "b".repeat(64),
			receivedAtIso: NOW.toISOString(),
		});
		expect(duringStop).toMatchObject({
			kind: "duplicate",
			delivery: {
				status: "processing",
				processingStartedAtIso: NOW.toISOString(),
			},
		});

		profileSpy.mockRestore();
		currentTime = new Date(NOW.getTime() + 16 * 60_000);
		expect(await f.service.reconcile(f.organization.id)).toEqual({
			discoveredCount: 0,
			processedCount: 1,
		});
		expect(
			await f.customers.getCustomer(f.organization.id, f.customer.id),
		).toMatchObject({
			name: { value: "Alex Parent" },
			email: { value: "alex.parent@example.com" },
			phone: { value: "+12065550101" },
			mailingAddress: {
				value: {
					line1: "456 Billing Ave",
					city: "Seattle",
					region: "WA",
					postalCode: "98101",
					countryCode: "US",
				},
			},
		});
		const afterReclaim = await f.commerce.recordDelivery({
			organizationId: f.organization.id,
			shopDomain: "seattle-fest.myshopify.com",
			webhookId,
			topic: "orders/paid",
			apiVersion: "2026-07",
			shopifyOrderGid: order.id,
			payloadSha256: "b".repeat(64),
			receivedAtIso: NOW.toISOString(),
		});
		expect(afterReclaim).toMatchObject({
			kind: "duplicate",
			delivery: { status: "processed" },
		});
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(1);
	});

	it("imports stranded checkout contact profile on a fresh delivery for an already-approved order without duplicating entitlements", async () => {
		const f = await fixture();
		await f.checkout.attachCart({
			organizationId: f.organization.id,
			customerId: f.customer.id,
			sessionId: f.intent.sessionId,
			intentId: f.intent.id,
			shopifyCartId: "gid://shopify/Cart/class-fresh-after-approved",
			integrationVersion: 1,
			expiresAtIso: f.intent.expiresAtIso,
		});
		f.orders.profile = {
			name: "Jordan Parent",
			email: "jordan.parent@example.com",
			phone: "+12065550199",
			mailingAddress: {
				line1: "101 Encore Way",
				city: "Seattle",
				region: "WA",
				postalCode: "98102",
				countryCode: "US",
			},
		};
		const order = paidClassOrder(f.intent.correlationId);
		f.orders.values.set(order.id, order);
		const stranded = await delivery(
			f.commerce,
			f.organization.id,
			"webhook-class-stranded-1",
			order.id,
		);

		let signalProfileReadStarted!: () => void;
		const profileReadStarted = new Promise<void>((resolve) => {
			signalProfileReadStarted = resolve;
		});
		const profileSpy = spyOn(f.orders, "readOrderCustomerProfileByGid");
		profileSpy.mockImplementationOnce(async () => {
			signalProfileReadStarted();
			return new Promise(() => {});
		});

		void f.service.processDelivery(stranded.id);
		await profileReadStarted;
		expect(
			(await f.customers.getCustomer(f.organization.id, f.customer.id))?.email
				.value,
		).toBeNull();

		profileSpy.mockRestore();
		const freshWebhookId = "webhook-class-fresh-2";
		const fresh = await delivery(
			f.commerce,
			f.organization.id,
			freshWebhookId,
			order.id,
		);
		expect(await f.service.processDelivery(fresh.id)).toBe("skipped");
		expect(
			await f.customers.getCustomer(f.organization.id, f.customer.id),
		).toMatchObject({
			name: { value: "Jordan Parent" },
			email: { value: "jordan.parent@example.com" },
			phone: { value: "+12065550199" },
			mailingAddress: {
				value: {
					line1: "101 Encore Way",
					city: "Seattle",
					region: "WA",
					postalCode: "98102",
					countryCode: "US",
				},
			},
		});
		const freshRecord = await f.commerce.recordDelivery({
			organizationId: f.organization.id,
			shopDomain: "seattle-fest.myshopify.com",
			webhookId: freshWebhookId,
			topic: "orders/paid",
			apiVersion: "2026-07",
			shopifyOrderGid: order.id,
			payloadSha256: "b".repeat(64),
			receivedAtIso: NOW.toISOString(),
		});
		expect(freshRecord).toMatchObject({
			kind: "duplicate",
			delivery: { status: "processed", attemptCount: 1 },
		});
		expect(
			await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			}),
		).toHaveLength(1);
	});
});
