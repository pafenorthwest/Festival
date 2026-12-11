import { describe, expect, it } from "bun:test";
import { EMPTY_SHOPIFY_CAPABILITIES } from "@festival/common";
import { InMemoryCheckoutRepository } from "../src/checkout/checkout-repository.js";
import { ClassCheckoutService } from "../src/checkout/class-checkout-service.js";
import { InMemoryCustomerAccountRepository } from "../src/customer/in-memory-customer-account-repository.js";
import { InMemoryClassRegistrationRepository } from "../src/domains/class-registration/index.js";
import { AppError } from "../src/errors/app-error.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { AdminClassCatalogService } from "../src/services/admin-class-catalog.service.js";
import type {
	CreateFestivalClassInput,
	UpdateFestivalClassInput,
} from "../src/services/admin-class-catalog-types.js";
import { AdminClassShopifySync } from "../src/services/admin-class-shopify-sync.js";
import type {
	ShopifyMutationAuditInput,
	ShopifyMutationAuditWriter,
} from "../src/shopify/admin-mutation-audit.js";
import {
	SHOPIFY_CLIENT_SECRET_PURPOSE,
	ShopifySecretKeyring,
} from "../src/shopify/encryption.js";
import { ShopifyProductLifecycleService } from "../src/shopify/shopify-product-lifecycle-service.js";
import type {
	ShopifyAdminOperationContext,
	ShopifyProductClient,
	ShopifyProductDetails,
} from "../src/shopify/types.js";

type AdminCtx = ShopifyAdminOperationContext;

const TEST_KEY = Buffer.alloc(32, 7).toString("base64");
const PROD_GID = "gid://shopify/Product/live-prod-1";
const VAR_GID = "gid://shopify/ProductVariant/live-var-1";
const INV_GID = "gid://shopify/InventoryItem/live-inv-1";

function createKeyring(): ShopifySecretKeyring {
	const ring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: TEST_KEY }),
		"test",
	);
	if (!ring) throw new Error("Expected configured keyring.");
	return ring;
}

function fakeProduct(
	name: string,
	price = "0.00",
	vId = VAR_GID,
): ShopifyProductDetails {
	const id = vId.startsWith("gid://")
		? vId
		: `gid://shopify/ProductVariant/${vId}`;
	return {
		id: PROD_GID,
		title: name,
		status: "ACTIVE",
		variants: [
			{
				id,
				title: "Default",
				price: { amount: price, currencyCode: "USD" },
				productId: PROD_GID,
				selectedOptions: [],
				inventoryItemId: INV_GID,
			},
		],
	};
}

class FakeShopifyProductClient implements ShopifyProductClient {
	createCalls = 0;
	readonly publishedProductGids: string[] = [];
	readonly deletedProductGids: string[] = [];
	readonly variantUpdates: Array<{
		productId: string;
		variantId: string;
		price: string;
	}> = [];
	readonly inventoryItemUpdates: Array<{
		inventoryItemId: string;
		requiresShipping: boolean;
	}> = [];
	readonly productUpdates: Array<{
		productId: string;
		status?: "ACTIVE" | "DRAFT" | "ARCHIVED";
		name?: string;
	}> = [];
	inventoryUpdateError: Error | null = null;

	async createProduct(_ctx: AdminCtx, input: { name: string }) {
		this.createCalls += 1;
		return { value: fakeProduct(input.name) };
	}

	async updateVariantPrice(
		_ctx: AdminCtx,
		input: { productId: string; variantId: string; price: string },
	) {
		this.variantUpdates.push(input);
		return { value: fakeProduct("P", input.price, input.variantId) };
	}

	async updateInventoryItem(
		_ctx: AdminCtx,
		input: { inventoryItemId: string; requiresShipping: boolean },
	) {
		this.inventoryItemUpdates.push(input);
		if (this.inventoryUpdateError) throw this.inventoryUpdateError;
		return { value: { requiresShipping: input.requiresShipping } };
	}

