import { randomUUID } from "node:crypto";
import type { AuthenticatedUser } from "@festival/common";
import { createApp } from "../../../src/app.js";
import type { AuthVerifier } from "../../../src/auth/types.js";
import { InMemoryCheckoutRepository } from "../../../src/checkout/checkout-repository.js";
import {
	ClassCheckoutService,
	type ClassCheckoutStorefront,
} from "../../../src/checkout/class-checkout-service.js";
import { InMemoryMembershipCommerceRepository } from "../../../src/commerce/membership-commerce-repository.js";
import { CustomerAccountService } from "../../../src/customer/customer-account-service.js";
import { InMemoryCustomerAccountRepository } from "../../../src/customer/in-memory-customer-account-repository.js";
import {
	ClassRegistrationService,
	InMemoryClassRegistrationRepository,
} from "../../../src/domains/class-registration/index.js";
import {
	EnsembleJoinRateLimiter,
	EnsembleRegistrationService,
	InMemoryEnsembleRegistrationRepository,
} from "../../../src/domains/ensemble-registration/index.js";
import { AppError } from "../../../src/errors/app-error.js";
import { InMemoryOrganizationRepository } from "../../../src/repo/in-memory-organization-repository.js";
import {
	SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
	ShopifySecretKeyring,
} from "../../../src/shopify/encryption.js";

export const PUBLIC_ORIGIN = "https://festival.example.com";

class FakeAuth implements AuthVerifier {
	constructor(private readonly users: Record<string, AuthenticatedUser>) {}

	async verify(token: string): Promise<AuthenticatedUser> {
		const user = this.users[token];
		if (!user) throw new AppError("Invalid auth token.", 401);
		return user;
	}
}

