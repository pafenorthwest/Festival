import type {
	AuthenticatedUser,
	CanonicalWork,
	FestivalClassConfiguration,
} from "@festival/common";
import { Hono } from "hono";
import { createApp } from "../src/app.js";
import type { AuthVerifier } from "../src/auth/types.js";
import {
	CUSTOMER_SESSION_COOKIE,
	CustomerAccountService,
} from "../src/customer/customer-account-service.js";
import {
	ClassRegistrationService,
	InMemoryClassRegistrationRepository,
} from "../src/domains/class-registration/index.js";
import { InMemoryRepertoireRepository } from "../src/repertoire/repertoire-repository.js";
import { InMemoryAppUserRepository } from "../src/repo/in-memory-app-user-repository.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { buildCustomerRegistrationRoutes } from "../src/routes/customer/customer-registration.routes.js";
import {
	SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
	ShopifySecretKeyring,
} from "../src/shopify/encryption.js";
import { createPhase2Fixture } from "./domains/class-checkout/phase2-checkout-payment-fixture.js";

const AES_KEY = Buffer.alloc(32, 7).toString("base64");
export const PHASE3_ORIGIN = "https://festival.test";
export const PHASE3_CUSTOMER_HEADERS = {
	Cookie: `${CUSTOMER_SESSION_COOKIE}=sess-p3`,
	"X-CSRF-Token": "csrf-p3",
	Origin: PHASE3_ORIGIN,
	"Content-Type": "application/json",
};

function createKeyring(): ShopifySecretKeyring {
	const keyring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: AES_KEY }),
		"test",
	);
	if (!keyring) throw new Error("Failed to create test keyring.");
	return keyring;
}

