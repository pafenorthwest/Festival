import { expect, mock } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
	ClassCheckoutLineItemInput,
	FestivalClassConfiguration,
} from "@festival/common";
import { sql } from "bun";
import {
	ClassCheckoutService,
	type ClassCheckoutStorefront,
	type StartClassCheckoutInput,
} from "../../../src/checkout/class-checkout-service.js";
import { PostgresCheckoutRepository } from "../../../src/checkout/postgres-checkout-repository.js";
import { PostgresMembershipCommerceRepository } from "../../../src/commerce/postgres-membership-commerce-repository.js";
import { ShopifyOrderProjectionService } from "../../../src/commerce/shopify-order-projection-service.js";
import { PostgresCustomerAccountRepository } from "../../../src/customer/postgres-customer-account-repository.js";
import type {
	CheckoutIntentRecord,
	ClassCheckoutStorefrontPort,
	PendingCheckoutOrder,
	PendingClassCheckoutServiceDeps,
} from "../../../src/domains/class-checkout/index.js";
import { PendingClassCheckoutService } from "../../../src/domains/class-checkout/pending-class-checkout-service.js";
import {
	ClassRegistrationService,
	PostgresClassRegistrationRepository,
} from "../../../src/domains/class-registration/index.js";
import { PostgresOrganizationRepository } from "../../../src/repo/postgres-organization-repository.js";
import {
	SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
	SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
	ShopifySecretKeyring,
} from "../../../src/shopify/encryption.js";
import type {
	ShopifyPaidOrder,
	ShopifyPaidOrderReader,
} from "../../../src/shopify/types.js";
import { resetPostgresFixture } from "../../postgres-test-fixture.js";
import {
	DEFAULT_PIECES,
	type Phase2LineItemInput,
} from "./phase2-postgres-checkout-payment-fixture.js";

const AES_KEY = Buffer.alloc(32, 7).toString("base64");
const DAY_MS = 86_400_000;

type Constructable<T> = new (...args: unknown[]) => T;

export type InspectedCartSnapshot = NonNullable<
	Awaited<ReturnType<NonNullable<ClassCheckoutStorefrontPort["inspectCart"]>>>
>;