	async publishProductToHeadlessStorefront(_ctx: AdminCtx, productId: string) {
		this.publishedProductGids.push(productId);
		return { value: undefined };
	}

	async updateProductDetails(
		_ctx: AdminCtx,
		input: {
			productId: string;
			name?: string;
			status?: "ACTIVE" | "DRAFT" | "ARCHIVED";
		},
	) {
		this.productUpdates.push({
			productId: input.productId,
			status: input.status,
			name: input.name,
		});
		return {
			value: {
				id: input.productId,
				title: "P",
				status: input.status ?? "ACTIVE",
				variants: [],
			},
		};
	}

	async deleteProduct(_ctx: AdminCtx, productGid: string) {
		this.deletedProductGids.push(productGid);
		return { value: undefined };
	}

	async readProductsByGid() {
		return { value: [] };
	}
}

class FakeAuditWriter implements ShopifyMutationAuditWriter {
	readonly records: ShopifyMutationAuditInput[] = [];
	async ensureReady(): Promise<void> {}
	async append(input: ShopifyMutationAuditInput): Promise<void> {
		this.records.push(input);
	}
}

async function setupVerifiedIntegration(
	repo: InMemoryOrganizationRepository,
	orgId: string,
	keyring: ShopifySecretKeyring,
) {
	const encryptedClientSecret = keyring.encrypt("test-secret", {
		organizationId: orgId,
		purpose: SHOPIFY_CLIENT_SECRET_PURPOSE,
	});
	await repo.upsertShopifyIntegration({
		organizationId: orgId,
		storeDomain: "test-shop.myshopify.com",
		clientId: "test-client-id",
		encryptedClientSecret,
	});
	await repo.updateShopifyVerification({
		organizationId: orgId,
		verificationStatus: "ok",
		verifiedAtIso: new Date().toISOString(),
		lastTestedAtIso: new Date().toISOString(),
		verifiedShopGid: "gid://shopify/Shop/1",
		verifiedShopDomain: "test-shop.myshopify.com",
		grantedScopes: ["write_products", "write_inventory", "write_publications"],
		capabilities: {
			...EMPTY_SHOPIFY_CAPABILITIES,
			write_products: "granted",
			write_inventory: "granted",
		},
	});
}

async function setupFixture(live = false) {
	const repo = new InMemoryOrganizationRepository();
	const org = await repo.createOrganization({
		name: "PNW Org",
		slug: "pnw-festival",
	});
	const festival = await repo.createFestival({
		id: "fest-2026",
		organizationId: org.id,
		code: "PNW2026",
		shortName: "pnw2026",
		name: "PNW Festival 2026",
		startDate: "2026-11-01",
		endDate: "2026-11-10",
	});
	await repo.setPrimaryFestival(org.id, festival.id);

	const div = await repo.createDivision({
		organizationId: org.id,
		displayName: "Junior Piano",
		normalizedName: "junior piano",
	});
	const sub = await repo.createRegistrationCatalogValue({
		organizationId: org.id,
		kind: "class_subtype",
		displayName: "Solo",
		normalizedName: "solo",
	});
	await repo.associateFestivalClassSubtype({
		organizationId: org.id,
		festivalId: festival.id,
		classSubtypeId: sub.id,
	});

	const keyring = createKeyring();
	const shopifyClient = new FakeShopifyProductClient();
	const auditWriter = new FakeAuditWriter();
	if (live) await setupVerifiedIntegration(repo, org.id, keyring);

	const sync = new AdminClassShopifySync(
		repo,
		new ShopifyProductLifecycleService(shopifyClient, auditWriter),
		keyring,
	);
	const classRegistrations = new InMemoryClassRegistrationRepository();
	const service = new AdminClassCatalogService(
		repo,
		sync,
		undefined,
		classRegistrations,
	);

	const input = (
		overrides: Partial<CreateFestivalClassInput> = {},
	): CreateFestivalClassInput => ({
		displayName: "Solo Piano 1",
		divisionId: div.id,
		classSubtypeId: sub.id,
		minimumAge: 6,
		maximumAge: 12,
		price: "30.00",
		performanceMinutes: 10,
		maximumPerformancePieces: 1,
		capacity: 25,
		isActive: true,
		...overrides,
	});

	return {
		classRegistrations,
		repo,
		org,
		festival,
		keyring,
		shopifyClient,
		auditWriter,
		sync,
		service,
		input,
		createValid: (o?: Partial<CreateFestivalClassInput>) =>
			service.createClass(org.slug, festival.shortName, input(o)),
		update: (id: string, raw: UpdateFestivalClassInput) =>
			service.updateClass(org.slug, festival.shortName, id, raw),
		deactivate: (id: string) =>
			service.deactivateClass(org.slug, festival.shortName, id),
		reactivate: (id: string) =>
			service.reactivateClass(org.slug, festival.shortName, id),
		getSaved: async (id: string) =>
			(
				await repo.listFestivalClassConfigurations(org.id, festival.id, false)
			).find((c) => c.id === id),
	};
}

