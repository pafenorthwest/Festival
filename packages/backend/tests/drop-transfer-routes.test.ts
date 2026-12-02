import { describe, expect, it } from "bun:test";
import type { AuthenticatedUser } from "@festival/common";
import { createApp } from "../src/app.js";
import type { AuthVerifier } from "../src/auth/types.js";
import {
	CUSTOMER_SESSION_COOKIE,
	CustomerAccountService,
} from "../src/customer/customer-account-service.js";
import { InMemoryCustomerAccountRepository } from "../src/customer/in-memory-customer-account-repository.js";
import { AppError } from "../src/errors/app-error.js";
import { InMemoryRegistrationChangeRepository } from "../src/registration/registration-change-repository.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { ShopifySecretKeyring } from "../src/shopify/encryption.js";

const PUBLIC_ORIGIN = "https://festival.example.com";
const CUSTOMER_CSRF = "customer-csrf";

class FakeAuth implements AuthVerifier {
	constructor(private readonly users: Record<string, AuthenticatedUser>) {}

	async verify(token: string): Promise<AuthenticatedUser> {
		const user = this.users[token];
		if (!user) throw new AppError("Invalid auth token.", 401);
		return user;
	}
}

async function setupContext(enableDropTransfer?: boolean) {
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

	const changesRepo = new InMemoryRegistrationChangeRepository();
	const customerRepo = new InMemoryCustomerAccountRepository();
	const integration = await customerRepo.upsertIntegration({
		organizationId: organization.id,
		storefrontDomain: "shop.myshopify.com",
		clientId: "client",
		encryptedClientSecret: "unused",
	});
	const now = new Date();
	await customerRepo.createCustomerSession({
		sessionId: "valid-token",
		organizationId: organization.id,
		shopifyCustomerGid: "gid://shopify/Customer/1",
		encryptedTokens: "unused",
		csrfToken: CUSTOMER_CSRF,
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
	const customerAccountService = new CustomerAccountService(
		customerRepo,
		orgRepo,
		keyring,
		{ publicOrigin: PUBLIC_ORIGIN, now: () => now },
	);

	const authVerifier = new FakeAuth({
		admin: {
			uid: "uid-admin",
			email: "admin@example.com",
			displayName: "Admin",
		},
	});

	const { app } = await createApp({
		...(enableDropTransfer !== undefined ? { enableDropTransfer } : {}),
		repository: orgRepo,
		authVerifier,
		customerAccountService,
		registrationChangeRepository: changesRepo,
	});

	return { app, changesRepo, organization, festival };
}

describe("Retired Drop and Transfer HTTP Endpoints", () => {
	it("returns 404 for retired customer and admin drop/transfer routes even if enableDropTransfer is true", async () => {
		const { app, organization, festival } = await setupContext(true);

		for (const action of ["drop", "transfer"]) {
			const customerRes = await app.request(
				`/api/organizations/${organization.slug}/customer/class-registrations/reg-1/${action}`,
				{
					method: "POST",
					headers: {
						Cookie: `${CUSTOMER_SESSION_COOKIE}=valid-token`,
						"X-CSRF-Token": CUSTOMER_CSRF,
						Origin: PUBLIC_ORIGIN,
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ reason: "legacy" }),
				},
			);
			expect(customerRes.status).toBe(404);

			const adminRes = await app.request(
				`/api/organizations/${organization.slug}/festivals/${festival.shortName}/registrations/reg-1/${action}`,
				{
					method: "POST",
					headers: {
						Authorization: "Bearer admin",
						"Content-Type": "application/json",
					},
					body: JSON.stringify({ reason: "legacy" }),
				},
			);
			expect(adminRes.status).toBe(404);
		}
	});

	it("preserves read-only GET change-log unconditionally for historical audit records", async () => {
		const { app, changesRepo, organization, festival } =
			await setupContext(false);

		await changesRepo.createChangeLog({
			id: "log-1",
			organizationId: organization.id,
			festivalId: festival.id,
			classEntitlementId: "ent-legacy-1",
			action: "drop",
			actorUid: "uid-admin",
			actorRole: "admin",
			previousState: { status: "confirmed", festivalClassId: "class-1" },
			newState: { status: "cancelled", festivalClassId: null },
			reason: "Historical audit record",
		});

		const res = await app.request(
			`/api/organizations/${organization.slug}/festivals/${festival.shortName}/registrations/ent-legacy-1/change-log`,
			{
				method: "GET",
				headers: { Authorization: "Bearer admin" },
			},
		);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.changeLogs).toHaveLength(1);
		expect(body.changeLogs[0].action).toBe("drop");
		expect(body.changeLogs[0].reason).toBe("Historical audit record");
	});
});
