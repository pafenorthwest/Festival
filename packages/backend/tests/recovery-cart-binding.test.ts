import { describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import { EMPTY_SHOPIFY_CAPABILITIES } from "@festival/common";
import {
	type CreateCheckoutIntentInput,
	InMemoryCheckoutRepository,
} from "../src/checkout/checkout-repository.js";
import {
	isSameStorefrontShop,
	parseCartStorefrontBinding,
	toCartStorefrontBinding,
} from "../src/checkout/recovery-cart-binding.js";
import type { ShopifyIntegrationRecord } from "../src/repo/organization-repository.js";

const now = () => new Date("2026-09-27T12:00:00.000Z");

function makeIntegration(
	overrides: Partial<ShopifyIntegrationRecord> = {},
): ShopifyIntegrationRecord {
	return {
		organizationId: "org-1",
		storeDomain: "store-a.myshopify.com",
		clientId: "client-a",
		encryptedClientSecret: "secret-a",
		verificationStatus: "unknown",
		grantedScopes: [],
		capabilities: { ...EMPTY_SHOPIFY_CAPABILITIES },
		integrationVersion: 1,
		webhookReadinessStatus: "unknown",
		createdAtIso: "2026-09-27T10:00:00.000Z",
		updatedAtIso: "2026-09-27T10:00:00.000Z",
		...overrides,
	};
}

function makeIntentInput(
	overrides: Partial<CreateCheckoutIntentInput> = {},
): CreateCheckoutIntentInput {
	return {
		organizationId: "org-1",
		customerId: "cust-1",
		sessionId: "sess-1",
		idempotencyKey: `recovery:${randomUUID()}`,
		intentType: "membership",
		offeringId: "offering-1",
		entitlementClass: "teacher_membership",
		durationDays: 365,
		shopifyProductGid: "gid://shopify/Product/1",
		shopifyVariantGid: "gid://shopify/ProductVariant/1",
		policyVersion: "v1",
		divisionId: "div-1",
		divisionNameSnapshot: "Senior Strings",
		staffAccessConsent: true,
		amount: "50.00",
		currencyCode: "USD",
		expiresAtIso: "2030-01-01T00:00:00.000Z",
		...overrides,
	};
}

describe("recovery-cart-binding helpers", () => {
	describe("toCartStorefrontBinding", () => {
		it("lowercases storeDomain and omits verifiedShopGid when absent", () => {
			const binding = toCartStorefrontBinding(
				makeIntegration({
					storeDomain: "My-Shop.MyShopify.com",
					integrationVersion: 3,
				}),
			);
			expect(binding).toEqual({
				shopDomain: "my-shop.myshopify.com",
				integrationVersion: 3,
			});
			expect("verifiedShopGid" in binding).toBe(false);
		});

		it("includes verifiedShopGid when present on integration", () => {
			const binding = toCartStorefrontBinding(
				makeIntegration({
					storeDomain: "Store-A.myshopify.com",
					integrationVersion: 2,
					verifiedShopGid: "gid://shopify/Shop/42",
				}),
			);
			expect(binding).toEqual({
				shopDomain: "store-a.myshopify.com",
				integrationVersion: 2,
				verifiedShopGid: "gid://shopify/Shop/42",
			});
		});
	});

	describe("isSameStorefrontShop", () => {
		it("returns false for legacy null or undefined bindings", () => {
			const integration = makeIntegration();
			expect(isSameStorefrontShop(null, integration)).toBe(false);
			expect(isSameStorefrontShop(undefined, integration)).toBe(false);
		});

		it("matches storeDomain case-insensitively", () => {
			const integration = makeIntegration({
				storeDomain: "Store-A.MyShopify.com",
				integrationVersion: 2,
			});
			expect(
				isSameStorefrontShop(
					{ shopDomain: "store-a.myshopify.com", integrationVersion: 1 },
					integration,
				),
			).toBe(true);
		});

		it("matches verifiedShopDomain case-insensitively when domain rotated without verifiedShopGid", () => {
			const integration = makeIntegration({
				storeDomain: "renamed.myshopify.com",
				verifiedShopDomain: "Store-A.MyShopify.com",
			});
			expect(
				isSameStorefrontShop(
					{ shopDomain: "store-a.myshopify.com", integrationVersion: 1 },
					integration,
				),
			).toBe(true);
		});

		it("prioritizes verifiedShopGid match across domain rename", () => {
			const integration = makeIntegration({
				storeDomain: "renamed.myshopify.com",
				verifiedShopGid: "gid://shopify/Shop/1",
				verifiedShopDomain: "renamed.myshopify.com",
			});
			expect(
				isSameStorefrontShop(
					{
						shopDomain: "store-a.myshopify.com",
						integrationVersion: 1,
						verifiedShopGid: "gid://shopify/Shop/1",
					},
					integration,
				),
			).toBe(true);
		});

		it("returns false when verifiedShopGid mismatches even if storeDomain matches", () => {
			const integration = makeIntegration({
				storeDomain: "store-a.myshopify.com",
				verifiedShopGid: "gid://shopify/Shop/2",
			});
			expect(
				isSameStorefrontShop(
					{
						shopDomain: "store-a.myshopify.com",
						integrationVersion: 1,
						verifiedShopGid: "gid://shopify/Shop/1",
					},
					integration,
				),
			).toBe(false);
		});

		it("returns false when storeDomain belongs to a different shop", () => {
			const integration = makeIntegration({
				storeDomain: "shop-b.myshopify.com",
			});
			expect(
				isSameStorefrontShop(
					{ shopDomain: "store-a.myshopify.com", integrationVersion: 1 },
					integration,
				),
			).toBe(false);
		});
	});

	describe("parseCartStorefrontBinding", () => {
		it("parses valid object and JSON string payloads", () => {
			expect(
				parseCartStorefrontBinding({
					shopDomain: "store.myshopify.com",
					integrationVersion: 2,
					verifiedShopGid: "gid://shopify/Shop/1",
				}),
			).toEqual({
				shopDomain: "store.myshopify.com",
				integrationVersion: 2,
				verifiedShopGid: "gid://shopify/Shop/1",
			});
			expect(
				parseCartStorefrontBinding(
					JSON.stringify({
						shopDomain: "store.myshopify.com",
						integrationVersion: 1,
					}),
				),
			).toEqual({
				shopDomain: "store.myshopify.com",
				integrationVersion: 1,
			});
		});

		it("returns null for null, undefined, malformed JSONB, and invalid shapes", () => {
			expect(parseCartStorefrontBinding(null)).toBeNull();
			expect(parseCartStorefrontBinding(undefined)).toBeNull();
			expect(parseCartStorefrontBinding("{not-valid-json")).toBeNull();
			expect(parseCartStorefrontBinding("[]")).toBeNull();
			expect(parseCartStorefrontBinding([])).toBeNull();
			expect(parseCartStorefrontBinding("null")).toBeNull();
			expect(
				parseCartStorefrontBinding({
					shopDomain: "   ",
					integrationVersion: 1,
				}),
			).toBeNull();
			expect(
				parseCartStorefrontBinding({
					shopDomain: "store.myshopify.com",
					integrationVersion: "1",
				}),
			).toBeNull();
			expect(
				parseCartStorefrontBinding({
					shopDomain: "store.myshopify.com",
					integrationVersion: Number.NaN,
				}),
			).toBeNull();
			expect(
				parseCartStorefrontBinding({
					shopDomain: "store.myshopify.com",
					integrationVersion: 1,
					verifiedShopGid: 123,
				}),
			).toBeNull();
		});
	});
});

describe("InMemoryCheckoutRepository recovery cart bindings", () => {
	it("stores storefront binding on attachCart and enforces organization isolation on getCartStorefrontBinding", async () => {
		const repo = new InMemoryCheckoutRepository(now);
		const created = await repo.createIntent(makeIntentInput());
		if (created.kind !== "created") throw new Error("expected created");

		const cart = await repo.attachCart({
			intentId: created.intent.id,
			shopifyCartId: "gid://shopify/Cart/100",
			organizationId: "org-1",
			customerId: "cust-1",
			sessionId: "sess-1",
			integrationVersion: 1,
			expiresAtIso: created.intent.expiresAtIso,
			storefrontBinding: {
				shopDomain: "store-a.myshopify.com",
				integrationVersion: 1,
				verifiedShopGid: "gid://shopify/Shop/1",
			},
		});

		const binding = await repo.getCartStorefrontBinding(
			cart.reference,
			"org-1",
		);
		expect(binding).toEqual({
			shopDomain: "store-a.myshopify.com",
			integrationVersion: 1,
			verifiedShopGid: "gid://shopify/Shop/1",
		});
		if (binding) {
			binding.shopDomain = "mutated.example.com";
		}
		expect(
			await repo.getCartStorefrontBinding(cart.reference, "org-1"),
		).toEqual({
			shopDomain: "store-a.myshopify.com",
			integrationVersion: 1,
			verifiedShopGid: "gid://shopify/Shop/1",
		});
		expect(
			await repo.getCartStorefrontBinding(cart.reference, "org-other"),
		).toBeNull();
		expect(
			await repo.getCartStorefrontBinding("missing-ref", "org-1"),
		).toBeNull();
	});

	it("supersedes stale cart/intent and prevents concurrent duplicate replacements in beginRecoveryCartReplacement", async () => {
		const repo = new InMemoryCheckoutRepository(now);
		const input = makeIntentInput({ idempotencyKey: "recovery:req-1" });
		const first = await repo.createIntent(input);
		if (first.kind !== "created") throw new Error("expected created");

		const staleCart = await repo.attachCart({
			intentId: first.intent.id,
			shopifyCartId: "gid://shopify/Cart/100",
			organizationId: input.organizationId,
			customerId: input.customerId,
			sessionId: input.sessionId,
			integrationVersion: 1,
			expiresAtIso: first.intent.expiresAtIso,
			storefrontBinding: {
				shopDomain: "store-a.myshopify.com",
				integrationVersion: 1,
			},
		});

		const [raceA, raceB] = await Promise.all([
			repo.beginRecoveryCartReplacement({
				organizationId: input.organizationId,
				customerId: input.customerId,
				sessionId: input.sessionId,
				staleIntentId: first.intent.id,
				staleCartReference: staleCart.reference,
				createInput: input,
			}),
			repo.beginRecoveryCartReplacement({
				organizationId: input.organizationId,
				customerId: input.customerId,
				sessionId: input.sessionId,
				staleIntentId: first.intent.id,
				staleCartReference: staleCart.reference,
				createInput: input,
			}),
		]);

		expect([raceA.kind, raceB.kind].sort()).toEqual(["created", "in_progress"]);
		const createdOutcome = raceA.kind === "created" ? raceA : raceB;
		if (createdOutcome.kind !== "created") {
			throw new Error("expected one created replacement");
		}
		expect(createdOutcome.intent.id).not.toBe(first.intent.id);
		expect(createdOutcome.intent.status).toBe("creating");

		const staleIntent = await repo.findIntentById("org-1", first.intent.id);
		expect(staleIntent).toMatchObject({
			status: "superseded",
			idempotencyKey: `recovery:req-1:superseded:${first.intent.id}`,
		});
		const cartsMap = (
			repo as unknown as { carts: Map<string, { status: string }> }
		).carts;
		expect(cartsMap.get(staleCart.reference)).toMatchObject({
			status: "superseded",
		});

		const newCart = await repo.attachCart({
			intentId: createdOutcome.intent.id,
			shopifyCartId: "gid://shopify/Cart/200",
			organizationId: input.organizationId,
			customerId: input.customerId,
			sessionId: input.sessionId,
			integrationVersion: 1,
			expiresAtIso: createdOutcome.intent.expiresAtIso,
			storefrontBinding: {
				shopDomain: "shop-b.myshopify.com",
				integrationVersion: 2,
			},
		});
		const lateStaleCaller = await repo.beginRecoveryCartReplacement({
			organizationId: input.organizationId,
			customerId: input.customerId,
			sessionId: input.sessionId,
			staleIntentId: first.intent.id,
			staleCartReference: staleCart.reference,
			createInput: input,
		});
		expect(lateStaleCaller).toMatchObject({
			kind: "ready",
			intent: { id: createdOutcome.intent.id },
			cart: { reference: newCart.reference },
		});
	});

	it("retireFailedRecoveryIntent only retires creating intents without an attached cart in the same org", async () => {
		const repo = new InMemoryCheckoutRepository(now);
		const input = makeIntentInput({ idempotencyKey: "recovery:req-retire" });
		const created = await repo.createIntent(input);
		if (created.kind !== "created") throw new Error("expected created");

		// Wrong organization does not retire the intent.
		await repo.retireFailedRecoveryIntent({
			organizationId: "org-other",
			customerId: input.customerId,
			intentId: created.intent.id,
			idempotencyKey: input.idempotencyKey,
		});
		expect(
			await repo.findIntentById(input.organizationId, created.intent.id),
		).toMatchObject({
			status: "creating",
			idempotencyKey: input.idempotencyKey,
		});

		// Same organization retires the unattached creating intent so retry can create a new one.
		await repo.retireFailedRecoveryIntent({
			organizationId: input.organizationId,
			customerId: input.customerId,
			intentId: created.intent.id,
			idempotencyKey: input.idempotencyKey,
		});
		expect(
			await repo.findIntentById(input.organizationId, created.intent.id),
		).toMatchObject({
			status: "failed",
			idempotencyKey: `recovery:req-retire:failed:${created.intent.id}`,
		});

		// Next createIntent succeeds and attaches a cart.
		const retried = await repo.createIntent(input);
		if (retried.kind !== "created") throw new Error("expected retried created");
		await repo.attachCart({
			intentId: retried.intent.id,
			shopifyCartId: "gid://shopify/Cart/300",
			organizationId: input.organizationId,
			customerId: input.customerId,
			sessionId: input.sessionId,
			integrationVersion: 1,
			expiresAtIso: retried.intent.expiresAtIso,
		});

		// Calling retireFailedRecoveryIntent on an attached (ready) intent is a no-op.
		await repo.retireFailedRecoveryIntent({
			organizationId: input.organizationId,
			customerId: input.customerId,
			intentId: retried.intent.id,
			idempotencyKey: input.idempotencyKey,
		});
		expect(
			await repo.findIntentById(input.organizationId, retried.intent.id),
		).toMatchObject({
			status: "ready",
			idempotencyKey: input.idempotencyKey,
		});
	});
});
