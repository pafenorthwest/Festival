import { describe, expect, it } from "bun:test";
import type { AuthenticatedUser } from "@festival/common";
import { createApp } from "../../../src/app.js";
import type { AuthVerifier } from "../../../src/auth/types.js";
import { InMemoryCheckoutRepository } from "../../../src/checkout/checkout-repository.js";
import { InMemoryMembershipCommerceRepository } from "../../../src/commerce/membership-commerce-repository.js";
import {
	CUSTOMER_SESSION_COOKIE,
	CustomerAccountService,
} from "../../../src/customer/customer-account-service.js";
import { InMemoryCustomerAccountRepository } from "../../../src/customer/in-memory-customer-account-repository.js";
import { CustomerRegistrationQueryService } from "../../../src/domains/class-checkout/index.js";
import {
	ClassRegistrationService,
	InMemoryClassRegistrationRepository,
} from "../../../src/domains/class-registration/index.js";
import { AppError } from "../../../src/errors/app-error.js";
import { InMemoryRegistrationChangeRepository } from "../../../src/registration/registration-change-repository.js";
import { InMemoryOrganizationRepository } from "../../../src/repo/in-memory-organization-repository.js";
import { ShopifySecretKeyring } from "../../../src/shopify/encryption.js";

const PUBLIC_ORIGIN = "https://festival.example.com";
const OWNER_CSRF = "owner-csrf";
const OTHER_CSRF = "other-csrf";

class FakeAuth implements AuthVerifier {
	constructor(private readonly users: Record<string, AuthenticatedUser>) {}

	async verify(token: string): Promise<AuthenticatedUser> {
		const user = this.users[token];
		if (!user) throw new AppError("Invalid auth token.", 401);
		return user;
	}
}

async function setupRouteTestContext() {
	const orgRepo = new InMemoryOrganizationRepository();
	const organization = await orgRepo.createOrganization({
		name: "Pacific Festival",
		slug: "pafe",
	});
	const festival = await orgRepo.createFestival({
		id: "fest-1",
		organizationId: organization.id,
		code: "PAFE26",
		shortName: "spring-2026",
		name: "Spring 2026",
		startDate: "2026-05-01",
		endDate: "2026-05-10",
	});
	const otherFestival = await orgRepo.createFestival({
		id: "fest-2",
		organizationId: organization.id,
		code: "PAFE27",
		shortName: "fall-2026",
		name: "Fall 2026",
		startDate: "2026-10-01",
		endDate: "2026-10-10",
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

	const regRepo = new InMemoryClassRegistrationRepository();
	regRepo.registerClass(organization.id, "class-collab", {
		festivalId: festival.id,
		capacity: 1,
		collaborative: true,
	});
	regRepo.registerClass(organization.id, "class-solo", {
		festivalId: festival.id,
		capacity: 1,
		collaborative: false,
	});
	const regService = new ClassRegistrationService(regRepo);
	const changesRepo = new InMemoryRegistrationChangeRepository();

	const customerRepo = new InMemoryCustomerAccountRepository();
	const integration = await customerRepo.upsertIntegration({
		organizationId: organization.id,
		storefrontDomain: "shop.myshopify.com",
		clientId: "client",
		encryptedClientSecret: "unused",
	});
	const now = new Date();
	const { customer: owner } = await customerRepo.createCustomerSession({
		sessionId: "owner-token",
		organizationId: organization.id,
		shopifyCustomerGid: "gid://shopify/Customer/1",
		encryptedTokens: "unused",
		csrfToken: OWNER_CSRF,
		integrationVersion: integration.integrationVersion,
		createdAtIso: now.toISOString(),
		lastSeenAtIso: now.toISOString(),
		expiresAtIso: new Date(now.getTime() + 86_400_000).toISOString(),
	});
	const { customer: otherCustomer } = await customerRepo.createCustomerSession({
		sessionId: "other-token",
		organizationId: organization.id,
		shopifyCustomerGid: "gid://shopify/Customer/2",
		encryptedTokens: "unused",
		csrfToken: OTHER_CSRF,
		integrationVersion: integration.integrationVersion,
		createdAtIso: now.toISOString(),
		lastSeenAtIso: now.toISOString(),
		expiresAtIso: new Date(now.getTime() + 86_400_000).toISOString(),
	});

	const keyring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: Buffer.alloc(32, 1).toString("base64") }),
		"test",
	);
	if (!keyring) throw new Error("Missing test keyring.");
	const checkoutRepo = new InMemoryCheckoutRepository();
	const commerceRepo = new InMemoryMembershipCommerceRepository(
		orgRepo,
		checkoutRepo,
		() => now,
	);
	const customerAccountService = new CustomerAccountService(
		customerRepo,
		orgRepo,
		keyring,
		{ publicOrigin: PUBLIC_ORIGIN, now: () => now },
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
		classRegistrationRepository: regRepo,
		classRegistrationService: regService,
		registrationChangeRepository: changesRepo,
	});

	return {
		app,
		orgRepo,
		customerRepo,
		commerceRepo,
		checkoutRepo,
		organization,
		festival,
		otherFestival,
		owner,
		otherCustomer,
		regRepo,
		regService,
		changesRepo,
		now,
	};
}