export function makeCanonicalWork(
	overrides: Partial<CanonicalWork> & { id: string },
): CanonicalWork {
	return {
		organizationId: "org-1",
		title: "Default",
		displayTitle: "Default",
		normalizedTitle: "default",
		composerName: "Default Composer",
		isActive: true,
		classifications: ["solo"],
		createdAtIso: "2026-01-01T00:00:00.000Z",
		updatedAtIso: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

export function makeAdminClassRegRow(overrides: Record<string, unknown>) {
	return {
		festival_class_id: "cls-1",
		child_id: "ch-1",
		child_name: "Child",
		parent_customer_id: "p-1",
		parent_name: "Parent",
		parent_email: "p@test.com",
		parent_phone: null,
		queued_at: null,
		offered_at: null,
		registered_at: null,
		withdrawn_at: null,
		created_at: "2026-06-01T00:00:00.000Z",
		has_blocking_checkout: false,
		teacher_name: null,
		accompanist_name: null,
		repertoire_json: null,
		...overrides,
	};
}

export function patchRepertoirePieces(
	app: Hono,
	url: string,
	pieces: unknown[],
) {
	return app.request(url, {
		method: "PATCH",
		headers: PHASE3_CUSTOMER_HEADERS,
		body: JSON.stringify({ pieces }),
	});
}

export async function createMetadataHarness() {
	const f = await createPhase2Fixture();
	const keyring = createKeyring();
	const now = new Date("2026-06-01T12:00:00.000Z");
	await f.customers.createCustomerSession({
		sessionId: "sess-p3",
		organizationId: f.organization.id,
		shopifyCustomerGid: "gid://shopify/Customer/700",
		encryptedTokens: keyring.encrypt(
			JSON.stringify({
				accessToken: "buyer-tok",
				refreshToken: "refresh-tok",
				idToken: "id-tok",
				accessExpiresAtIso: "2030-01-01T00:00:00.000Z",
				issuer: "https://shopify.com/authentication/shop",
			}),
			{
				organizationId: f.organization.id,
				purpose: SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
			},
		),
		csrfToken: "csrf-p3",
		integrationVersion: 1,
		createdAtIso: now.toISOString(),
		lastSeenAtIso: now.toISOString(),
		expiresAtIso: "2030-01-01T00:00:00.000Z",
	});
	const repertoire = new InMemoryRepertoireRepository();
	const customerAccountService = new CustomerAccountService(
		f.customers,
		f.organizations,
		keyring,
		{
			publicOrigin: PHASE3_ORIGIN,
			now: () => now,
			repertoire,
			classRegistrations: f.registrationService,
		},
		f.commerce,
		f.checkout,
		repertoire,
	);
	const app = new Hono();
	app.route(
		"/organizations/:slug/customer",
		buildCustomerRegistrationRoutes({
			customerAccountService,
			classCheckoutService: f.checkoutService,
			classRegistrationService: f.registrationService,
		}),
	);
	return { f, repertoire, app };
}

export async function createBandedClass(
	f: Awaited<ReturnType<typeof createPhase2Fixture>>,
	opts: {
		displayName: string;
		divisionId: string;
		classSubtypeId: string;
		minimumAge: number;
		maximumAge: number;
	},
): Promise<FestivalClassConfiguration> {
	const cls = await f.organizations.createFestivalClassConfiguration({
		organizationId: f.organization.id,
		festivalId: f.festival.id,
		displayName: opts.displayName,
		classSubtypeId: opts.classSubtypeId,
		divisionId: opts.divisionId,
		minimumAge: opts.minimumAge,
		maximumAge: opts.maximumAge,
		price: "50.00",
		maximumPerformancePieces: 2,
		performanceMinutes: 10,
		capacity: 5,
		isActive: true,
		shopifyProductGid: `gid://shopify/Product/${opts.displayName}`,
		shopifyVariantGid: `gid://shopify/ProductVariant/${opts.displayName}`,
	});
	f.registrations.registerClass(f.organization.id, cls.id, {
		festivalId: f.festival.id,
		capacity: 5,
		collaborative: false,
	});
	return cls;
}

export async function seedConfirmedEntitlement(
	f: Awaited<ReturnType<typeof createPhase2Fixture>>,
	festivalClassId: string,
	suffix: string,
) {
	return f.commerce.createClassEntitlement({
		organizationId: f.organization.id,
		festivalId: f.festival.id,
		festivalClassId,
		parentCustomerId: f.customer.id,
		childId: f.child.id,
		checkoutIntentId: `intent-${suffix}`,
		shopifyOrderGid: `gid://shopify/Order/${suffix}`,
		shopifyOrderLineGid: `gid://shopify/LineItem/${suffix}`,
		paidAmountCents: 5000,
		paidCurrencyCode: "USD",
		status: "confirmed",
	});
}

export async function createAdminPhase3App(options?: {
	registrationClosesAt?: string;
	schema?: string;
}) {
	const now = new Date("2026-06-20T12:00:00.000Z");
	const repo = new InMemoryOrganizationRepository(() => now);
	if (options?.schema) Object.assign(repo, { schema: options.schema });
	const regRepo = new InMemoryClassRegistrationRepository();
	const registrationService = new ClassRegistrationService(regRepo);
	const org = await repo.createOrganization({
		name: "Phase 3 Org",
		slug: "phase3-org",
	});
	const adminUser: AuthenticatedUser = {
		uid: "admin-p3",
		email: "admin@phase3.test",
		displayName: "Phase 3 Admin",
	};
	const storedUser = await repo.upsertUser(adminUser);
	await repo.createMembership({
		organizationId: org.id,
		userId: storedUser.id,
		role: "Admin",
		origin: "creator",
	});
	const division = await repo.createDivision({
		organizationId: org.id,
		displayName: "Piano",
		normalizedName: "piano",
	});
	const subtype = await repo.createRegistrationCatalogValue({
		organizationId: org.id,
		kind: "class_subtype",
		displayName: "Chamber Ensemble",
		normalizedName: "chamber-ensemble",
		collaborative: true,
	});
	const festival = await repo.createFestival({
		id: "fest-p3",
		organizationId: org.id,
		code: "P32026",
		shortName: "p3-2026",
		name: "Phase 3 Festival",
		startDate: "2026-07-01",
		endDate: "2026-07-10",
		registrationOpensAt: "2026-05-01T00:00:00.000Z",
		registrationClosesAt:
			options?.registrationClosesAt ?? "2026-06-25T00:00:00.000Z",
	});
	const cls = await repo.createFestivalClassConfiguration({
		organizationId: org.id,
		festivalId: festival.id,
		displayName: "Chamber Piano",
		classSubtypeId: subtype.id,
		divisionId: division.id,
		minimumAge: 10,
		maximumAge: 14,
		price: "60.00",
		maximumPerformancePieces: 2,
		performanceMinutes: 12,
		capacity: 4,
		isActive: true,
	});
	regRepo.registerClass(org.id, cls.id, {
		festivalId: festival.id,
		capacity: 4,
		collaborative: true,
	});
	const authVerifier: AuthVerifier = {
		async verify(token: string) {
			if (token === "admin-token") return adminUser;
			throw new Error("Unauthorized");
		},
	};
	const { app } = await createApp({
		env: { port: 3000, trustProxyHeaders: false, publicOrigin: PHASE3_ORIGIN },
		repository: repo,
		appUserRepository: new InMemoryAppUserRepository(),
		authVerifier,
		classRegistrationRepository: regRepo,
		classRegistrationService: registrationService,
	});
	return { app, registrationService, org, festival, subtype, cls };
}
