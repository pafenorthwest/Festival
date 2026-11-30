import { describe, expect, it, spyOn } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import {
	EMPTY_SHOPIFY_CAPABILITIES,
	TEACHER_MEMBERSHIP_ENTITLEMENT_CLASS,
} from "@festival/common";
import { InMemoryCheckoutRecoveryRepository } from "../src/checkout/checkout-recovery-repository.js";
import {
	assertSourceIntentValid,
	CheckoutRecoveryService,
	CLASS_CHECKOUT_RECOVERY_UNSUPPORTED_CODE,
	CLASS_CHECKOUT_RECOVERY_UNSUPPORTED_MESSAGE,
	InMemoryCheckoutRecoveryAuditLogger,
} from "../src/checkout/checkout-recovery-service.js";
import {
	type CheckoutIntentRecord,
	InMemoryCheckoutRepository,
} from "../src/checkout/checkout-repository.js";
import type { MembershipCheckoutStorefront } from "../src/checkout/membership-checkout-service.js";
import { AppError } from "../src/errors/app-error.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";

const recoveryNow = () => new Date("2026-09-27T12:00:00.000Z");

async function setupServiceTest(
	shopPrimaryDomainUrl?: string,
	customStorefront?: MembershipCheckoutStorefront,
) {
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

	const storefrontCalls: Array<Record<string, unknown>> = [];
	const storefront: MembershipCheckoutStorefront = customStorefront ?? {
		async createCart(input) {
			storefrontCalls.push({ action: "createCart", ...input });
			return { shopifyCartId: "gid://shopify/Cart/100" };
		},
		async checkout(input) {
			storefrontCalls.push({ action: "checkout", ...input });
			return {
				checkoutUrl: `${shopPrimaryDomainUrl ?? "https://store.myshopify.com"}/checkout/c100`,
				...(shopPrimaryDomainUrl ? { shopPrimaryDomainUrl } : {}),
			};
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

	return {
		org,
		division,
		offering,
		orgRepo,
		recoveryRepo,
		checkoutRepo,
		auditLogger,
		storefront,
		storefrontCalls,
		service,
	};
}

async function setupMembershipRecovery(
	shopPrimaryDomainUrl?: string,
	customStorefront?: MembershipCheckoutStorefront,
) {
	const ctx = await setupServiceTest(shopPrimaryDomainUrl, customStorefront);
	const rawToken = "test-token-resume-member";
	const tokenHash = createHash("sha256").update(rawToken).digest("hex");
	const customerId = "cust-1";
	const session = {
		sessionId: "sess-resumed",
		integrationVersion: 1,
		buyerAccessToken: "token-buyer",
	};
	const source = await ctx.checkoutRepo.createIntent({
		organizationId: ctx.org.id,
		customerId,
		sessionId: "sess-source",
		idempotencyKey: `idem-${randomUUID()}`,
		intentType: "membership",
		offeringId: ctx.offering.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		shopifyProductGid: "gid://shopify/Product/1",
		shopifyVariantGid: "gid://shopify/ProductVariant/1",
		divisionId: ctx.division.id,
		divisionNameSnapshot: "Senior Strings",
		staffAccessConsent: true,
		amount: "50.00",
		currencyCode: "USD",
		expiresAtIso: "2030-01-01T00:00:00.000Z",
	});
	if (source.kind !== "created") throw new Error("setup failed");
	ctx.recoveryRepo.addIntent(source.intent);
	const request = await ctx.recoveryRepo.createRecoveryRequest({
		organizationId: ctx.org.id,
		sourceCheckoutIntentId: source.intent.id,
		customerId,
		tokenHash,
		requestedByActorUid: "admin-1",
		expiresAtIso: "2030-01-01T00:00:00.000Z",
	});

	return {
		...ctx,
		getSource: () => ctx.checkoutRepo.getOutcome(source.intent),
		resume: () =>
			ctx.service.resumeCustomerCheckout(
				ctx.org.slug,
				rawToken,
				customerId,
				session,
			),
		getRequest: () =>
			ctx.recoveryRepo.findRecoveryRequestByTokenHash(tokenHash, ctx.org.id),
		getReplacement: () =>
			ctx.checkoutRepo.getOutcome({
				organizationId: ctx.org.id,
				customerId,
				sessionId: session.sessionId,
				idempotencyKey: `recovery:${request.id}`,
			}),
	};
}

function makeIntent(
	overrides: Partial<CheckoutIntentRecord> = {},
): CheckoutIntentRecord {
	return {
		id: randomUUID(),
		correlationId: randomUUID(),
		organizationId: "org-1",
		customerId: "cust-1",
		sessionId: "session-1",
		idempotencyKey: randomUUID(),
		intentType: "membership",
		offeringId: "offering-1",
		entitlementClass: "teacher_membership",
		durationDays: 365,
		festivalClassId: null,
		childId: null,
		shopifyProductGid: "gid://shopify/Product/1",
		shopifyVariantGid: "gid://shopify/ProductVariant/1",
		policyVersion: "v1",
		divisionId: null,
		divisionNameSnapshot: null,
		staffAccessConsent: false,
		amount: "50.00",
		currencyCode: "USD",
		cartReference: null,
		status: "ready",
		expiresAtIso: "2030-01-01T00:00:00.000Z",
		createdAtIso: "2026-09-27T10:00:00.000Z",
		...overrides,
	};
}

describe("CheckoutRecoveryService - Issue #259 class_entry recovery guardrails", () => {
	describe("assertSourceIntentValid", () => {
		it("throws 404 when intent is null", () => {
			expect(() => assertSourceIntentValid(null, "cust-1")).toThrow(AppError);
			try {
				assertSourceIntentValid(null, "cust-1");
			} catch (err) {
				expect(err).toBeInstanceOf(AppError);
				expect((err as AppError).status).toBe(404);
			}
		});

		it("throws 403 when customerId mismatches", () => {
			const intent = makeIntent({ customerId: "cust-1" });
			try {
				assertSourceIntentValid(intent, "cust-other");
			} catch (err) {
				expect(err).toBeInstanceOf(AppError);
				expect((err as AppError).status).toBe(403);
			}
		});

		it("throws 409 class_checkout_recovery_unsupported when intentType is class_entry", () => {
			const intent = makeIntent({
				customerId: "cust-1",
				intentType: "class_entry",
			});
			try {
				assertSourceIntentValid(intent, "cust-1");
				expect.unreachable("should have thrown");
			} catch (err) {
				expect(err).toBeInstanceOf(AppError);
				const appErr = err as AppError;
				expect(appErr.status).toBe(409);
				expect(appErr.code).toBe(CLASS_CHECKOUT_RECOVERY_UNSUPPORTED_CODE);
				expect(appErr.message).toBe(
					CLASS_CHECKOUT_RECOVERY_UNSUPPORTED_MESSAGE,
				);
			}
		});

		it("returns intent when valid membership intent belongs to customer", () => {
			const intent = makeIntent({
				customerId: "cust-1",
				intentType: "membership",
			});
			const result = assertSourceIntentValid(intent, "cust-1");
			expect(result.id).toBe(intent.id);
		});
	});

	describe("listRecoverableIntents", () => {
		it("excludes class_entry checkout intents and logs correct resultCount", async () => {
			const ctx = await setupServiceTest();
			const memberIntent = makeIntent({
				organizationId: ctx.org.id,
				customerId: "cust-1",
				intentType: "membership",
			});
			const classIntent = makeIntent({
				organizationId: ctx.org.id,
				customerId: "cust-1",
				intentType: "class_entry",
			});

			ctx.recoveryRepo.addIntent(memberIntent);
			ctx.recoveryRepo.addIntent(classIntent);

			const results = await ctx.service.listRecoverableIntents({
				organizationId: ctx.org.id,
				customerId: "cust-1",
				actorUid: "admin-uid",
			});

			expect(results).toHaveLength(1);
			expect(results[0].id).toBe(memberIntent.id);
			expect(results.some((i) => i.intentType === "class_entry")).toBe(false);

			const audit = ctx.auditLogger.events.find(
				(e) => e.action === "list_intents",
			);
			expect(audit).toBeDefined();
			expect(audit?.resultCount).toBe(1);
		});
	});

	describe("getRecoveryReviewDto", () => {
		it("rejects class_entry recovery with 409 class_checkout_recovery_unsupported", async () => {
			const ctx = await setupServiceTest();
			const rawToken = "test-token-class";
			const tokenHash = createHash("sha256").update(rawToken).digest("hex");

			const classIntent = makeIntent({
				organizationId: ctx.org.id,
				customerId: "cust-1",
				intentType: "class_entry",
				status: "ready",
			});
			ctx.recoveryRepo.addIntent(classIntent);

			await ctx.recoveryRepo.createRecoveryRequest({
				organizationId: ctx.org.id,
				sourceCheckoutIntentId: classIntent.id,
				customerId: "cust-1",
				tokenHash,
				requestedByActorUid: "admin-1",
				expiresAtIso: "2030-01-01T00:00:00.000Z",
			});

			try {
				await ctx.service.getRecoveryReviewDto(
					ctx.org.slug,
					rawToken,
					"cust-1",
				);
				expect.unreachable("should have thrown");
			} catch (err) {
				expect(err).toBeInstanceOf(AppError);
				const appErr = err as AppError;
				expect(appErr.status).toBe(409);
				expect(appErr.code).toBe("class_checkout_recovery_unsupported");
				expect(appErr.message).toBe(
					"Class checkout recovery is not available yet. Please restart your class checkout.",
				);
			}
		});

		it("allows membership recovery review", async () => {
			const ctx = await setupServiceTest();
			const rawToken = "test-token-member";
			const tokenHash = createHash("sha256").update(rawToken).digest("hex");

			const memberIntent = makeIntent({
				organizationId: ctx.org.id,
				customerId: "cust-1",
				intentType: "membership",
				offeringId: ctx.offering.id,
				divisionId: ctx.division.id,
				status: "ready",
			});
			ctx.recoveryRepo.addIntent(memberIntent);

			await ctx.recoveryRepo.createRecoveryRequest({
				organizationId: ctx.org.id,
				sourceCheckoutIntentId: memberIntent.id,
				customerId: "cust-1",
				tokenHash,
				requestedByActorUid: "admin-1",
				expiresAtIso: "2030-01-01T00:00:00.000Z",
			});

			const review = await ctx.service.getRecoveryReviewDto(
				ctx.org.slug,
				rawToken,
				"cust-1",
			);
			expect(review.sourceIntent.id).toBe(memberIntent.id);
			expect(review.offering?.id).toBe(ctx.offering.id);
			expect(review.division?.id).toBe(ctx.division.id);
		});
	});

	describe("resumeCustomerCheckout", () => {
		it("rejects class_entry recovery with 409 without any side effects", async () => {
			const ctx = await setupServiceTest();
			const rawToken = "test-token-resume-class";
			const tokenHash = createHash("sha256").update(rawToken).digest("hex");

			const classIntent = makeIntent({
				organizationId: ctx.org.id,
				customerId: "cust-1",
				intentType: "class_entry",
				status: "ready",
			});
			ctx.recoveryRepo.addIntent(classIntent);

			await ctx.recoveryRepo.createRecoveryRequest({
				organizationId: ctx.org.id,
				sourceCheckoutIntentId: classIntent.id,
				customerId: "cust-1",
				tokenHash,
				requestedByActorUid: "admin-1",
				expiresAtIso: "2030-01-01T00:00:00.000Z",
			});

			try {
				await ctx.service.resumeCustomerCheckout(
					ctx.org.slug,
					rawToken,
					"cust-1",
					{
						sessionId: "sess-1",
						integrationVersion: 1,
						buyerAccessToken: "token-buyer",
					},
				);
				expect.unreachable("should have thrown");
			} catch (err) {
				expect(err).toBeInstanceOf(AppError);
				const appErr = err as AppError;
				expect(appErr.status).toBe(409);
				expect(appErr.code).toBe("class_checkout_recovery_unsupported");
				expect(appErr.message).toBe(
					"Class checkout recovery is not available yet. Please restart your class checkout.",
				);
			}

			// Verify zero side effects:
			// 1. Recovery request token unconsumed and still pending
			const storedRequest =
				await ctx.recoveryRepo.findRecoveryRequestByTokenHash(
					tokenHash,
					ctx.org.id,
				);
			expect(storedRequest?.status).toBe("pending");
			expect(storedRequest?.consumedAtIso).toBeNull();

			// 2. Source intent status completely unmutated
			const storedIntent = await ctx.recoveryRepo.findIntentById(
				ctx.org.id,
				classIntent.id,
			);
			expect(storedIntent?.status).toBe("ready");

			// 3. No storefront checkout calls made
			expect(ctx.storefrontCalls).toHaveLength(0);

			// 4. No new checkout intents created in checkout repository
			const checkoutIntents = (
				ctx.checkoutRepo as unknown as {
					intents: Map<string, CheckoutIntentRecord>;
				}
			).intents;
			expect(checkoutIntents.size).toBe(0);

			// 5. No resume_checkout audit logged
			const resumeEvents = ctx.auditLogger.events.filter(
				(e) => e.action === "resume_checkout",
			);
			expect(resumeEvents).toHaveLength(0);
		});

		it.each([
			{ type: "the API domain", shopPrimaryDomainUrl: undefined },
			{
				type: "Shopify's primary domain",
				shopPrimaryDomainUrl: "https://branded-store.myshopify.com",
			},
		])("resumes membership recovery using $type", async ({
			shopPrimaryDomainUrl,
		}) => {
			const ctx = await setupMembershipRecovery(shopPrimaryDomainUrl);
			await expect(ctx.resume()).resolves.toEqual({
				checkoutUrl: `${shopPrimaryDomainUrl ?? "https://store.myshopify.com"}/checkout/c100`,
			});

			expect(await ctx.getRequest()).toMatchObject({ status: "consumed" });
			expect(await ctx.getSource()).toMatchObject({ kind: "failed" });
			expect(await ctx.getReplacement()).toMatchObject({
				intent: { status: "checkout_started" },
				cart: { status: "checkout_started" },
			});
			expect(ctx.storefrontCalls).toHaveLength(2);
			expect(ctx.storefrontCalls[1]).toMatchObject({
				action: "checkout",
				includeShopPrimaryDomain: true,
			});
		});

		it("reuses the attached cart when the Storefront binding changes during checkout lookup", async () => {
			const primaryDomainUrl = "https://primary.example.com";
			const ctx = await setupMembershipRecovery(primaryDomainUrl);
			const checkout = ctx.storefront.checkout.bind(ctx.storefront);
			const checkoutSpy = spyOn(
				ctx.storefront,
				"checkout",
			).mockImplementationOnce(async (input) => {
				const result = await checkout(input);
				await ctx.orgRepo.upsertShopifyIntegration({
					organizationId: ctx.org.id,
					storeDomain: "store.myshopify.com",
					clientId: "client-id-rotated",
					encryptedClientSecret: "updated-secret",
				});
				return result;
			});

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
				cart: { shopifyCartId: "gid://shopify/Cart/100", status: "ready" },
			});
			expect(ctx.auditLogger.events).toHaveLength(0);

			await expect(ctx.resume()).resolves.toEqual({
				checkoutUrl: `${primaryDomainUrl}/checkout/c100`,
			});

			expect(checkoutSpy.mock.calls.map(([input]) => input)).toMatchObject([
				{
					shopifyCartId: "gid://shopify/Cart/100",
					expectedStorefrontBinding: {
						shopDomain: "store.myshopify.com",
						integrationVersion: 1,
					},
				},
				{
					shopifyCartId: "gid://shopify/Cart/100",
					expectedStorefrontBinding: {
						shopDomain: "store.myshopify.com",
						integrationVersion: 2,
					},
				},
			]);
			expect(ctx.storefrontCalls.map(({ action }) => action)).toEqual([
				"createCart",
				"checkout",
				"checkout",
			]);
			expect(await ctx.getRequest()).toMatchObject({ status: "consumed" });
			expect(await ctx.getReplacement()).toMatchObject({
				intent: { status: "checkout_started" },
				cart: { status: "checkout_started" },
			});
		});

		it("reuses the attached cart across a verified shop rename preserving verifiedShopGid", async () => {
			const primaryDomainUrl = "https://primary.example.com";
			const ctx = await setupMembershipRecovery(primaryDomainUrl);
			await ctx.orgRepo.updateShopifyVerification({
				organizationId: ctx.org.id,
				verificationStatus: "ok",
				lastTestedAtIso: "2026-09-27T12:00:00.000Z",
				verifiedAtIso: "2026-09-27T12:00:00.000Z",
				verifiedShopGid: "gid://shopify/Shop/1",
				verifiedShopDomain: "store.myshopify.com",
				grantedScopes: [],
				capabilities: { ...EMPTY_SHOPIFY_CAPABILITIES },
			});
			const checkout = ctx.storefront.checkout.bind(ctx.storefront);
			const checkoutSpy = spyOn(
				ctx.storefront,
				"checkout",
			).mockImplementationOnce(async (input) => {
				const result = await checkout(input);
				await ctx.orgRepo.upsertShopifyIntegration({
					organizationId: ctx.org.id,
					storeDomain: "renamed.myshopify.com",
					clientId: "client-id",
					encryptedClientSecret: "updated-secret",
				});
				await ctx.orgRepo.updateShopifyVerification({
					organizationId: ctx.org.id,
					verificationStatus: "ok",
					lastTestedAtIso: "2026-09-27T12:05:00.000Z",
					verifiedAtIso: "2026-09-27T12:05:00.000Z",
					verifiedShopGid: "gid://shopify/Shop/1",
					verifiedShopDomain: "renamed.myshopify.com",
					grantedScopes: [],
					capabilities: { ...EMPTY_SHOPIFY_CAPABILITIES },
				});
				return result;
			});

			await expect(ctx.resume()).rejects.toMatchObject({
				status: 503,
				code: "checkout_retryable_upstream",
			});
			await expect(ctx.resume()).resolves.toEqual({
				checkoutUrl: `${primaryDomainUrl}/checkout/c100`,
			});

			expect(checkoutSpy.mock.calls.map(([input]) => input)).toMatchObject([
				{
					shopifyCartId: "gid://shopify/Cart/100",
					expectedStorefrontBinding: {
						shopDomain: "store.myshopify.com",
						integrationVersion: 1,
					},
				},
				{
					shopifyCartId: "gid://shopify/Cart/100",
					expectedStorefrontBinding: {
						shopDomain: "renamed.myshopify.com",
						integrationVersion: 2,
					},
				},
			]);
			expect(ctx.storefrontCalls.map(({ action }) => action)).toEqual([
				"createCart",
				"checkout",
				"checkout",
			]);
			expect(await ctx.getRequest()).toMatchObject({ status: "consumed" });
		});

		it("allows one concurrent retry to complete recovery after finalization failed", async () => {
			const ctx = await setupMembershipRecovery();
			const complete = spyOn(
				ctx.recoveryRepo,
				"completeRecoveryCheckout",
			).mockRejectedValueOnce(new Error("Checkout commit failed."));
			const markStarted = spyOn(
				ctx.checkoutRepo,
				"markRecoveryCheckoutStarted",
			);

			await expect(ctx.resume()).rejects.toBeInstanceOf(Error);
			expect(await ctx.getRequest()).toMatchObject({
				status: "pending",
				consumedAtIso: null,
			});
			const ready = await ctx.getReplacement();
			if (ready?.kind !== "ready")
				throw new Error("expected a ready replacement");

			const checkout = ctx.storefront.checkout.bind(ctx.storefront);
			const bothLookingUp = Promise.withResolvers<void>();
			let lookups = 0;
			spyOn(ctx.storefront, "checkout").mockImplementation(async (input) => {
				const result = await checkout(input);
				lookups += 1;
				if (lookups === 2) bothLookingUp.resolve();
				await bothLookingUp.promise;
				return result;
			});

			const results = await Promise.allSettled([
				ctx.resume().finally(bothLookingUp.resolve),
				ctx.resume().finally(bothLookingUp.resolve),
			]);
			expect(results).toContainEqual({
				status: "fulfilled",
				value: { checkoutUrl: "https://store.myshopify.com/checkout/c100" },
			});
			expect(results).toContainEqual({
				status: "rejected",
				reason: expect.objectContaining({ status: 409 }),
			});
			expect(complete).toHaveBeenCalledTimes(3);
			expect(markStarted).toHaveBeenCalledTimes(1);
			expect(ctx.storefrontCalls.map(({ action }) => action)).toEqual([
				"createCart",
				"checkout",
				"checkout",
				"checkout",
			]);
			expect(await ctx.getRequest()).toMatchObject({
				status: "consumed",
				consumedAtIso: expect.any(String),
			});
			expect(await ctx.getReplacement()).toMatchObject({
				intent: { status: "checkout_started" },
				cart: { status: "checkout_started" },
			});
			expect(ctx.auditLogger.events).toMatchObject([
				{ action: "resume_checkout", intentId: ready.intent.id },
			]);
		});
	});
});