async function setupCheckout(
	repo: InMemoryOrganizationRepository,
	orgId: string,
	classId: string,
) {
	const customers = new InMemoryCustomerAccountRepository();
	const now = new Date("2026-09-21T12:00:00.000Z");
	const iso = now.toISOString();
	const { customer, session } = await customers.createCustomerSession({
		sessionId: "session-1",
		organizationId: orgId,
		shopifyCustomerGid: "gid://shopify/Customer/999",
		encryptedTokens: "token-test",
		csrfToken: "csrf-test",
		integrationVersion: 1,
		createdAtIso: iso,
		lastSeenAtIso: iso,
		expiresAtIso: new Date(now.getTime() + 8 * 3600_000).toISOString(),
	});
	const child = await customers.createChild({
		organizationId: orgId,
		parentCustomerId: customer.id,
		displayName: "Alice Smith",
	});
	await customers.createChildAgeSnapshot({
		organizationId: orgId,
		childId: child.id,
		age: 10,
		validUntilIso: new Date(now.getTime() + 90 * 24 * 3600_000).toISOString(),
		createdAtIso: iso,
	});

	const checkoutService = new ClassCheckoutService(
		repo,
		customers,
		new InMemoryCheckoutRepository(),
		{
			createCart: async () => ({ shopifyCartId: "gid://shopify/Cart/1" }),
			checkout: async () => ({
				checkoutUrl: "https://test.myshopify.com/checkouts/1",
			}),
		},
		undefined,
		() => now,
	);

	return checkoutService.start({
		organizationId: orgId,
		customerId: customer.id,
		sessionId: session.sessionId,
		idempotencyKey: "11111111-2222-3333-4444-555555555555",
		festivalClassId: classId,
		childId: child.id,
		buyerAccessToken: "buyer-token",
		teacherId: "teacher-customer-1",
		pieces: [{ title: "Piece 1", composer: "Bach", durationSeconds: 120 }],
	});
}

