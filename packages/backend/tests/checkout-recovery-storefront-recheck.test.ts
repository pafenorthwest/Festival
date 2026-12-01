import { describe, expect, it, spyOn } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { TEACHER_MEMBERSHIP_ENTITLEMENT_CLASS } from "@festival/common";
import { InMemoryCheckoutRecoveryRepository } from "../src/checkout/checkout-recovery-repository.js";
import {
	CheckoutRecoveryService,
	InMemoryCheckoutRecoveryAuditLogger,
} from "../src/checkout/checkout-recovery-service.js";
import { InMemoryCheckoutRepository } from "../src/checkout/checkout-repository.js";
import type { MembershipCheckoutStorefront } from "../src/checkout/membership-checkout-service.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";

const recoveryNow = () => new Date("2026-09-27T12:00:00.000Z");

async function setupMembershipRecovery() {
	const orgRepo = new InMemoryOrganizationRepository();
	const recoveryRepo = new InMemoryCheckoutRecoveryRepository();
	const checkoutRepo = new InMemoryCheckoutRepository(recoveryNow);
	const auditLogger = new InMemoryCheckoutRecoveryAuditLogger();

	const org = await orgRepo.createOrganization({
		name: "Pacific Music Festival",
		slug: "pafe",
	});
	const division = await orgRepo.createDivision({
		organizationId: org.id,
		displayName: "Senior Strings",
		normalizedName: "senior-strings",
	});
	const offering = await orgRepo.createMembershipProductRecord({
		organizationId: org.id,
		entitlementClass: TEACHER_MEMBERSHIP_ENTITLEMENT_CLASS,
		durationDays: 365,
		shopifyProductGid: "gid://shopify/Product/1",
		shopifyVariantGid: "gid://shopify/ProductVariant/1",
		productNameSnapshot: "Teacher Membership",
		isActive: true,
	});
	await orgRepo.upsertShopifyIntegration({
		organizationId: org.id,
		storeDomain: "store.myshopify.com",
		clientId: "client-id",
		encryptedClientSecret: "secret",
	});

	const storefront: MembershipCheckoutStorefront = {
		async createCart() {
			return { shopifyCartId: "gid://shopify/Cart/100" };
		},
		async checkout(input) {
			const domain =
				input.expectedStorefrontBinding?.shopDomain ?? "store.myshopify.com";
			return { checkoutUrl: `https://${domain}/checkout/c100` };
		},
	};

	const service = new CheckoutRecoveryService({
		recoveryRepository: recoveryRepo,
		organizationRepository: orgRepo,
		auditLogger,
		checkoutRepository: checkoutRepo,
		storefront,
		now: recoveryNow,
	});

	const rawToken = "test-token-storefront-recheck";
	const tokenHash = createHash("sha256").update(rawToken).digest("hex");
	const customerId = "cust-1";
	const session = {
		sessionId: "sess-resumed",
		integrationVersion: 1,
		buyerAccessToken: "token-buyer",
	};
	const source = await checkoutRepo.createIntent({
		organizationId: org.id,
		customerId,
		sessionId: "sess-source",
		idempotencyKey: `idem-${randomUUID()}`,
		intentType: "membership",
		offeringId: offering.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		shopifyProductGid: "gid://shopify/Product/1",
		shopifyVariantGid: "gid://shopify/ProductVariant/1",
		divisionId: division.id,
		divisionNameSnapshot: "Senior Strings",
		staffAccessConsent: true,
		amount: "50.00",
		currencyCode: "USD",
		expiresAtIso: "2030-01-01T00:00:00.000Z",
	});
	if (source.kind !== "created") throw new Error("setup failed");
	recoveryRepo.addIntent(source.intent);
	const request = await recoveryRepo.createRecoveryRequest({
		organizationId: org.id,
		sourceCheckoutIntentId: source.intent.id,
		customerId,
		tokenHash,
		requestedByActorUid: "admin-1",
		expiresAtIso: "2030-01-01T00:00:00.000Z",
	});

	return {
		org,
		orgRepo,
		recoveryRepo,
		checkoutRepo,
		auditLogger,
		storefront,
		resume: () =>
			service.resumeCustomerCheckout(org.slug, rawToken, customerId, session),
		getRequest: () =>
			recoveryRepo.findRecoveryRequestByTokenHash(tokenHash, org.id),
		getReplacement: () =>
			checkoutRepo.getOutcome({
				organizationId: org.id,
				customerId,
				sessionId: session.sessionId,
				idempotencyKey: `recovery:${request.id}`,
			}),
	};
}