export async function createEnsembleServiceTestFixture(opts?: {
	nowMs?: number;
	maxJoinAttempts?: number;
}) {
	let currentNowMs = opts?.nowMs ?? Date.parse("2026-06-01T12:00:00.000Z");
	const nowFn = () => new Date(currentNowMs);
	const advanceMs = (ms: number) => {
		currentNowMs += ms;
	};

	const orgRepo = new InMemoryOrganizationRepository(nowFn);
	const organization = await orgRepo.createOrganization({
		name: "Pacific Festival",
		slug: "pafe-ens",
	});
	await orgRepo.updateOrganizationTimezone(organization.id, "UTC");
	await orgRepo.updateRegistrationAgeConfiguration({
		organizationId: organization.id,
		registrationAgeDate: "2026-09-01",
	});

	const keyring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: Buffer.alloc(32, 1).toString("base64") }),
		"test",
	);
	if (!keyring) throw new Error("Missing test keyring.");
	const enc = (
		value: string,
		purpose: Parameters<ShopifySecretKeyring["encrypt"]>[1]["purpose"],
	) => keyring.encrypt(value, { organizationId: organization.id, purpose });

	await orgRepo.upsertShopifyIntegration({
		organizationId: organization.id,
		storeDomain: "pafe-ens.myshopify.com",
		clientId: "app-client",
		encryptedClientSecret: enc("app-secret", "shopify-client-secret"),
		encryptedStorefrontPrivateToken: "storefront-token",
	});
	await orgRepo.updateShopifyVerification({
		organizationId: organization.id,
		verificationStatus: "ok",
		verifiedAtIso: nowFn().toISOString(),
		lastTestedAtIso: nowFn().toISOString(),
		verifiedShopGid: "gid://shopify/Shop/1",
		verifiedShopDomain: "pafe-ens.myshopify.com",
		grantedScopes: ["read_orders"],
		capabilities: {
			read_products: "missing",
			write_products: "missing",
			write_inventory: "missing",
			read_orders: "granted",
			write_orders: "disabled",
		},
	});

	const adminUser = await orgRepo.upsertUser({
		uid: "uid-admin",
		email: "admin@example.com",
		displayName: "Admin",
	});
	await orgRepo.createMembership({
		organizationId: organization.id,
		userId: adminUser.id,
		role: "Admin",
		origin: "creator",
	});

	const festival = await orgRepo.createFestival({
		id: "fest-ens-1",
		organizationId: organization.id,
		code: "FE26",
		shortName: "spring-2026",
		name: "Spring 2026",
		startDate: "2026-07-01",
		endDate: "2026-07-10",
		registrationOpensAt: "2026-05-01T00:00:00.000Z",
		registrationClosesAt: "2026-06-25T00:00:00.000Z",
	});
	await orgRepo.setPrimaryFestival(organization.id, festival.id);

	const division = await orgRepo.createDivision({
		organizationId: organization.id,
		displayName: "Strings",
		normalizedName: "strings",
	});
	const soloSubtype = await orgRepo.createRegistrationCatalogValue({
		organizationId: organization.id,
		kind: "class_subtype",
		displayName: "Solo",
		normalizedName: "solo",
		collaborative: false,
	});
	const ensembleSubtype = await orgRepo.createRegistrationCatalogValue({
		organizationId: organization.id,
		kind: "class_subtype",
		displayName: "Chamber Ensemble",
		normalizedName: "chamber-ensemble",
		collaborative: true,
	});

	const soloClass = await orgRepo.createFestivalClassConfiguration({
		organizationId: organization.id,
		festivalId: festival.id,
		displayName: "Strings Solo 8-13",
		classSubtypeId: soloSubtype.id,
		divisionId: division.id,
		minimumAge: 8,
		maximumAge: 13,
		price: "40.00",
		maximumPerformancePieces: 2,
		performanceMinutes: 10,
		capacity: 10,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/solo-1",
		shopifyVariantGid: "gid://shopify/ProductVariant/solo-1",
	});
	const se8To13 = await orgRepo.createFestivalClassConfiguration({
		organizationId: organization.id,
		festivalId: festival.id,
		displayName: "SE.8-13 Chamber Trio",
		classSubtypeId: ensembleSubtype.id,
		divisionId: division.id,
		minimumAge: 8,
		maximumAge: 13,
		minimumPerformers: 3,
		maximumPerformers: 6,
		price: "65.00",
		maximumPerformancePieces: 2,
		performanceMinutes: 15,
		capacity: 10,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/ens-8-13",
		shopifyVariantGid: "gid://shopify/ProductVariant/ens-8-13",
	});
	const se14To18 = await orgRepo.createFestivalClassConfiguration({
		organizationId: organization.id,
		festivalId: festival.id,
		displayName: "SE.14-18 Chamber Trio",
		classSubtypeId: ensembleSubtype.id,
		divisionId: division.id,
		minimumAge: 14,
		maximumAge: 18,
		minimumPerformers: 3,
		maximumPerformers: 6,
		price: "75.00",
		maximumPerformancePieces: 2,
		performanceMinutes: 20,
		capacity: 10,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/ens-14-18",
		shopifyVariantGid: "gid://shopify/ProductVariant/ens-14-18",
	});

	const customerRepo = new InMemoryCustomerAccountRepository();
	const integration = await customerRepo.upsertIntegration({
		organizationId: organization.id,
		storefrontDomain: "pafe-ens.myshopify.com",
		clientId: "cust-client",
		encryptedClientSecret: "unused",
	});

	async function createParentAndChild(params: {
		sessionId: string;
		csrfToken: string;
		name: string;
		email: string;
		phone: string;
		children: Array<{ displayName: string; age: number }>;
	}) {
		const { customer } = await customerRepo.createCustomerSession({
			sessionId: params.sessionId,
			organizationId: organization.id,
			shopifyCustomerGid: `gid://shopify/Customer/${randomUUID().slice(0, 8)}`,
			encryptedTokens: enc(
				JSON.stringify({ accessToken: "access-1", idToken: "id-1" }),
				SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
			),
			csrfToken: params.csrfToken,
			integrationVersion: integration.integrationVersion,
			createdAtIso: nowFn().toISOString(),
			lastSeenAtIso: nowFn().toISOString(),
			expiresAtIso: "2030-01-01T00:00:00.000Z",
		});
		await customerRepo.applyCustomerProfile({
			organizationId: organization.id,
			customerId: customer.id,
			source: "shopify",
			updatedAtIso: nowFn().toISOString(),
			profile: {
				name: params.name,
				email: params.email,
				phone: params.phone,
			},
		});
		const createdChildren = [];
		for (const c of params.children) {
			const child = await customerRepo.createChild({
				organizationId: organization.id,
				parentCustomerId: customer.id,
				displayName: c.displayName,
			});
			await customerRepo.createChildAgeSnapshot({
				organizationId: organization.id,
				childId: child.id,
				age: c.age,
				validUntilIso: new Date(
					nowFn().getTime() + 80 * 86_400_000,
				).toISOString(),
				createdAtIso: nowFn().toISOString(),
			});
			createdChildren.push(child);
		}
		return {
			customer,
			sessionId: params.sessionId,
			csrfToken: params.csrfToken,
			children: createdChildren,
		};
	}

	const parentA = await createParentAndChild({
		sessionId: "sess-a",
		csrfToken: "csrf-a",
		name: "Owner AliceMom",
		email: "alicemom@example.com",
		phone: "555-0101",
		children: [
			{ displayName: "Alice", age: 12 },
			{ displayName: "Amy", age: 11 },
		],
	});
	const parentB = await createParentAndChild({
		sessionId: "sess-b",
		csrfToken: "csrf-b",
		name: "Partner BobDad",
		email: "bobdad@example.com",
		phone: "555-0202",
		children: [
			{ displayName: "Ben", age: 13 },
			{ displayName: "Bella", age: 15 },
		],
	});
	const parentC = await createParentAndChild({
		sessionId: "sess-c",
		csrfToken: "csrf-c",
		name: "Outsider Carol",
		email: "carol@example.com",
		phone: "555-0303",
		children: [{ displayName: "Carl", age: 14 }],
	});

	const teacherOffering = await orgRepo.createMembershipProductRecord({
		organizationId: organization.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/tm-1",
		shopifyVariantGid: "gid://shopify/ProductVariant/tm-1",
		productNameSnapshot: "Teacher Membership",
	});
	const teacherGrant = await orgRepo.createEntitlementGrantSnapshot({
		organizationId: organization.id,
		customerId: "teacher-cust-1",
		entitlementClass: "teacher_membership",
		offeringId: teacherOffering.id,
		durationDays: 365,
		divisionId: division.id,
		divisionNameSnapshot: division.displayName,
		paidAmount: "50.00",
		paidCurrencyCode: "USD",
		checkoutIntentId: "intent-tm-1",
		shopifyOrderGid: "gid://shopify/Order/tm-1",
		shopifyOrderLineGid: "gid://shopify/LineItem/tm-1",
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
		status: "active",
		verifiedIdentityEmail: "teacher@example.com",
	});
	const accompGrant = await orgRepo.createAccompanistMembershipGrant({
		organizationId: organization.id,
		customerId: "accomp-cust-1",
		normalizedEmail: "accomp@example.com",
		offeringNameSnapshot: "Accompanist Membership",
		source: "accompanist_form",
		contact: {
			name: "Accomp Pianist",
			email: "accomp@example.com",
			phone: "555-0999",
			city: "Seattle",
		},
		divisions: [
			{ divisionId: division.id, divisionName: division.displayName },
		],
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
	});

	const regRepo = new InMemoryClassRegistrationRepository();
	regRepo.registerClass(organization.id, soloClass.id, {
		festivalId: festival.id,
		capacity: 10,
		collaborative: false,
	});
	regRepo.registerClass(organization.id, se8To13.id, {
		festivalId: festival.id,
		capacity: 10,
		collaborative: true,
	});
	regRepo.registerClass(organization.id, se14To18.id, {
		festivalId: festival.id,
		capacity: 10,
		collaborative: true,
	});

	const checkoutRepo = new InMemoryCheckoutRepository(nowFn, regRepo);
	const commerceRepo = new InMemoryMembershipCommerceRepository(
		orgRepo,
		checkoutRepo,
		nowFn,
		regRepo,
	);
	const ensembleRepo = new InMemoryEnsembleRegistrationRepository({
		findRegistration: (orgId, regId) => {
			const rec = regRepo.snapshotState().records.get(regId);
			return rec && rec.organizationId === orgId ? rec : null;
		},
	});
	regRepo.setEnsembleHooks(ensembleRepo);
	regRepo.setBlockingCheckoutChecker((orgId, regId, intentId) =>
		checkoutRepo.hasBlockingCheckoutForRegistration(orgId, regId, intentId),
	);
	checkoutRepo.setEnsembleRegistrationRepository(
		ensembleRepo,
		(orgId, festId, clsId) =>
			orgRepo.findFestivalClassConfigurationById(orgId, festId, clsId),
	);

	let cartSeq = 0;
	const storefront: ClassCheckoutStorefront = {
		createCart: async () => ({
			shopifyCartId: `gid://shopify/Cart/${++cartSeq}`,
		}),
		checkout: async () => ({
			checkoutUrl: `https://pafe-ens.myshopify.com/checkouts/c-${cartSeq}`,
		}),
	};

	const classRegistrationService = new ClassRegistrationService(regRepo);
	const joinRateLimiter = new EnsembleJoinRateLimiter({
		maxAttempts: opts?.maxJoinAttempts ?? 10,
		windowMs: 60_000,
		now: () => currentNowMs,
	});
	const ensembleService = new EnsembleRegistrationService({
		ensembles: ensembleRepo,
		classRegistrations: classRegistrationService,
		organizations: orgRepo,
		customers: customerRepo,
		checkout: checkoutRepo,
		joinRateLimiter,
		now: nowFn,
	});
	const classCheckoutService = new ClassCheckoutService(
		orgRepo,
		customerRepo,
		checkoutRepo,
		storefront,
		commerceRepo,
		nowFn,
		undefined,
		undefined,
		regRepo,
		ensembleRepo,
	);
	const customerAccountService = new CustomerAccountService(
		customerRepo,
		orgRepo,
		keyring,
		{ publicOrigin: PUBLIC_ORIGIN, now: nowFn },
		commerceRepo,
		checkoutRepo,
	);

	const authVerifier = new FakeAuth({
		admin: {
			uid: "uid-admin",
			email: "admin@example.com",
			displayName: "Admin",
		},
	});

	const { app } = await createApp({
		repository: orgRepo,
		authVerifier,
		customerAccountService,
		checkoutRepository: checkoutRepo,
		commerceRepository: commerceRepo,
		classRegistrationRepository: regRepo,
		classRegistrationService,
		ensembleRegistrationRepository: ensembleRepo,
		ensembleRegistrationService: ensembleService,
		classCheckoutService,
	});

	return {
		app,
		orgRepo,
		customerRepo,
		checkoutRepo,
		commerceRepo,
		regRepo,
		classRegistrationService,
		ensembleRepo,
		ensembleService,
		classCheckoutService,
		joinRateLimiter,
		organization,
		festival,
		division,
		soloSubtype,
		ensembleSubtype,
		soloClass,
		se8To13,
		se14To18,
		teacherGrant,
		accompGrant,
		customerAccountService,
		parentA,
		parentB,
		parentC,
		nowFn,
		advanceMs,
	};
}