describe("Class Registration Lifecycle Routes", () => {
	it("returns 404 for retired legacy drop and transfer routes on both admin and customer surfaces", async () => {
		const ctx = await setupRouteTestContext();

		for (const action of ["drop", "transfer"]) {
			const adminRes = await ctx.app.request(
				`/api/organizations/${ctx.organization.slug}/festivals/${ctx.festival.shortName}/registrations/reg-1/${action}`,
				{
					method: "POST",
					headers: {
						Authorization: "Bearer admin",
						"Content-Type": "application/json",
					},
					body: JSON.stringify({}),
				},
			);
			expect(adminRes.status).toBe(404);

			const customerRes = await ctx.app.request(
				`/api/organizations/${ctx.organization.slug}/customer/class-registrations/reg-1/${action}`,
				{
					method: "POST",
					headers: {
						Cookie: `${CUSTOMER_SESSION_COOKIE}=owner-token`,
						"X-CSRF-Token": OWNER_CSRF,
						Origin: PUBLIC_ORIGIN,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({}),
				},
			);
			expect(customerRes.status).toBe(404);
		}
	});

	it("handles admin promote, reverse-offer, withdraw, transitions, and preserves read-only change-log", async () => {
		const ctx = await setupRouteTestContext();
		const created = await ctx.regService.createWaitlistRegistration({
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			festivalClassId: "class-solo",
			parentCustomerId: ctx.owner.id,
			childId: "child-1",
			actor: { actorType: "parent", actorId: ctx.owner.id },
		});
		const regId = created.registration.id;
		const adminBase = `/api/organizations/${ctx.organization.slug}/festivals/${ctx.festival.shortName}/registrations/${regId}`;

		// Festival scope check: wrong festival returns 404
		const wrongFestRes = await ctx.app.request(
			`/api/organizations/${ctx.organization.slug}/festivals/${ctx.otherFestival.shortName}/registrations/${regId}/promote`,
			{
				method: "POST",
				headers: {
					Authorization: "Bearer admin",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ reason: "Wrong festival" }),
			},
		);
		expect(wrongFestRes.status).toBe(404);

		// Promote (offer)
		const promoteRes = await ctx.app.request(`${adminBase}/promote`, {
			method: "POST",
			headers: {
				Authorization: "Bearer admin",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ reason: "Spot opened" }),
		});
		expect(promoteRes.status).toBe(200);
		const promoted = await promoteRes.json();
		expect(promoted.registration.state).toBe("available_for_registration");

		// Reverse offer
		const reverseRes = await ctx.app.request(`${adminBase}/reverse-offer`, {
			method: "POST",
			headers: {
				Authorization: "Bearer admin",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ reason: "Offered in error" }),
		});
		expect(reverseRes.status).toBe(200);
		const reversed = await reverseRes.json();
		expect(reversed.registration.state).toBe("waitlist");

		// Withdraw
		const withdrawRes = await ctx.app.request(`${adminBase}/withdraw`, {
			method: "POST",
			headers: {
				Authorization: "Bearer admin",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ reason: "Admin withdrawal" }),
		});
		expect(withdrawRes.status).toBe(200);
		const withdrawn = await withdrawRes.json();
		expect(withdrawn.registration.state).toBe("withdrawn");

		// Transitions list
		const transRes = await ctx.app.request(`${adminBase}/transitions`, {
			method: "GET",
			headers: { Authorization: "Bearer admin" },
		});
		expect(transRes.status).toBe(200);
		const transBody = await transRes.json();
		expect(
			transBody.transitions.map((t: { toState: string }) => t.toState),
		).toEqual([
			"waitlist",
			"available_for_registration",
			"waitlist",
			"withdrawn",
		]);

		// Preserved read-only change-log
		await ctx.changesRepo.createChangeLog({
			id: "log-audit-1",
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			classEntitlementId: regId,
			action: "drop",
			actorUid: "uid-admin",
			actorRole: "admin",
			previousState: { status: "confirmed", festivalClassId: "class-solo" },
			newState: { status: "cancelled", festivalClassId: null },
			reason: "Legacy audit",
		});
		const logRes = await ctx.app.request(`${adminBase}/change-log`, {
			method: "GET",
			headers: { Authorization: "Bearer admin" },
		});
		expect(logRes.status).toBe(200);
		const logBody = await logRes.json();
		expect(logBody.changeLogs).toHaveLength(1);
		expect(logBody.changeLogs[0].reason).toBe("Legacy audit");
	});

	it("enforces required reason on admin discard and succeeds with a reason", async () => {
		const ctx = await setupRouteTestContext();
		const draft = await ctx.regService.createDraft({
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			festivalClassId: "class-collab",
			parentCustomerId: ctx.owner.id,
			childId: "child-2",
			actor: { actorType: "parent", actorId: ctx.owner.id },
		});
		const discardPath = `/api/organizations/${ctx.organization.slug}/festivals/${ctx.festival.shortName}/registrations/${draft.registration.id}/discard`;

		const missingReasonRes = await ctx.app.request(discardPath, {
			method: "POST",
			headers: {
				Authorization: "Bearer admin",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({}),
		});
		expect(missingReasonRes.status).toBe(400);

		const okRes = await ctx.app.request(discardPath, {
			method: "POST",
			headers: {
				Authorization: "Bearer admin",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ reason: "Stale draft cleanup" }),
		});
		expect(okRes.status).toBe(200);
		const body = await okRes.json();
		expect(body.registration.state).toBe("discarded");
	});

	it("handles customer withdraw and discard with owner check (403 non-owner) and CSRF enforcement", async () => {
		const ctx = await setupRouteTestContext();
		const draft = await ctx.regService.createDraft({
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			festivalClassId: "class-collab",
			parentCustomerId: ctx.owner.id,
			childId: "child-draft",
			actor: { actorType: "parent", actorId: ctx.owner.id },
		});
		const waitlist = await ctx.regService.createWaitlistRegistration({
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			festivalClassId: "class-solo",
			parentCustomerId: ctx.owner.id,
			childId: "child-wl",
			actor: { actorType: "parent", actorId: ctx.owner.id },
		});

		const base = `/api/organizations/${ctx.organization.slug}/customer/class-registrations`;

		// CSRF missing -> 403
		const noCsrfRes = await ctx.app.request(
			`${base}/${waitlist.registration.id}/withdraw`,
			{
				method: "POST",
				headers: {
					Cookie: `${CUSTOMER_SESSION_COOKIE}=owner-token`,
					Origin: PUBLIC_ORIGIN,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({}),
			},
		);
		expect(noCsrfRes.status).toBe(403);

		// Non-owner withdraw -> 403
		const nonOwnerWithdraw = await ctx.app.request(
			`${base}/${waitlist.registration.id}/withdraw`,
			{
				method: "POST",
				headers: {
					Cookie: `${CUSTOMER_SESSION_COOKIE}=other-token`,
					"X-CSRF-Token": OTHER_CSRF,
					Origin: PUBLIC_ORIGIN,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({}),
			},
		);
		expect(nonOwnerWithdraw.status).toBe(403);

		// Non-owner discard -> 403
		const nonOwnerDiscard = await ctx.app.request(
			`${base}/${draft.registration.id}/discard`,
			{
				method: "POST",
				headers: {
					Cookie: `${CUSTOMER_SESSION_COOKIE}=other-token`,
					"X-CSRF-Token": OTHER_CSRF,
					Origin: PUBLIC_ORIGIN,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({}),
			},
		);
		expect(nonOwnerDiscard.status).toBe(403);

		// Owner withdraw -> 200
		const ownerWithdraw = await ctx.app.request(
			`${base}/${waitlist.registration.id}/withdraw`,
			{
				method: "POST",
				headers: {
					Cookie: `${CUSTOMER_SESSION_COOKIE}=owner-token`,
					"X-CSRF-Token": OWNER_CSRF,
					Origin: PUBLIC_ORIGIN,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ reason: "Schedule conflict" }),
			},
		);
		expect(ownerWithdraw.status).toBe(200);
		expect((await ownerWithdraw.json()).registration.state).toBe("withdrawn");

		// Owner discard -> 200
		const ownerDiscard = await ctx.app.request(
			`${base}/${draft.registration.id}/discard`,
			{
				method: "POST",
				headers: {
					Cookie: `${CUSTOMER_SESSION_COOKIE}=owner-token`,
					"X-CSRF-Token": OWNER_CSRF,
					Origin: PUBLIC_ORIGIN,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({}),
			},
		);
		expect(ownerDiscard.status).toBe(200);
		expect((await ownerDiscard.json()).registration.state).toBe("discarded");
	});

	it("excludes discarded drafts from listByParent and customer/class-registrations while preserving findById and transition history", async () => {
		const ctx = await setupRouteTestContext();
		const draft = await ctx.regService.createDraft({
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			festivalClassId: "class-collab",
			parentCustomerId: ctx.owner.id,
			childId: "child-1",
			actor: { actorType: "parent", actorId: ctx.owner.id },
		});
		const waitlist = await ctx.regService.createWaitlistRegistration({
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			festivalClassId: "class-solo",
			parentCustomerId: ctx.owner.id,
			childId: "child-1",
			actor: { actorType: "parent", actorId: ctx.owner.id },
		});

		const base = `/api/organizations/${ctx.organization.slug}/customer/class-registrations`;
		const discardRes = await ctx.app.request(
			`${base}/${draft.registration.id}/discard`,
			{
				method: "POST",
				headers: {
					Cookie: `${CUSTOMER_SESSION_COOKIE}=owner-token`,
					"X-CSRF-Token": OWNER_CSRF,
					Origin: PUBLIC_ORIGIN,
					"Content-Type": "application/json",
				},
				body: JSON.stringify({}),
			},
		);
		expect(discardRes.status).toBe(200);

		// Excluded from normal family listByParent, but preserved for ID/audit lookup
		const parentRegs = await ctx.regService.listByParent(
			ctx.organization.id,
			ctx.owner.id,
			ctx.festival.id,
		);
		expect(parentRegs.map((r) => r.id)).toEqual([waitlist.registration.id]);

		const preserved = await ctx.regService.findById(
			ctx.organization.id,
			draft.registration.id,
		);
		expect(preserved?.state).toBe("discarded");
		expect(preserved?.discardedAt).not.toBeNull();
		const history = await ctx.regService.listTransitions(
			ctx.organization.id,
			draft.registration.id,
		);
		expect(history.map((t) => `${t.fromState ?? "*"}->${t.toState}`)).toEqual([
			"*->draft",
			"draft->discarded",
		]);

		// Seed confirmed + discarded (represented as revoked) entitlements in commerce repo
		await ctx.commerceRepo.createClassEntitlement({
			id: "ent-confirmed",
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			festivalClassId: "class-solo",
			parentCustomerId: ctx.owner.id,
			childId: "child-1",
			checkoutIntentId: "intent-1",
			shopifyOrderGid: "gid://shopify/Order/1",
			shopifyOrderLineGid: "gid://shopify/LineItem/1",
			paidAmountCents: 3500,
			paidCurrencyCode: "USD",
			status: "confirmed",
		});
		await ctx.commerceRepo.createClassEntitlement({
			id: draft.registration.id,
			organizationId: ctx.organization.id,
			festivalId: ctx.festival.id,
			festivalClassId: "class-collab",
			parentCustomerId: ctx.owner.id,
			childId: "child-1",
			checkoutIntentId: "intent-discarded",
			shopifyOrderGid: "gid://shopify/Order/discarded",
			shopifyOrderLineGid: "gid://shopify/LineItem/discarded",
			paidAmountCents: 0,
			paidCurrencyCode: "USD",
			status: "revoked",
		});

		// Route GET .../customer/class-registrations excludes discarded/revoked
		const routeListRes = await ctx.app.request(base, {
			headers: {
				Cookie: `${CUSTOMER_SESSION_COOKIE}=owner-token`,
			},
		});
		expect(routeListRes.status).toBe(200);
		const routeBody = (await routeListRes.json()) as {
			registrations: Array<{ entitlement: { id: string } }>;
		};
		const routeIds = routeBody.registrations.map((r) => r.entitlement.id);
		expect(routeIds).toEqual([waitlist.registration.id, "ent-confirmed"]);
		expect(routeIds).not.toContain(draft.registration.id);

		// Port-backed CustomerRegistrationQueryService also excludes discarded/revoked
		const queryService = new CustomerRegistrationQueryService({
			organizations: ctx.orgRepo,
			catalog: ctx.orgRepo,
			customers: ctx.customerRepo,
			teachers: ctx.orgRepo,
			commerce: ctx.commerceRepo,
			checkout: ctx.checkoutRepo,
			now: () => ctx.now,
		});
		const portRes = await queryService.listClassRegistrations(
			ctx.organization.slug,
			"owner-token",
			ctx.festival.shortName,
		);
		expect(portRes.registrations.map((r) => r.entitlement.id)).toEqual([
			"ent-confirmed",
		]);
	});
});
