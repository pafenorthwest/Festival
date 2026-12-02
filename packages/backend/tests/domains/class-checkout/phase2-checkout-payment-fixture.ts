import { randomUUID } from "node:crypto";
import type {
	ClassCheckoutLineItemInput,
	FestivalClassConfiguration,
	RepertoirePiece,
} from "@festival/common";
import { InMemoryCheckoutRepository } from "../../../src/checkout/checkout-repository.js";
import {
	ClassCheckoutService,
	type ClassCheckoutStorefront,
	type StartClassCheckoutInput,
} from "../../../src/checkout/class-checkout-service.js";
import { InMemoryMembershipCommerceRepository } from "../../../src/commerce/membership-commerce-repository.js";
import { ShopifyOrderProjectionService } from "../../../src/commerce/shopify-order-projection-service.js";
import { InMemoryCustomerAccountRepository } from "../../../src/customer/in-memory-customer-account-repository.js";
import type { CheckoutIntentRecord } from "../../../src/domains/class-checkout/index.js";
import {
	ClassRegistrationService,
	InMemoryClassRegistrationRepository,
} from "../../../src/domains/class-registration/index.js";
import { withInMemoryCapacityLock } from "../../../src/repo/in-memory-capacity-lock.js";
import { InMemoryOrganizationRepository } from "../../../src/repo/in-memory-organization-repository.js";
import {
	SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
	SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
	ShopifySecretKeyring,
} from "../../../src/shopify/encryption.js";
import type {
	ShopifyPaidOrder,
	ShopifyPaidOrderReader,
} from "../../../src/shopify/types.js";

const AES_KEY = Buffer.alloc(32, 7).toString("base64");
const DEFAULT_NOW = new Date("2026-06-01T12:00:00.000Z");

export const DEFAULT_PIECES: RepertoirePiece[] = [
	{ title: "Minuet in G", composer: "Bach", durationSeconds: 120 },
];

export type Phase2LineItemInput = ClassCheckoutLineItemInput & {
	classRegistrationId?: string;
};

export interface Phase2FixtureOptions {
	now?: Date;
	registrationOpensAt?: string | null;
	registrationClosesAt?: string | null;
}