describe("Dev Environment Resilience (Mock Mode)", () => {
	it("createClass succeeds and generates mock GIDs without Shopify integration", async () => {
		const { createValid, shopifyClient, auditWriter } = await setupFixture();
		const created = await createValid();
		expect(created.shopifyProductGid).toMatch(
			/^gid:\/\/shopify\/Product\/mock-/,
		);
		expect(created.shopifyVariantGid).toMatch(
			/^gid:\/\/shopify\/ProductVariant\/mock-/,
		);
		expect(shopifyClient.createCalls).toBe(0);
		expect(auditWriter.records.length).toBe(0);
	});

	it("updateClass with price update updates repository without calling Shopify API", async () => {
		const { createValid, update, getSaved, shopifyClient } =
			await setupFixture();
		const created = await createValid({ price: "30.00" });
		const updated = await update(created.id, { price: "45.00" });
		expect(updated.price).toBe("45.00");
		expect(shopifyClient.variantUpdates.length).toBe(0);
		expect((await getSaved(created.id))?.price).toBe("45.00");
	});

	it("deactivateClass and reactivateClass update isActive without calling Shopify API", async () => {
		const { createValid, deactivate, reactivate, getSaved, shopifyClient } =
			await setupFixture();
		const created = await createValid();
		const deactivated = await deactivate(created.id);
		expect(deactivated.isActive).toBe(false);
		expect(shopifyClient.productUpdates.length).toBe(0);
		expect((await getSaved(created.id))?.isActive).toBe(false);

		const reactivated = await reactivate(created.id);
		expect(reactivated.isActive).toBe(true);
		expect(shopifyClient.productUpdates.length).toBe(0);
		expect((await getSaved(created.id))?.isActive).toBe(true);
	});
});