interface ShopAwareCall {
	action: "createCart" | "checkout";
	shopDomain: string;
	integrationVersion?: number;
	shopifyCartId: string;
}

function createShopAwareStorefront() {
	let cartSeq = 0;
	const cartShops = new Map<string, string>();
	const calls: ShopAwareCall[] = [];
	const crossShopAttempts: Array<{
		shopifyCartId: string;
		ownerShop?: string;
		targetShop?: string;
	}> = [];
	const storefront: MembershipCheckoutStorefront = {
		async createCart(input) {
			const shopDomain =
				input.expectedStorefrontBinding?.shopDomain ?? "store.myshopify.com";
			cartSeq += 1;
			const shopifyCartId = `gid://shopify/Cart/${cartSeq * 100}`;
			cartShops.set(shopifyCartId, shopDomain);
			calls.push({
				action: "createCart",
				shopDomain,
				integrationVersion: input.expectedStorefrontBinding?.integrationVersion,
				shopifyCartId,
			});
			return { shopifyCartId };
		},
		async checkout(input) {
			const targetShop = input.expectedStorefrontBinding?.shopDomain;
			const ownerShop = cartShops.get(input.shopifyCartId);
			calls.push({
				action: "checkout",
				shopDomain: targetShop ?? "unknown",
				integrationVersion: input.expectedStorefrontBinding?.integrationVersion,
				shopifyCartId: input.shopifyCartId,
			});
			if (!ownerShop || ownerShop !== targetShop) {
				crossShopAttempts.push({
					shopifyCartId: input.shopifyCartId,
					ownerShop,
					targetShop,
				});
				throw new Error(
					`Cart ${input.shopifyCartId} belongs to ${ownerShop}, not ${targetShop}.`,
				);
			}
			const shortId = input.shopifyCartId.split("/").pop();
			return { checkoutUrl: `https://${ownerShop}/checkout/c${shortId}` };
		},
	};
	return { storefront, calls, crossShopAttempts };
}