describe("CheckoutRecoveryService - Issue #454 Storefront binding recheck at commit", () => {
	it("rejects with 503 and allows a single concurrent retry when storeDomain changes right before commit", async () => {
		const ctx = await setupMembershipRecovery();
		const realComplete = ctx.recoveryRepo.completeRecoveryCheckout.bind(
			ctx.recoveryRepo,
		);
		spyOn(ctx.recoveryRepo, "completeRecoveryCheckout").mockImplementationOnce(
			async (...args) => {
				await ctx.orgRepo.upsertShopifyIntegration({
					organizationId: ctx.org.id,
					storeDomain: "renamed.myshopify.com",
					clientId: "client-id",
					encryptedClientSecret: "updated-secret",
				});
				return realComplete(...args);
			},
		);

		await expect(ctx.resume()).rejects.toMatchObject({
			status: 503,
			code: "checkout_retryable_upstream",
		});
		expect(await ctx.getRequest()).toMatchObject({
			status: "pending",
			consumedAtIso: null,
		});
		const replacement = await ctx.getReplacement();
		expect(replacement).toMatchObject({
			kind: "ready",
			intent: { status: "ready" },
			cart: { status: "ready" },
		});
		expect(ctx.auditLogger.events).toHaveLength(0);

		const realCheckout = ctx.storefront.checkout.bind(ctx.storefront);
		const bothLookingUp = Promise.withResolvers<void>();
		let lookups = 0;
		spyOn(ctx.storefront, "checkout").mockImplementation(async (input) => {
			const result = await realCheckout(input);
			lookups += 1;
			if (lookups === 2) bothLookingUp.resolve();
			await bothLookingUp.promise;
			return result;
		});

		const results = await Promise.allSettled([
			ctx.resume().finally(bothLookingUp.resolve),
			ctx.resume().finally(bothLookingUp.resolve),
		]);
		const fulfilled = results.filter((r) => r.status === "fulfilled");
		const rejected = results.filter((r) => r.status === "rejected");
		expect(fulfilled).toHaveLength(1);
		expect(fulfilled[0]).toEqual({
			status: "fulfilled",
			value: { checkoutUrl: "https://renamed.myshopify.com/checkout/c100" },
		});
		expect(rejected).toHaveLength(1);
		expect(rejected[0]).toMatchObject({
			status: "rejected",
			reason: expect.objectContaining({ status: 409 }),
		});
		expect(await ctx.getRequest()).toMatchObject({
			status: "consumed",
			consumedAtIso: expect.any(String),
		});
		expect(await ctx.getReplacement()).toMatchObject({
			intent: { status: "checkout_started" },
			cart: { status: "checkout_started" },
		});
		expect(ctx.auditLogger.events).toHaveLength(1);
		expect(ctx.auditLogger.events[0]).toMatchObject({
			action: "resume_checkout",
		});
	});

	it("rejects with 503 and allows retry when only integrationVersion changes right before commit", async () => {
		const ctx = await setupMembershipRecovery();
		const realComplete = ctx.recoveryRepo.completeRecoveryCheckout.bind(
			ctx.recoveryRepo,
		);
		spyOn(ctx.recoveryRepo, "completeRecoveryCheckout").mockImplementationOnce(
			async (...args) => {
				await ctx.orgRepo.upsertShopifyIntegration({
					organizationId: ctx.org.id,
					storeDomain: "store.myshopify.com",
					clientId: "client-id",
					encryptedClientSecret: "rotated-secret",
				});
				return realComplete(...args);
			},
		);

		await expect(ctx.resume()).rejects.toMatchObject({
			status: 503,
			code: "checkout_retryable_upstream",
		});
		expect(await ctx.getRequest()).toMatchObject({
			status: "pending",
			consumedAtIso: null,
		});
		expect(await ctx.getReplacement()).toMatchObject({
			kind: "ready",
			intent: { status: "ready" },
			cart: { status: "ready" },
		});
		expect(ctx.auditLogger.events).toHaveLength(0);

		await expect(ctx.resume()).resolves.toEqual({
			checkoutUrl: "https://store.myshopify.com/checkout/c100",
		});
		expect(await ctx.getRequest()).toMatchObject({
			status: "consumed",
			consumedAtIso: expect.any(String),
		});
		expect(await ctx.getReplacement()).toMatchObject({
			intent: { status: "checkout_started" },
			cart: { status: "checkout_started" },
		});
		expect(ctx.auditLogger.events).toHaveLength(1);
		expect(ctx.auditLogger.events[0]).toMatchObject({
			action: "resume_checkout",
		});
	});
});