describe("Live Shopify Lifecycle Sync", () => {
	it("createClass creates digital product, propagates price, publishes, audits, and saves GIDs", async () => {
		const { createValid, getSaved, shopifyClient, auditWriter } =
			await setupFixture(true);
		const created = await createValid({ price: "35.00" });

		expect(shopifyClient.createCalls).toBe(1);
		expect(shopifyClient.inventoryItemUpdates).toEqual([
			{ inventoryItemId: INV_GID, requiresShipping: false },
		]);
		expect(shopifyClient.variantUpdates).toEqual([
			{ productId: PROD_GID, variantId: VAR_GID, price: "35.00" },
		]);
		expect(shopifyClient.publishedProductGids).toEqual([PROD_GID]);
		expect(auditWriter.records.map((r) => r.operation)).toEqual([
			"productCreate",
			"productVariantUpdate",
			"inventoryItemUpdate",
			"productPublish",
		]);
		expect(auditWriter.records.every((r) => r.result === "success")).toBe(true);
		expect(created.shopifyProductGid).toBe(PROD_GID);
		expect(created.shopifyVariantGid).toBe(VAR_GID);
		const saved = await getSaved(created.id);
		expect(saved?.shopifyProductGid).toBe(PROD_GID);
		expect(saved?.shopifyVariantGid).toBe(VAR_GID);
	});

	it("updateClass propagates price update to Shopify and audits productVariantUpdate", async () => {
		const { createValid, update, getSaved, shopifyClient, auditWriter } =
			await setupFixture(true);
		const created = await createValid({ price: "30.00" });
		const updated = await update(created.id, { price: "45.00" });

		expect(updated.price).toBe("45.00");
		expect(shopifyClient.variantUpdates.at(-1)).toEqual({
			productId: PROD_GID,
			variantId: VAR_GID,
			price: "45.00",
		});
		expect(auditWriter.records.at(-1)?.operation).toBe("productVariantUpdate");
		expect(auditWriter.records.at(-1)?.result).toBe("success");
		expect((await getSaved(created.id))?.price).toBe("45.00");
	});

	it("requires clearing waitlist entries and offers for a configured prerequisite before deactivation", async () => {
		const {
			classRegistrations,
			createValid,
			festival,
			getSaved,
			org,
			repo,
			shopifyClient,
			update,
		} = await setupFixture(true);
		const foundation = await repo.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: "Foundation",
			normalizedName: "foundation",
		});
		await repo.associateFestivalClassSubtype({
			organizationId: org.id,
			festivalId: festival.id,
			classSubtypeId: foundation.id,
		});
		await repo.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: "Advanced",
			normalizedName: "advanced",
			requiredSubtypeId: foundation.id,
		});
		const prerequisite = await createValid({
			displayName: "Foundations in Piano",
			classSubtypeId: foundation.id,
		});
		const parent = { actorType: "parent" as const, actorId: "parent-1" };
		const admin = { actorType: "admin" as const, actorId: "admin-1" };
		const { registration } =
			await classRegistrations.createWaitlistRegistration({
				organizationId: prerequisite.organizationId,
				festivalId: prerequisite.festivalId,
				festivalClassId: prerequisite.id,
				parentCustomerId: parent.actorId,
				childId: "child-1",
				actor: parent,
			});
		const action = {
			organizationId: prerequisite.organizationId,
			registrationId: registration.id,
			actor: admin,
		};
		const deactivate = () => update(prerequisite.id, { isActive: false });
		await expect(deactivate()).rejects.toMatchObject({
			status: 409,
			code: "class_waitlist_not_empty",
		});
		await classRegistrations.offerWaitlistRegistration(action);
		await expect(deactivate()).rejects.toMatchObject({
			status: 409,
			code: "class_waitlist_not_empty",
		});
		expect((await getSaved(prerequisite.id))?.isActive).toBe(true);
		expect(shopifyClient.productUpdates).toHaveLength(0);

		await classRegistrations.withdraw({
			...action,
			reason: "Waitlist cleanup",
		});
		expect((await deactivate()).isActive).toBe(false);
		expect(shopifyClient.productUpdates.at(-1)?.status).toBe("ARCHIVED");
	});

	it("allows deactivation of a waitlisted Solo subtype with no configured dependency", async () => {
		const { classRegistrations, createValid, deactivate, getSaved } =
			await setupFixture();
		const solo = await createValid();
		await classRegistrations.createWaitlistRegistration({
			organizationId: solo.organizationId,
			festivalId: solo.festivalId,
			festivalClassId: solo.id,
			parentCustomerId: "parent-1",
			childId: "child-1",
			actor: { actorType: "parent", actorId: "parent-1" },
		});

		expect((await deactivate(solo.id)).isActive).toBe(false);
		expect((await getSaved(solo.id))?.isActive).toBe(false);
	});

	it("deactivates and reactivates class syncing ARCHIVED and ACTIVE status to Shopify", async () => {
		const {
			createValid,
			deactivate,
			reactivate,
			getSaved,
			shopifyClient,
			auditWriter,
		} = await setupFixture(true);
		const created = await createValid();

		const deactivated = await deactivate(created.id);
		expect(deactivated.isActive).toBe(false);
		expect(shopifyClient.productUpdates.at(-1)).toEqual({
			productId: PROD_GID,
			status: "ARCHIVED",
			name: undefined,
		});
		expect(auditWriter.records.at(-1)?.operation).toBe("productUpdate");
		expect(auditWriter.records.at(-1)?.result).toBe("success");
		expect((await getSaved(created.id))?.isActive).toBe(false);

		const reactivated = await reactivate(created.id);
		expect(reactivated.isActive).toBe(true);
		expect(shopifyClient.productUpdates.at(-1)).toEqual({
			productId: PROD_GID,
			status: "ACTIVE",
			name: undefined,
		});
		expect(auditWriter.records.at(-1)?.operation).toBe("productUpdate");
		expect(auditWriter.records.at(-1)?.result).toBe("success");
		expect((await getSaved(created.id))?.isActive).toBe(true);
	});

	it("rolls back Shopify product creation on downstream inventory update failure", async () => {
		const { createValid, repo, org, festival, shopifyClient, auditWriter } =
			await setupFixture(true);
		shopifyClient.inventoryUpdateError = new Error("Inventory service failure");

		await expect(createValid()).rejects.toMatchObject({
			status: 502,
			message: "Inventory service failure",
		});
		expect(shopifyClient.deletedProductGids).toContain(PROD_GID);
		const deleteAudit = auditWriter.records.find(
			(r) => r.operation === "productDelete",
		);
		expect(deleteAudit).toBeDefined();
		expect(deleteAudit?.result).toBe("success");
		const list = await repo.listFestivalClassConfigurations(
			org.id,
			festival.id,
			false,
		);
		expect(list.length).toBe(0);
	});
});