async function setupShopSwitchRecovery() {
	const mock = createShopAwareStorefront();
	const ctx = await setupMembershipRecovery(undefined, mock.storefront);
	const failOnce = spyOn(ctx.storefront, "checkout").mockRejectedValueOnce(
		new Error("Shop A checkout failed"),
	);
	await expect(ctx.resume()).rejects.toMatchObject({
		status: 503,
		code: "checkout_retryable_upstream",
	});
	failOnce.mockRestore();
	const prior = await ctx.getReplacement();
	if (prior?.kind !== "ready") {
		throw new Error("expected attached Shop A cart");
	}
	await ctx.orgRepo.upsertShopifyIntegration({
		organizationId: ctx.org.id,
		storeDomain: "shop-b.myshopify.com",
		clientId: "shop-b-client",
		encryptedClientSecret: "shop-b-secret",
	});
	return { ...ctx, ...mock, prior };
}

describe("CheckoutRecoveryService - Issue #453 Shopify shop switch", () => {
	it("supersedes Shop A cart/intent and creates a Shop B replacement cart without sending Shop A cart to Shop B", async () => {
		const ctx = await setupShopSwitchRecovery();
		await expect(ctx.resume()).resolves.toEqual({
			checkoutUrl: "https://shop-b.myshopify.com/checkout/c200",
		});

		expect(ctx.crossShopAttempts).toHaveLength(0);
		expect(
			ctx.calls.some(
				(call) =>
					call.action === "checkout" &&
					call.shopDomain === "shop-b.myshopify.com" &&
					call.shopifyCartId === "gid://shopify/Cart/100",
			),
		).toBe(false);
		expect(
			await ctx.checkoutRepo.findIntentById(ctx.org.id, ctx.prior.intent.id),
		).toMatchObject({ status: "superseded" });
		const cartsMap = (
			ctx.checkoutRepo as unknown as {
				carts: Map<string, { status: string }>;
			}
		).carts;
		expect(cartsMap.get(ctx.prior.cart.reference)).toMatchObject({
			status: "superseded",
		});

		const nextReplacement = await ctx.getReplacement();
		expect(nextReplacement).toMatchObject({
			kind: "ready",
			intent: { status: "checkout_started" },
			cart: {
				shopifyCartId: "gid://shopify/Cart/200",
				status: "checkout_started",
			},
		});
		if (nextReplacement?.kind !== "ready") {
			throw new Error("expected Shop B replacement");
		}
		expect(nextReplacement.intent.id).not.toBe(ctx.prior.intent.id);
		expect(await ctx.getRequest()).toMatchObject({ status: "consumed" });
		expect(ctx.auditLogger.events).toMatchObject([
			{ action: "resume_checkout", intentId: nextReplacement.intent.id },
		]);
	});

	it("fails with 409, keeps recovery link pending, and skips createCart when offering is retired on Shop B", async () => {
		const ctx = await setupShopSwitchRecovery();
		await ctx.orgRepo.updateMembershipProductRecord({
			organizationId: ctx.org.id,
			productId: ctx.offering.id,
			isActive: false,
		});

		await expect(ctx.resume()).rejects.toMatchObject({ status: 409 });
		expect(await ctx.getRequest()).toMatchObject({
			status: "pending",
			consumedAtIso: null,
		});
		expect(
			ctx.calls.filter((call) => call.action === "createCart"),
		).toHaveLength(1);
		expect(ctx.crossShopAttempts).toHaveLength(0);
	});

	it("retires unattached intent on transient Shop B createCart failure so subsequent retry completes recovery", async () => {
		const ctx = await setupShopSwitchRecovery();
		spyOn(ctx.storefront, "createCart").mockRejectedValueOnce(
			new Error("Shop B transient 503"),
		);

		await expect(ctx.resume()).rejects.toMatchObject({
			status: 503,
			code: "checkout_retryable_upstream",
		});
		expect(await ctx.getRequest()).toMatchObject({
			status: "pending",
			consumedAtIso: null,
		});
		expect(await ctx.getReplacement()).toBeNull();
		expect(
			await ctx.checkoutRepo.findIntentById(ctx.org.id, ctx.prior.intent.id),
		).toMatchObject({ status: "superseded" });

		await expect(ctx.resume()).resolves.toEqual({
			checkoutUrl: "https://shop-b.myshopify.com/checkout/c200",
		});
		expect(await ctx.getRequest()).toMatchObject({ status: "consumed" });
		const completed = await ctx.getReplacement();
		if (completed?.kind !== "ready") {
			throw new Error("expected completed Shop B replacement");
		}
		expect(completed.cart.shopifyCartId).toBe("gid://shopify/Cart/200");
		expect(ctx.auditLogger.events).toMatchObject([
			{ action: "resume_checkout", intentId: completed.intent.id },
		]);
	});

	it("deduplicates concurrent retries racing during createCart on Shop B", async () => {
		const ctx = await setupShopSwitchRecovery();
		const realCreateCart = ctx.storefront.createCart.bind(ctx.storefront);
		const enteredCreateCart = Promise.withResolvers<void>();
		const releaseCreateCart = Promise.withResolvers<void>();
		spyOn(ctx.storefront, "createCart").mockImplementationOnce(
			async (input) => {
				enteredCreateCart.resolve();
				await releaseCreateCart.promise;
				return realCreateCart(input);
			},
		);

		const retry1 = ctx.resume().finally(() => releaseCreateCart.resolve());
		await enteredCreateCart.promise;
		const retry2 = ctx.resume();

		await expect(retry2).rejects.toMatchObject({
			status: 409,
			code: "checkout_in_progress",
		});
		releaseCreateCart.resolve();
		await expect(retry1).resolves.toEqual({
			checkoutUrl: "https://shop-b.myshopify.com/checkout/c200",
		});

		expect(
			ctx.calls.filter(
				(call) =>
					call.action === "createCart" &&
					call.shopDomain === "shop-b.myshopify.com",
			),
		).toHaveLength(1);
		expect(ctx.crossShopAttempts).toHaveLength(0);
		expect(await ctx.getRequest()).toMatchObject({ status: "consumed" });
	});

	it("deduplicates concurrent retries racing during checkout on Shop B after replacement cart attachment", async () => {
		const ctx = await setupShopSwitchRecovery();
		const realCheckout = ctx.storefront.checkout.bind(ctx.storefront);
		const markStarted = spyOn(ctx.checkoutRepo, "markRecoveryCheckoutStarted");
		const firstEntered = Promise.withResolvers<void>();
		const bothEntered = Promise.withResolvers<void>();
		let shopBCheckouts = 0;
		spyOn(ctx.storefront, "checkout").mockImplementation(async (input) => {
			shopBCheckouts += 1;
			if (shopBCheckouts === 1) firstEntered.resolve();
			if (shopBCheckouts === 2) bothEntered.resolve();
			await bothEntered.promise;
			return realCheckout(input);
		});

		const retry1 = ctx.resume().finally(() => {
			firstEntered.resolve();
			bothEntered.resolve();
		});
		await firstEntered.promise;
		const retry2 = ctx.resume().finally(() => bothEntered.resolve());

		const results = await Promise.allSettled([retry1, retry2]);
		expect(results).toContainEqual({
			status: "fulfilled",
			value: { checkoutUrl: "https://shop-b.myshopify.com/checkout/c200" },
		});
		expect(results).toContainEqual({
			status: "rejected",
			reason: expect.objectContaining({ status: 409 }),
		});

		expect(
			ctx.calls.filter(
				(call) =>
					call.action === "createCart" &&
					call.shopDomain === "shop-b.myshopify.com",
			),
		).toHaveLength(1);
		expect(
			ctx.calls.filter(
				(call) =>
					call.action === "checkout" &&
					call.shopDomain === "shop-b.myshopify.com" &&
					call.shopifyCartId === "gid://shopify/Cart/200",
			),
		).toHaveLength(2);
		expect(ctx.crossShopAttempts).toHaveLength(0);
		expect(markStarted).toHaveBeenCalledTimes(1);
		expect(await ctx.getRequest()).toMatchObject({ status: "consumed" });
		expect(ctx.auditLogger.events).toHaveLength(1);
	});
});