export async function createPgRecoveryHarness(opts: {
	schema: string;
	now?: Date;
	registrationOpensAt?: string;
	registrationClosesAt?: string;
}) {
	const { schema } = opts;
	await resetPostgresFixture(schema);

	let currentNow = opts.now ?? new Date();
	const nowFn = () => currentNow;
	const setNow = (next: Date) => {
		currentNow = next;
	};

	const organizations = new PostgresOrganizationRepository(schema);
	const customers = new PostgresCustomerAccountRepository(schema);
	const checkout = new PostgresCheckoutRepository(schema, nowFn);
	const commerce = new PostgresMembershipCommerceRepository(schema);
	const registrations = new PostgresClassRegistrationRepository(schema);
	const registrationService = new ClassRegistrationService(registrations);
	const keyring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: AES_KEY }),
		"test",
	);
	if (!keyring) throw new Error("Failed to initialize test keyring.");

	const organization = await organizations.createOrganization({
		name: `SameCart PG Org ${randomUUID().slice(0, 8)}`,
		slug: `samecart-pg-${randomUUID().slice(0, 8)}`,
	});
	await organizations.updateOrganizationTimezone(organization.id, "UTC");
	await organizations.updateRegistrationAgeConfiguration({
		organizationId: organization.id,
		registrationAgeDate: currentNow.toISOString().slice(0, 10),
	});

	const enc = (
		value: string,
		purpose: Parameters<ShopifySecretKeyring["encrypt"]>[1]["purpose"],
	) => keyring.encrypt(value, { organizationId: organization.id, purpose });

	const storeDomain = `samecart-${randomUUID().slice(0, 6)}.myshopify.com`;
	await organizations.upsertShopifyIntegration({
		organizationId: organization.id,
		storeDomain,
		clientId: "app-client",
		encryptedClientSecret: enc("app-secret", "shopify-client-secret"),
		encryptedStorefrontPrivateToken: "encrypted-storefront-token",
	});
	await organizations.updateShopifyVerification({
		organizationId: organization.id,
		verificationStatus: "ok",
		verifiedAtIso: currentNow.toISOString(),
		lastTestedAtIso: currentNow.toISOString(),
		verifiedShopGid: "gid://shopify/Shop/42",
		verifiedShopDomain: storeDomain,
		grantedScopes: ["read_orders"],
		capabilities: {
			read_products: "missing",
			write_products: "missing",
			write_inventory: "missing",
			read_orders: "granted",
			write_orders: "disabled",
		},
	});
	await customers.upsertIntegration({
		organizationId: organization.id,
		storefrontDomain: storeDomain,
		clientId: "cust-client",
		encryptedClientSecret: enc(
			"cust-secret",
			SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
		),
	});

	const division = await organizations.createDivision({
		organizationId: organization.id,
		displayName: "Piano",
		normalizedName: "piano",
	});
	const soloSubtype = await organizations.createRegistrationCatalogValue({
		organizationId: organization.id,
		kind: "class_subtype",
		displayName: "Solo Piano",
		normalizedName: "solo-piano",
	});

	const festival = await organizations.createFestival({
		id: `fest-sc-${randomUUID().slice(0, 8)}`,
		organizationId: organization.id,
		code: "SC410",
		shortName: "samecart-pg",
		name: "Same-Cart PG Festival",
		startDate: "2030-07-01",
		endDate: "2030-07-10",
		registrationOpensAt:
			opts.registrationOpensAt ??
			new Date(currentNow.getTime() - 10 * DAY_MS).toISOString(),
		registrationClosesAt:
			opts.registrationClosesAt ??
			new Date(currentNow.getTime() + 10 * DAY_MS).toISOString(),
	});
	await organizations.setPrimaryFestival(organization.id, festival.id);

	const sessionId = `sess-sc-${randomUUID().slice(0, 8)}`;
	const shopifyCustomerGid = `gid://shopify/Customer/${randomUUID().slice(0, 8)}`;
	const { customer } = await customers.createCustomerSession({
		sessionId,
		organizationId: organization.id,
		shopifyCustomerGid,
		encryptedTokens: enc(
			JSON.stringify({ accessToken: "token", idToken: "id-token" }),
			SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
		),
		csrfToken: "csrf-sc",
		integrationVersion: 1,
		createdAtIso: currentNow.toISOString(),
		lastSeenAtIso: currentNow.toISOString(),
		expiresAtIso: "2035-01-01T00:00:00.000Z",
	});
	const child = await customers.createChild({
		organizationId: organization.id,
		parentCustomerId: customer.id,
		displayName: "Aria Pianist",
	});
	await customers.createChildAgeSnapshot({
		organizationId: organization.id,
		childId: child.id,
		age: 11,
		createdAtIso: currentNow.toISOString(),
		validUntilIso: "2035-12-31T00:00:00.000Z",
	});

	const insertCustomer = (id: string, name: string, email: string) =>
		sql.unsafe(
			`INSERT INTO ${schema}.festival_customers (id, organization_id, shopify_customer_gid, name, email, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
			[id, organization.id, `gid://shopify/Customer/${id}`, name, email],
		);

	const teacherId = `teacher-sc-${randomUUID().slice(0, 8)}`;
	await insertCustomer(teacherId, "Teacher Elena", "teacher@example.com");
	const tSuffix = randomUUID().slice(0, 6);
	const teacherOffering = await organizations.createMembershipProductRecord({
		organizationId: organization.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		isActive: true,
		shopifyProductGid: `gid://shopify/Product/teacher-${tSuffix}`,
		shopifyVariantGid: `gid://shopify/ProductVariant/teacher-${tSuffix}`,
		productNameSnapshot: "Teacher Membership",
	});
	const dayIso = (deltaDays: number) =>
		new Date(currentNow.getTime() + deltaDays * DAY_MS)
			.toISOString()
			.slice(0, 10);
	await organizations.createEntitlementGrantSnapshot({
		organizationId: organization.id,
		customerId: teacherId,
		entitlementClass: "teacher_membership",
		offeringId: teacherOffering.id,
		durationDays: 365,
		divisionId: division.id,
		divisionNameSnapshot: division.displayName,
		paidAmount: "50.00",
		paidCurrencyCode: "USD",
		checkoutIntentId: `teacher-intent-${tSuffix}`,
		shopifyOrderGid: `gid://shopify/Order/teacher-${tSuffix}`,
		shopifyOrderLineGid: `gid://shopify/LineItem/teacher-${tSuffix}`,
		startsOn: dayIso(-1),
		endsOn: dayIso(364),
		status: "active",
		verifiedIdentityEmail: "teacher@example.com",
	});

	let cartSeq = 0;
	let classSeq = 0;
	const startStorefront: ClassCheckoutStorefront = {
		createCart: async () => ({
			shopifyCartId: `gid://shopify/Cart/${++cartSeq}`,
		}),
		checkout: async () => ({
			checkoutUrl: `https://${storeDomain}/checkouts/c-${cartSeq}`,
		}),
	};
	const CheckoutCtor =
		ClassCheckoutService as unknown as Constructable<ClassCheckoutService>;
	const checkoutService = new CheckoutCtor(
		organizations,
		customers,
		checkout,
		startStorefront,
		commerce,
		nowFn,
		undefined,
		undefined,
		registrations,
	);

	let inspectedCart: InspectedCartSnapshot | null = null;
	let pendingOrders: PendingCheckoutOrder[] = [];
	let orderReaderError: Error | null = null;
	const createCartGuard = mock(async () => {
		throw new Error("Unexpected replacement cart creation");
	});
	const pendingService = new PendingClassCheckoutService({
		checkout,
		organizations,
		catalog: organizations,
		customers,
		storefront: {
			inspectCart: mock(async () => inspectedCart),
			checkout: mock(async () => ({
				checkoutUrl: `https://${storeDomain}/checkouts/same-cart`,
			})),
			createCart: createCartGuard,
		},
		orders: {
			listCustomerOrders: mock(async () => {
				if (orderReaderError) throw orderReaderError;
				return { orders: structuredClone(pendingOrders), complete: true };
			}),
		},
		now: nowFn,
	} as unknown as PendingClassCheckoutServiceDeps);

	const paidOrdersMap = new Map<string, ShopifyPaidOrder>();
	const paidOrdersReader: ShopifyPaidOrderReader = {
		readPaidOrderByGid: async (_ctx, gid) => ({
			value: paidOrdersMap.get(gid) ?? null,
		}),
		listPaidOrdersSince: async () => ({ value: [] }),
		readOrderCustomerProfileByGid: async () => ({ value: null }),
	};
	const ProjectionCtor =
		ShopifyOrderProjectionService as unknown as Constructable<ShopifyOrderProjectionService>;
	const projectionService = new ProjectionCtor(
		organizations,
		checkout,
		commerce,
		paidOrdersReader,
		keyring,
		customers,
		nowFn,
		registrations,
	);

	const parentActor = { actorType: "parent" as const, actorId: customer.id };
	const adminActor = { actorType: "admin" as const, actorId: "admin-sc-1" };
	const systemActor = { actorType: "system" as const, actorId: "seed-sc-1" };

	async function addClass(p: {
		displayName: string;
		capacity: number;
		price?: string;
	}): Promise<FestivalClassConfiguration> {
		classSeq += 1;
		return organizations.createFestivalClassConfiguration({
			organizationId: organization.id,
			festivalId: festival.id,
			displayName: p.displayName,
			classSubtypeId: soloSubtype.id,
			divisionId: division.id,
			minimumAge: 8,
			maximumAge: 18,
			price: p.price ?? "50.00",
			maximumPerformancePieces: 2,
			performanceMinutes: 10,
			capacity: p.capacity,
			isActive: true,
			shopifyProductGid: `gid://shopify/Product/${100 + classSeq}`,
			shopifyVariantGid: `gid://shopify/ProductVariant/${200 + classSeq}`,
		});
	}

	const makeLine = (
		cls: FestivalClassConfiguration,
		overrides: Partial<Phase2LineItemInput> = {},
	): Phase2LineItemInput => ({
		festivalClassId: cls.id,
		childId: child.id,
		teacherId,
		pieces: DEFAULT_PIECES,
		...overrides,
	});
	const startCheckout = (lineItems: Phase2LineItemInput[]) =>
		checkoutService.start({
			organizationId: organization.id,
			festivalId: festival.id,
			customerId: customer.id,
			sessionId,
			idempotencyKey: randomUUID(),
			buyerAccessToken: "buyer-token",
			lineItems: lineItems as ClassCheckoutLineItemInput[],
		} as StartClassCheckoutInput);
	const startAndGetIntent = async (lineItems: Phase2LineItemInput[]) => {
		const started = await startCheckout(lineItems);
		const intent = await checkout.findIntentByCorrelation(
			organization.id,
			started.correlationId,
		);
		if (!intent) throw new Error("Expected checkout intent.");
		return { started, intent };
	};
	const startPromotedCheckout = async (
		displayName: string,
		price = "50.00",
	) => {
		const cls = await addClass({ displayName, capacity: 1, price });
		const s = randomUUID().slice(0, 6);
		const fp = `filler-p-${s}`;
		const fc = `filler-c-${s}`;
		await insertCustomer(fp, "Other Parent", "other@example.com");
		await sql.unsafe(
			`INSERT INTO ${schema}.festival_children (id, organization_id, parent_customer_id, display_name, created_at)
			 VALUES ($1, $2, $3, 'Other Child', NOW())`,
			[fc, organization.id, fp],
		);
		await registrations.confirmVerifiedPayment({
			organizationId: organization.id,
			festivalId: festival.id,
			festivalClassId: cls.id,
			parentCustomerId: fp,
			childId: fc,
			shopifyOrderGid: `gid://shopify/Order/seed-${s}`,
			shopifyOrderLineGid: `gid://shopify/LineItem/seed-${s}`,
			paidAmountCents: Math.round(Number(cls.price) * 100),
			paidCurrencyCode: "USD",
			actor: systemActor,
		});
		const wl = await registrationService.createWaitlistRegistration({
			organizationId: organization.id,
			festivalId: festival.id,
			festivalClassId: cls.id,
			parentCustomerId: customer.id,
			childId: child.id,
			actor: parentActor,
		});
		const promoted = await registrationService.offerWaitlistRegistration({
			organizationId: organization.id,
			registrationId: wl.registration.id,
			actor: adminActor,
		});
		const { intent } = await startAndGetIntent([
			makeLine(cls, { classRegistrationId: promoted.registration.id }),
		]);
		return { cls, promoted, intent };
	};

	async function deliverOrder(p: {
		intent: CheckoutIntentRecord;
		orderGid: string;
		webhookId: string;
		fullyPaid: boolean;
		fullyPaidAtIso?: string;
		paidAmount?: string;
	}) {
		const suffix = p.orderGid.split("/").pop();
		const order: ShopifyPaidOrder = {
			id: p.orderGid,
			customerGid: shopifyCustomerGid,
			customerEmail: "parent@example.test",
			fullyPaid: p.fullyPaid,
			fullyPaidAtIso: p.fullyPaid
				? (p.fullyPaidAtIso ?? currentNow.toISOString())
				: undefined,
			currencyCode: p.intent.currencyCode,
			customAttributes: [
				{ key: "festival_checkout_intent_id", value: p.intent.correlationId },
			],
			lineItems: (p.intent.lines ?? []).map((line, i) => ({
				id: `gid://shopify/LineItem/${suffix}-${i}`,
				productGid: line.shopifyProductGid,
				variantGid: line.shopifyVariantGid,
				quantity: 1,
				paidAmount: p.paidAmount ?? line.amount,
				paidCurrencyCode: line.currencyCode,
				customAttributes: [
					{ key: "festival_checkout_intent_line_id", value: line.id },
				],
			})),
		};
		paidOrdersMap.set(order.id, order);
		const recorded = await commerce.recordDelivery({
			organizationId: organization.id,
			shopDomain: storeDomain,
			webhookId: p.webhookId,
			topic: "orders/paid",
			apiVersion: "2026-07",
			shopifyOrderGid: order.id,
			payloadSha256: "c".repeat(64),
			receivedAtIso: currentNow.toISOString(),
		});
		if (recorded.kind !== "accepted")
			throw new Error(`Expected delivery accepted, got ${recorded.kind}`);
		return projectionService.processDelivery(recorded.delivery.id);
	}

	const organizationId = organization.id;
	const getSingleCandidate = async () => {
		const listed = await checkout.listPendingClassCheckouts(
			organizationId,
			customer.id,
		);
		expect(listed.candidates).toHaveLength(1);
		const first = listed.candidates[0];
		if (!first) throw new Error("Expected pending checkout candidate.");
		return first;
	};

	return {
		schema,
		organization,
		festival,
		customers,
		checkoutService,
		commerce,
		registrationService,
		pendingService,
		storeDomain,
		shopifyCustomerGid,
		parentActor,
		adminActor,
		owner: { organizationId, customerId: customer.id },
		createCartGuard,
		setNow,
		addClass,
		makeLine,
		startCheckout,
		startAndGetIntent,
		startPromotedCheckout,
		deliverOrder,
		getSingleCandidate,
		setInspectedCart: (cart: InspectedCartSnapshot | null) => {
			inspectedCart = cart;
		},
		setPendingOrders: (orders: PendingCheckoutOrder[]) => {
			pendingOrders = orders;
			orderReaderError = null;
		},
		setOrderReaderError: (err: Error | null) => {
			orderReaderError = err;
		},
	};
}