describe("Validation & Invariants", () => {
	it("rejects negative minimum age and maximumAge < minimumAge with 400", async () => {
		const { createValid } = await setupFixture();
		await expect(createValid({ minimumAge: -1 })).rejects.toMatchObject({
			status: 400,
		});
		await expect(
			createValid({ minimumAge: 12, maximumAge: 8 }),
		).rejects.toMatchObject({
			status: 400,
			message: "Maximum age must be greater than or equal to minimum age.",
		});
	});

	it("rejects invalid price format with 400", async () => {
		const { createValid } = await setupFixture();
		await expect(createValid({ price: "free" })).rejects.toMatchObject({
			status: 400,
			message: "Price is invalid.",
		});
		await expect(createValid({ price: "-10" })).rejects.toMatchObject({
			status: 400,
			message: "Price is invalid.",
		});
	});

	it("rejects non-existent division or subtype with 404", async () => {
		const { createValid } = await setupFixture();
		await expect(
			createValid({ divisionId: "non-existent-div" }),
		).rejects.toMatchObject({
			status: 404,
			message: "Division not found.",
		});
		await expect(
			createValid({ classSubtypeId: "non-existent-sub" }),
		).rejects.toMatchObject({
			status: 404,
			message: "Class subtype not found.",
		});
	});

	it("rejects a subtype that is not associated with the festival", async () => {
		const { createValid, org, repo } = await setupFixture();
		const unassociatedSubtype = await repo.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: "Concerto",
			normalizedName: "concerto",
		});
		await expect(
			createValid({ classSubtypeId: unassociatedSubtype.id }),
		).rejects.toMatchObject({
			status: 404,
			message: "Class subtype not found.",
		});
	});

	it("rejects non-integer values for integer fields with 400", async () => {
		const { createValid } = await setupFixture();
		await expect(createValid({ minimumAge: 5.5 })).rejects.toMatchObject({
			status: 400,
			message: "Minimum age must be an integer.",
		});
		await expect(createValid({ maximumAge: 10.5 })).rejects.toMatchObject({
			status: 400,
			message: "Maximum age must be an integer.",
		});
		await expect(createValid({ capacity: 20.5 })).rejects.toMatchObject({
			status: 400,
			message: "Capacity must be an integer.",
		});
		await expect(
			createValid({ performanceMinutes: 7.5 }),
		).rejects.toMatchObject({
			status: 400,
			message: "Performance minutes must be an integer.",
		});
	});

	it("rejects immutable divisionId, classSubtypeId, and festivalId on update with 400", async () => {
		const { createValid, update } = await setupFixture();
		const created = await createValid();

		await expect(
			update(created.id, {
				divisionId: "other-div",
			} as unknown as UpdateFestivalClassInput),
		).rejects.toMatchObject({
			status: 400,
			message: "Division and class subtype are immutable.",
		});
		await expect(
			update(created.id, {
				classSubtypeId: "other-sub",
			} as unknown as UpdateFestivalClassInput),
		).rejects.toMatchObject({
			status: 400,
			message: "Division and class subtype are immutable.",
		});
		await expect(
			update(created.id, {
				festivalId: "other-fest",
			} as unknown as UpdateFestivalClassInput),
		).rejects.toMatchObject({
			status: 400,
			message: "Division and class subtype are immutable.",
		});
	});

	it("cross-checks partial age updates against existing with 400", async () => {
		const { createValid, update } = await setupFixture();
		const created = await createValid({ minimumAge: 6, maximumAge: 12 });

		await expect(update(created.id, { minimumAge: 15 })).rejects.toMatchObject({
			status: 400,
			message: "Maximum age must be greater than or equal to minimum age.",
		});

		await expect(update(created.id, { maximumAge: 4 })).rejects.toMatchObject({
			status: 400,
			message: "Maximum age must be greater than or equal to minimum age.",
		});
	});

	it("throws 404 when updating non-existent class", async () => {
		const { update } = await setupFixture();
		await expect(
			update("non-existent-class-id", { displayName: "New Name" }),
		).rejects.toMatchObject({
			status: 404,
			message: "Festival class not found.",
		});
	});

	it("cleans up Shopify product when database insert fails in createClass", async () => {
		const { repo, org, festival, shopifyClient, service, input } =
			await setupFixture(true);
		repo.createFestivalClassConfigurationWithCapacityAudit = async () => {
			throw new Error("DB persistence failed");
		};

		await expect(
			service.createClass(org.slug, festival.shortName, input()),
		).rejects.toThrow("DB persistence failed");
		expect(shopifyClient.deletedProductGids).toContain(PROD_GID);
	});
});

