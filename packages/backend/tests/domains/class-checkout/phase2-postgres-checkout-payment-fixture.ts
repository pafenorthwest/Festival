import { randomUUID } from "node:crypto";
import type {
	ClassCheckoutLineItemInput,
	FestivalClassConfiguration,
	RepertoirePiece,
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
import type { CheckoutIntentRecord } from "../../../src/domains/class-checkout/index.js";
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

const AES_KEY = Buffer.alloc(32, 7).toString("base64");
const DAY_MS = 86_400_000;

export const DEFAULT_PIECES: RepertoirePiece[] = [
	{ title: "Minuet in G", composer: "Bach", durationSeconds: 120 },
];

export type Phase2LineItemInput = ClassCheckoutLineItemInput & {
	classRegistrationId?: string;
};

export interface Phase2PostgresFixtureOptions {
	schema: string;
	closed?: boolean;
}

class StubPaidOrders implements ShopifyPaidOrderReader {
	readonly values = new Map<string, ShopifyPaidOrder>();
	readPaidOrderByGid = async (_ctx: unknown, id: string) => ({
		value: this.values.get(id) ?? null,
	});
	listPaidOrdersSince = async () => ({ value: [] as ShopifyPaidOrder[] });
	readOrderCustomerProfileByGid = async () => ({ value: null });
}

function createTestKeyring(): ShopifySecretKeyring {
	const value = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: AES_KEY }),
		"test",
	);
	if (!value) throw new Error("Failed to initialize test keyring.");
	return value;
}

type Constructable<T> = new (...args: unknown[]) => T;