class StubPaidOrders implements ShopifyPaidOrderReader {
	readonly values = new Map<string, ShopifyPaidOrder>();
	async readPaidOrderByGid(_context: unknown, orderGid: string) {
		return { value: this.values.get(orderGid) ?? null };
	}
	async listPaidOrdersSince() {
		return { value: [] as ShopifyPaidOrder[] };
	}
	async readOrderCustomerProfileByGid() {
		return { value: null };
	}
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

export async function createPhase2Fixture(options: Phase2FixtureOptions = {}) {
	let currentNow = options.now ?? DEFAULT_NOW;
	const nowFn = () => currentNow;
	const setNow = (next: Date) => {
		currentNow = next;
	};

	const organizations = new InMemoryOrganizationRepository(nowFn);
	const customers = new InMemoryCustomerAccountRepository();
	const checkout = new InMemoryCheckoutRepository(nowFn);
	const commerce = new InMemoryMembershipCommerceRepository(
		organizations,
		checkout,
		nowFn,
	);
	const registrations = new InMemoryClassRegistrationRepository();
	checkout.setClassRegistrationRepository(registrations);
	registrations.setLockRunner(withInMemoryCapacityLock);
	registrations.setBlockingCheckoutChecker((orgId, regId, intentId) =>
		checkout.hasBlockingCheckoutForRegistration(orgId, regId, intentId),
	);
	commerce.setClassRegistrationRepository(registrations);
	const registrationService = new ClassRegistrationService(registrations);
	const keyring = createTestKeyring();

	const organization = await organizations.createOrganization({
		name: "Phase 2 Festival Org",
		slug: "phase2-fest",
	});
	await organizations.updateOrganizationTimezone(organization.id, "UTC");
	await organizations.updateRegistrationAgeConfiguration({
		organizationId: organization.id,
		registrationAgeDate: "2026-06-01",
	});

	const storeDomain = "phase2-fest.myshopify.com";
	await organizations.upsertShopifyIntegration({
		organizationId: organization.id,
		storeDomain,
		clientId: "app-client",
		encryptedClientSecret: keyring.encrypt("app-secret", {
			organizationId: organization.id,
			purpose: "shopify-client-secret",
		}),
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
		encryptedClientSecret: keyring.encrypt("cust-secret", {
			organizationId: organization.id,
			purpose: SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
		}),
	});

	const division = await organizations.createDivision({
		organizationId: organization.id,
		displayName: "Piano",
		normalizedName: "piano",
	});
	const subtype = await organizations.createRegistrationCatalogValue({
		organizationId: organization.id,
		kind: "class_subtype",
		displayName: "Solo Piano",
		normalizedName: "solo-piano",
	});
	const festival = await organizations.createFestival({
		id: "fest-phase2",
		organizationId: organization.id,
		code: "PH2026",
		shortName: "phase2-2026",
		name: "Phase 2 Festival 2026",
		startDate: "2026-07-01",
		endDate: "2026-07-10",
		registrationOpensAt:
			options.registrationOpensAt !== undefined
				? options.registrationOpensAt
				: "2026-05-01T00:00:00.000Z",
		registrationClosesAt:
			options.registrationClosesAt !== undefined
				? options.registrationClosesAt
				: "2026-06-15T00:00:00.000Z",
	});
	await organizations.setPrimaryFestival(organization.id, festival.id);

	const sessionId = "sess-phase2-1";
	const shopifyCustomerGid = "gid://shopify/Customer/700";
	const { customer } = await customers.createCustomerSession({
		sessionId,
		organizationId: organization.id,
		shopifyCustomerGid,
		encryptedTokens: keyring.encrypt(
			JSON.stringify({ accessToken: "token", idToken: "id-token" }),
			{
				organizationId: organization.id,
				purpose: SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
			},
		),
		csrfToken: "csrf-phase2",
		integrationVersion: 1,
		createdAtIso: currentNow.toISOString(),
		lastSeenAtIso: currentNow.toISOString(),
		expiresAtIso: "2030-01-01T00:00:00.000Z",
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
		validUntilIso: "2026-12-31T00:00:00.000Z",
	});

	const teacherOffering = await organizations.createMembershipProductRecord({
		organizationId: organization.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/teacher-1",
		shopifyVariantGid: "gid://shopify/ProductVariant/teacher-1",
		productNameSnapshot: "Teacher Membership",
	});
	const teacherId = "teacher-phase2-1";
	organizations.setCustomerName(teacherId, "Teacher Elena");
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
		checkoutIntentId: "teacher-intent-1",
		shopifyOrderGid: "gid://shopify/Order/teacher-1",
		shopifyOrderLineGid: "gid://shopify/LineItem/teacher-1",
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
		status: "active",
		verifiedIdentityEmail: "teacher@example.com",
	});

	let cartSeq = 0;
	let classSeq = 0;
	const storefront: ClassCheckoutStorefront = {
		createCart: async () => {
			cartSeq += 1;
			return { shopifyCartId: `gid://shopify/Cart/${cartSeq}` };
		},
		checkout: async () => ({
			checkoutUrl: `https://${storeDomain}/checkouts/c-${cartSeq}`,
		}),
	};

	const ClassCheckoutCtor =
		ClassCheckoutService as unknown as Constructable<ClassCheckoutService>;
	const checkoutService = new ClassCheckoutCtor(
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
	const OrderProjectionCtor =
		ShopifyOrderProjectionService as unknown as Constructable<ShopifyOrderProjectionService>;
	const orderProjectionService = new OrderProjectionCtor(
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
	const adminActor = { actorType: "admin" as const, actorId: "admin-1" };
	const systemActor = { actorType: "system" as const, actorId: "seed-1" };

	async function addSubtype(opts: {
		displayName: string;
		normalizedName: string;
		requiredSubtypeId?: string | null;
	}) {
		return organizations.createRegistrationCatalogValue({
			organizationId: organization.id,
			kind: "class_subtype",
			displayName: opts.displayName,
			normalizedName: opts.normalizedName,
			requiredSubtypeId: opts.requiredSubtypeId ?? null,
		});
	}

	async function addClass(opts: {
		displayName: string;
		capacity: number;
		price?: string;
		collaborative?: boolean;
		classSubtypeId?: string;
	}): Promise<FestivalClassConfiguration> {
		classSeq += 1;
		const cls = await organizations.createFestivalClassConfiguration({
			organizationId: organization.id,
			festivalId: festival.id,
			displayName: opts.displayName,
			classSubtypeId: opts.classSubtypeId ?? subtype.id,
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
		registrations.registerClass(organization.id, cls.id, {
			festivalId: festival.id,
			capacity: opts.capacity,
			collaborative: opts.collaborative ?? false,
		});
		return cls;
	}

	async function fillClassCapacity(
		cls: FestivalClassConfiguration,
		count: number,
	): Promise<void> {
		const cents = Math.round(Number(cls.price) * 100);
		for (let i = 0; i < count; i += 1) {
			const suffix = `${cls.id}-${i}-${randomUUID().slice(0, 6)}`;
			await commerce.createClassEntitlement({
				organizationId: organization.id,
				festivalId: festival.id,
				festivalClassId: cls.id,
				parentCustomerId: `other-parent-${suffix}`,
				childId: `other-child-${suffix}`,
				checkoutIntentId: `other-intent-${suffix}`,
				shopifyOrderGid: `gid://shopify/Order/seed-${suffix}`,
				shopifyOrderLineGid: `gid://shopify/LineItem/seed-${suffix}`,
				paidAmountCents: cents,
				paidCurrencyCode: "USD",
				status: "confirmed",
			});
			await registrations.confirmVerifiedPayment({
				organizationId: organization.id,
				festivalId: festival.id,
				festivalClassId: cls.id,
				parentCustomerId: `other-parent-${suffix}`,
				childId: `other-child-${suffix}`,
				shopifyOrderGid: `gid://shopify/Order/seed-${suffix}`,
				shopifyOrderLineGid: `gid://shopify/LineItem/seed-${suffix}`,
				paidAmountCents: cents,
				paidCurrencyCode: "USD",
				actor: systemActor,
			});
		}
	}

	function makeLine(
		cls: FestivalClassConfiguration,
		overrides: Partial<Phase2LineItemInput> = {},
	): Phase2LineItemInput {
		return {
			festivalClassId: cls.id,
			childId: child.id,
			teacherId,
			pieces: DEFAULT_PIECES,
			...overrides,
		};
	}

	async function startCheckout(
		lineItems: Phase2LineItemInput[],
		idempotencyKey = randomUUID(),
	) {
		const input: StartClassCheckoutInput = {
			organizationId: organization.id,
			festivalId: festival.id,
			customerId: customer.id,
			sessionId,
			idempotencyKey,
			buyerAccessToken: "buyer-token",
			lineItems: lineItems as ClassCheckoutLineItemInput[],
		};
		return checkoutService.start(input);
	}

	async function startAndGetIntent(lineItems: Phase2LineItemInput[]) {
		const started = await startCheckout(lineItems);
		const intent = await checkout.findIntentByCorrelation(
			organization.id,
			started.correlationId,
		);
		if (!intent) throw new Error("Expected checkout intent.");
		return { started, intent };
	}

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
			fullyPaidAtIso: params.fullyPaidAtIso ?? currentNow.toISOString(),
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
			receivedAtIso: currentNow.toISOString(),
		});
		if (recorded.kind !== "accepted") {
			throw new Error(
				`Expected webhook delivery accepted, got ${recorded.kind}`,
			);
		}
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
	const createWaitlistReg = (cls: FestivalClassConfiguration) =>
		registrationService.createWaitlistRegistration(baseReg(cls));
	const createPromotedReg = async (cls: FestivalClassConfiguration) => {
		const wl = await createWaitlistReg(cls);
		return registrationService.offerWaitlistRegistration({
			organizationId: organization.id,
			registrationId: wl.registration.id,
			actor: adminActor,
		});
	};
	const getDecision = async (orderGid: string) =>
		(await commerce.listCustomerDecisions(organization.id, customer.id)).find(
			(d) => d.shopifyOrderGid === orderGid,
		);
	const registeredCount = async (classId: string) =>
		(await registrationService.getCapacitySummary(organization.id, classId))
			?.registeredCount ?? 0;

	return {
		organizations,
		customers,
		checkout,
		commerce,
		registrations,
		registrationService,
		checkoutService,
		orderProjectionService,
		organization,
		festival,
		subtype,
		customer,
		child,
		teacherId,
		parentActor,
		adminActor,
		setNow,
		addSubtype,
		addClass,
		fillClassCapacity,
		makeLine,
		startCheckout,
		startAndGetIntent,
		deliverPaidOrder,
		createDraftReg,
		createWaitlistReg,
		createPromotedReg,
		getDecision,
		registeredCount,
	};
}