describe("Capacity Policy & Audit Trail", () => {
	it("discards a staged audit record if the audit writer appends then fails", async () => {
		const { repo, org, createValid, update, getSaved } = await setupFixture();
		const created = await createValid();
		const recordAudit = repo.recordFestivalClassCapacityAudit;
		repo.recordFestivalClassCapacityAudit = async function (input) {
			await recordAudit.call(this, input);
			throw new Error("Audit completion failed");
		};
		await expect(update(created.id, { capacity: 10 })).rejects.toThrow(
			"Audit completion failed",
		);
		expect(await getSaved(created.id)).toEqual(created);
		expect(
			await repo.listFestivalClassCapacityAudits(org.id, created.id),
		).toHaveLength(1);
	});
	it("rolls back class creation on capacity audit failure before cleaning up Shopify", async () => {
		const { repo, org, festival, createValid, shopifyClient } =
			await setupFixture(true);
		const recordAudit = repo.recordFestivalClassCapacityAudit;
		repo.recordFestivalClassCapacityAudit = async () => {
			throw new Error("Capacity audit unavailable");
		};
		await expect(createValid()).rejects.toThrow("Capacity audit unavailable");
		expect(
			await repo.listFestivalClassConfigurations(org.id, festival.id, false),
		).toEqual([]);
		expect(shopifyClient.deletedProductGids).toEqual([PROD_GID]);
		repo.recordFestivalClassCapacityAudit = recordAudit;
		const retried = await createValid();
		expect(
			await repo.listFestivalClassConfigurations(org.id, festival.id, false),
		).toHaveLength(1);
		expect(
			await repo.listFestivalClassCapacityAudits(org.id, retried.id),
		).toMatchObject([
			{ action: "class_created", previousCapacity: null, newCapacity: 25 },
		]);
	});

	it("rolls back all class fields when capacity auditing fails and audits a safe retry", async () => {
		const { repo, org, createValid, update, getSaved } = await setupFixture();
		const created = await createValid({ capacity: 25 });
		const recordAudit = repo.recordFestivalClassCapacityAudit;
		repo.recordFestivalClassCapacityAudit = async () => {
			throw new Error("Capacity audit unavailable");
		};
		await expect(
			update(created.id, { capacity: 10, displayName: "Changed" }),
		).rejects.toThrow("Capacity audit unavailable");
		expect(await getSaved(created.id)).toEqual(created);
		expect(
			await repo.listFestivalClassCapacityAudits(org.id, created.id),
		).toHaveLength(1);
		repo.recordFestivalClassCapacityAudit = recordAudit;
		await update(created.id, { capacity: 10, displayName: "Changed" });
		expect(await getSaved(created.id)).toMatchObject({
			capacity: 10,
			displayName: "Changed",
		});
		const audits = await repo.listFestivalClassCapacityAudits(
			org.id,
			created.id,
		);
		expect(audits).toHaveLength(2);
		expect(
			audits.find((audit) => audit.action === "capacity_updated"),
		).toMatchObject({ previousCapacity: 25, newCapacity: 10 });
		await update(created.id, { capacity: 10 });
		expect(
			await repo.listFestivalClassCapacityAudits(org.id, created.id),
		).toHaveLength(2);
	});
	it("defaults capacity to 100 on create and records class_created audit entry", async () => {
		const { org, festival, service, input } = await setupFixture();
		const raw = input();
		delete (raw as { capacity?: number }).capacity;

		const created = await service.createClass(
			org.slug,
			festival.shortName,
			raw,
			"admin-uid-1",
		);
		expect(created.capacity).toBe(100);

		const audits = await service.listClassCapacityAudits(
			org.slug,
			festival.shortName,
			created.id,
		);
		expect(audits).toHaveLength(1);
		expect(audits[0]).toMatchObject({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: created.id,
			actorUid: "admin-uid-1",
			action: "class_created",
			previousCapacity: null,
			newCapacity: 100,
			placedCountAtChange: 0,
			availabilityAfterChange: "open",
		});
	});

	it("rejects capacity <= 0 on create and update", async () => {
		const { createValid, update } = await setupFixture();
		await expect(createValid({ capacity: 0 })).rejects.toMatchObject({
			status: 400,
			message: "Capacity must be greater than 0.",
		});
		await expect(createValid({ capacity: -5 })).rejects.toMatchObject({
			status: 400,
			message: "Capacity must be greater than 0.",
		});

		const created = await createValid({ capacity: 10 });
		await expect(update(created.id, { capacity: 0 })).rejects.toMatchObject({
			status: 400,
			message: "Capacity must be greater than 0.",
		});
	});

	it("records capacity_updated audit and preserves confirmed placements when capacity is lowered below placed count", async () => {
		const { repo, org, festival, sync, input } = await setupFixture();
		const commerce = {
			placedCount: 3,
			async countConfirmedClassEntitlements() {
				return this.placedCount;
			},
		};
		const serviceWithCommerce = new AdminClassCatalogService(
			repo,
			sync,
			commerce,
		);
		const created = await serviceWithCommerce.createClass(
			org.slug,
			festival.shortName,
			input({ capacity: 5 }),
			"admin-1",
		);

		const beforeStatus = await serviceWithCommerce.getClassCapacityStatus(
			org.slug,
			festival.shortName,
			created.id,
		);
		expect(beforeStatus).toEqual({
			capacity: 5,
			placedCount: 3,
			remainingSpots: 2,
			isOverCapacity: false,
			availability: "open",
		});

		const updated = await serviceWithCommerce.updateClass(
			org.slug,
			festival.shortName,
			created.id,
			{ capacity: 2 },
			"admin-2",
		);
		expect(updated.capacity).toBe(2);

		const afterStatus = await serviceWithCommerce.getClassCapacityStatus(
			org.slug,
			festival.shortName,
			created.id,
		);
		expect(afterStatus).toEqual({
			capacity: 2,
			placedCount: 3,
			remainingSpots: 0,
			isOverCapacity: true,
			availability: "waitlist",
		});

		const audits = await serviceWithCommerce.listClassCapacityAudits(
			org.slug,
			festival.shortName,
			created.id,
		);
		expect(audits).toHaveLength(2);
		expect(audits[0]).toMatchObject({
			action: "capacity_updated",
			actorUid: "admin-2",
			previousCapacity: 5,
			newCapacity: 2,
			placedCountAtChange: 3,
			availabilityAfterChange: "waitlist",
		});
	});
});

describe("Checkout Blocking", () => {
	it("throws AppError 400 when attempting to checkout an inactive class", async () => {
		const { createValid, deactivate, repo, org } = await setupFixture();
		const created = await createValid();
		await deactivate(created.id);
		await expect(setupCheckout(repo, org.id, created.id)).rejects.toThrow(
			new AppError("Festival class configuration is inactive.", 400),
		);
	});
});