export async function createPhase2PostgresFixture({
	schema,
	closed,
}: Phase2PostgresFixtureOptions) {
	await resetPostgresFixture(schema);

	const now = new Date();
	const nowFn = () => new Date();
	const organizations = new PostgresOrganizationRepository(schema);
	const customers = new PostgresCustomerAccountRepository(schema);
	const checkout = new PostgresCheckoutRepository(schema, nowFn);
	const commerce = new PostgresMembershipCommerceRepository(schema);
	const registrations = new PostgresClassRegistrationRepository(schema);
	const registrationService = new ClassRegistrationService(registrations);
	const keyring = createTestKeyring();

	const organization = await organizations.createOrganization({
		name: `Phase 2 PG Org ${randomUUID().slice(0, 8)}`,
		slug: `phase2-pg-${randomUUID().slice(0, 8)}`,
	});
	await organizations.updateOrganizationTimezone(organization.id, "UTC");
	await organizations.updateRegistrationAgeConfiguration({
		organizationId: organization.id,
		registrationAgeDate: now.toISOString().slice(0, 10),
	});

	const enc = (
		value: string,
		purpose: Parameters<ShopifySecretKeyring["encrypt"]>[1]["purpose"],
	) => keyring.encrypt(value, { organizationId: organization.id, purpose });

	const storeDomain = `phase2-${randomUUID().slice(0, 6)}.myshopify.com`;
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
		verifiedAtIso: now.toISOString(),
		lastTestedAtIso: now.toISOString(),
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
	const collabSubtype = await organizations.createRegistrationCatalogValue({
		organizationId: organization.id,
		kind: "class_subtype",
		displayName: "Chamber Duet",
		normalizedName: "chamber-duet",
		collaborative: true,
	});

	const registrationOpensAt = new Date(
		now.getTime() - 10 * DAY_MS,
	).toISOString();
	const registrationClosesAt = new Date(
		now.getTime() + (closed ? -DAY_MS : 10 * DAY_MS),
	).toISOString();

	const festival = await organizations.createFestival({
		id: `fest-pg-${randomUUID().slice(0, 8)}`,
		organizationId: organization.id,
		code: "PH2PG",
		shortName: "phase2-pg",
		name: "Phase 2 Postgres Festival",
		startDate: "2030-07-01",
		endDate: "2030-07-10",
		registrationOpensAt,
		registrationClosesAt,
	});
	await organizations.setPrimaryFestival(organization.id, festival.id);

	const sessionId = `sess-pg-${randomUUID().slice(0, 8)}`;
	const shopifyCustomerGid = `gid://shopify/Customer/${randomUUID().slice(0, 8)}`;
	const { customer } = await customers.createCustomerSession({
		sessionId,
		organizationId: organization.id,
		shopifyCustomerGid,
		encryptedTokens: enc(
			JSON.stringify({ accessToken: "token", idToken: "id-token" }),
			SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
		),
		csrfToken: "csrf-pg",
		integrationVersion: 1,
		createdAtIso: now.toISOString(),
		lastSeenAtIso: now.toISOString(),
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
		createdAtIso: now.toISOString(),
		validUntilIso: "2035-12-31T00:00:00.000Z",
	});

	const insertCustomer = (id: string, name: string, email: string) =>
		sql.unsafe(
			`INSERT INTO ${schema}.festival_customers (id, organization_id, shopify_customer_gid, name, email, created_at, updated_at)
			 VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
			[id, organization.id, `gid://shopify/Customer/${id}`, name, email],
		);

	const teacherId = `teacher-pg-${randomUUID().slice(0, 8)}`;
	await insertCustomer(teacherId, "Teacher Elena", "teacher@example.com");
	const teacherSuffix = randomUUID().slice(0, 6);
	const teacherOffering = await organizations.createMembershipProductRecord({
		organizationId: organization.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		isActive: true,
		shopifyProductGid: `gid://shopify/Product/teacher-${teacherSuffix}`,
		shopifyVariantGid: `gid://shopify/ProductVariant/teacher-${teacherSuffix}`,
		productNameSnapshot: "Teacher Membership",
	});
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
		checkoutIntentId: `teacher-intent-${teacherSuffix}`,
		shopifyOrderGid: `gid://shopify/Order/teacher-${teacherSuffix}`,
		shopifyOrderLineGid: `gid://shopify/LineItem/teacher-${teacherSuffix}`,
		startsOn: new Date(now.getTime() - DAY_MS).toISOString().slice(0, 10),
		endsOn: new Date(now.getTime() + 364 * DAY_MS).toISOString().slice(0, 10),
		status: "active",
		verifiedIdentityEmail: "teacher@example.com",
	});

	let cartSeq = 0;
	let classSeq = 0;
	const storefront: ClassCheckoutStorefront = {
		createCart: async () => ({
			shopifyCartId: `gid://shopify/Cart/${++cartSeq}`,
		}),
		checkout: async () => ({
			checkoutUrl: `https://${storeDomain}/checkouts/c-${cartSeq}`,
		}),
	};

	const checkoutService = new (
		ClassCheckoutService as unknown as Constructable<ClassCheckoutService>
	)(
		organizations,
		customers,
		checkout,
		storefront,
		commerce,
		nowFn,
		undefined,
		undefined,
		registrations,
	);
	const orders = new StubPaidOrders();
	const orderProjectionService = new (
		ShopifyOrderProjectionService as unknown as Constructable<ShopifyOrderProjectionService>
	)(
		organizations,
		checkout,
		commerce,
		orders,
		keyring,
		customers,
		nowFn,
		registrations,
	);

	const parentActor = { actorType: "parent" as const, actorId: customer.id };
	const adminActor = { actorType: "admin" as const, actorId: "admin-pg-1" };
	const systemActor = { actorType: "system" as const, actorId: "seed-pg-1" };

	async function addClass(opts: {
		displayName: string;
		capacity: number;
		price?: string;
		collaborative?: boolean;
	}): Promise<FestivalClassConfiguration> {
		classSeq += 1;
		return organizations.createFestivalClassConfiguration({
			organizationId: organization.id,
			festivalId: festival.id,
			displayName: opts.displayName,
			classSubtypeId: opts.collaborative ? collabSubtype.id : soloSubtype.id,
			divisionId: division.id,
			minimumAge: 8,
			maximumAge: 18,
			price: opts.price ?? "50.00",
			maximumPerformancePieces: 2,
			performanceMinutes: 10,
			capacity: opts.capacity,
			isActive: true,
			shopifyProductGid: `gid://shopify/Product/${100 + classSeq}`,
			shopifyVariantGid: `gid://shopify/ProductVariant/${200 + classSeq}`,
		});
	}

	async function fillClassCapacity(
		cls: FestivalClassConfiguration,
		count: number,
	): Promise<void> {
		const cents = Math.round(Number(cls.price) * 100);
		for (let i = 0; i < count; i += 1) {
			const suffix = `${i}-${randomUUID().slice(0, 6)}`;
			const fillerParentId = `filler-parent-${suffix}`;
			const fillerChildId = `filler-child-${suffix}`;
			await insertCustomer(fillerParentId, "Other Parent", "other@example.com");
			await sql.unsafe(
				`INSERT INTO ${schema}.festival_children (id, organization_id, parent_customer_id, display_name, created_at)
				 VALUES ($1, $2, $3, 'Other Child', NOW())`,
				[fillerChildId, organization.id, fillerParentId],
			);
			await registrations.confirmVerifiedPayment({
				organizationId: organization.id,
				festivalId: festival.id,
				festivalClassId: cls.id,
				parentCustomerId: fillerParentId,
				childId: fillerChildId,
				shopifyOrderGid: `gid://shopify/Order/seed-${suffix}`,
				shopifyOrderLineGid: `gid://shopify/LineItem/seed-${suffix}`,
				paidAmountCents: cents,
				paidCurrencyCode: "USD",
				actor: systemActor,
			});
		}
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

	const startCheckout = (
		lineItems: Phase2LineItemInput[],
		idempotencyKey = randomUUID(),
	) =>
		checkoutService.start({
			organizationId: organization.id,
			festivalId: festival.id,
			customerId: customer.id,
			sessionId,
			idempotencyKey,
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

	async function deliverPaidOrder(params: {
		intent: CheckoutIntentRecord;
		orderGid: string;
		webhookId: string;
		fullyPaidAtIso?: string;
		lineOverrides?: Record<
			number,
			Partial<ShopifyPaidOrder["lineItems"][number]>
		>;
	}) {
		const lines = params.intent.lines ?? [];
		const paidOrder: ShopifyPaidOrder = {
			id: params.orderGid,
			customerGid: shopifyCustomerGid,
			customerEmail: "parent@example.test",
			fullyPaid: true,
			fullyPaidAtIso: params.fullyPaidAtIso ?? new Date().toISOString(),
			currencyCode: "USD",
			customAttributes: [
				{
					key: "festival_checkout_intent_id",
					value: params.intent.correlationId,
				},
			],
			lineItems: lines.map((line, index) => ({
				id: `gid://shopify/LineItem/${params.orderGid.split("/").pop()}-${index}`,
				productGid: line.shopifyProductGid,
				variantGid: line.shopifyVariantGid,
				quantity: 1,
				paidAmount: line.amount,
				paidCurrencyCode: line.currencyCode,
				customAttributes: [
					{ key: "festival_checkout_intent_line_id", value: line.id },
				],
				...(params.lineOverrides?.[index] ?? {}),
			})),
		};
		orders.values.set(paidOrder.id, paidOrder);
		const recorded = await commerce.recordDelivery({
			organizationId: organization.id,
			shopDomain: storeDomain,
			webhookId: params.webhookId,
			topic: "orders/paid",
			apiVersion: "2026-07",
			shopifyOrderGid: paidOrder.id,
			payloadSha256: "a".repeat(64),
			receivedAtIso: new Date().toISOString(),
		});
		if (recorded.kind !== "accepted")
			throw new Error(`Expected delivery accepted, got ${recorded.kind}`);
		return orderProjectionService.processDelivery(recorded.delivery.id);
	}

	const baseReg = (cls: FestivalClassConfiguration) => ({
		organizationId: organization.id,
		festivalId: festival.id,
		festivalClassId: cls.id,
		parentCustomerId: customer.id,
		childId: child.id,
		actor: parentActor,
	});
	const createDraftReg = (cls: FestivalClassConfiguration) =>
		registrationService.createDraft(baseReg(cls));
	const createPromotedReg = async (cls: FestivalClassConfiguration) => {
		const wl = await registrationService.createWaitlistRegistration(
			baseReg(cls),
		);
		return registrationService.offerWaitlistRegistration({
			organizationId: organization.id,
			registrationId: wl.registration.id,
			actor: adminActor,
		});
	};
	const registeredCount = async (classId: string) =>
		(await registrationService.getCapacitySummary(organization.id, classId))
			?.registeredCount ?? 0;

	const makeDirectIntentInput = (
		cls: FestivalClassConfiguration,
		registrationId: string,
	) => {
		const base = {
			festivalClassId: cls.id,
			childId: child.id,
			shopifyProductGid: cls.shopifyProductGid ?? "gid://shopify/Product/1",
			shopifyVariantGid: cls.shopifyVariantGid ?? "gid://shopify/Variant/1",
			amount: cls.price,
			currencyCode: "USD",
		};
		return {
			organizationId: organization.id,
			customerId: customer.id,
			sessionId,
			idempotencyKey: `direct-${randomUUID()}`,
			intentType: "class_entry" as const,
			expiresAtIso: new Date(Date.now() + 15 * 60_000).toISOString(),
			...base,
			lines: [
				{
					lineIndex: 0,
					lineType: "class_entry",
					classRegistrationId: registrationId,
					...base,
				},
			],
		};
	};

	return {
		schema,
		checkout,
		registrationService,
		organization,
		parentActor,
		adminActor,
		addClass,
		fillClassCapacity,
		makeLine,
		makeDirectIntentInput,
		startCheckout,
		startAndGetIntent,
		deliverPaidOrder,
		createDraftReg,
		createPromotedReg,
		registeredCount,
	};
}
