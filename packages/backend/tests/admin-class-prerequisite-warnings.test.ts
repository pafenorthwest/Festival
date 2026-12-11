import { describe, expect, it } from "bun:test";
import type {
	AuthenticatedUser,
	FestivalClassConfiguration,
} from "@festival/common";
import { createApp } from "../src/app.js";
import type { AuthVerifier } from "../src/auth/types.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { AdminClassCatalogService } from "../src/services/admin-class-catalog.service.js";
import { AdminClassShopifySync } from "../src/services/admin-class-shopify-sync.js";
import { OrganizationService } from "../src/services/organization-service.js";
import { ShopifySecretKeyring } from "../src/shopify/encryption.js";
import { ShopifyProductLifecycleService } from "../src/shopify/shopify-product-lifecycle-service.js";

class FakeAuthVerifier implements AuthVerifier {
	constructor(private readonly users: Record<string, AuthenticatedUser>) {}
	async verify(token: string): Promise<AuthenticatedUser> {
		const user = this.users[token];
		if (!user) throw new Error(`Unknown token ${token}`);
		return user;
	}
}

const TEST_KEY = Buffer.alloc(32, 9).toString("base64");

async function setupServiceFixture() {
	const repo = new InMemoryOrganizationRepository();
	const org = await repo.createOrganization({
		name: "Cello Org",
		slug: "cello-org",
	});
	const festival = await repo.createFestival({
		id: "fest-2026",
		organizationId: org.id,
		code: "CEL2026",
		shortName: "cel2026",
		name: "Cello Festival 2026",
		startDate: "2026-11-01",
		endDate: "2026-11-05",
	});
	const otherFestival = await repo.createFestival({
		id: "fest-2027",
		organizationId: org.id,
		code: "CEL2027",
		shortName: "cel2027",
		name: "Cello Festival 2027",
		startDate: "2027-11-01",
		endDate: "2027-11-05",
	});
	const celloDiv = await repo.createDivision({
		organizationId: org.id,
		displayName: "Cello",
		normalizedName: "cello",
	});
	const violinDiv = await repo.createDivision({
		organizationId: org.id,
		displayName: "Violin",
		normalizedName: "violin",
	});
	const soloSubtype = await repo.createRegistrationCatalogValue({
		organizationId: org.id,
		kind: "class_subtype",
		displayName: "Solo",
		normalizedName: "solo",
	});
	const concertoSubtype = await repo.createRegistrationCatalogValue({
		organizationId: org.id,
		kind: "class_subtype",
		displayName: "Concerto",
		normalizedName: "concerto",
		requiredSubtypeId: soloSubtype.id,
	});
	for (const festId of [festival.id, otherFestival.id]) {
		await repo.associateFestivalClassSubtype({
			organizationId: org.id,
			festivalId: festId,
			classSubtypeId: soloSubtype.id,
		});
		await repo.associateFestivalClassSubtype({
			organizationId: org.id,
			festivalId: festId,
			classSubtypeId: concertoSubtype.id,
		});
	}

	const keyring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: TEST_KEY }),
		"test",
	);
	if (!keyring) throw new Error("Expected keyring");
	const sync = new AdminClassShopifySync(
		repo,
		new ShopifyProductLifecycleService(
			{
				createProduct: async () => {
					throw new Error("unexpected live call");
				},
				updateVariantPrice: async () => {
					throw new Error("unexpected live call");
				},
				updateInventoryItem: async () => {
					throw new Error("unexpected live call");
				},
				publishProductToHeadlessStorefront: async () => {
					throw new Error("unexpected live call");
				},
				updateProductDetails: async () => {
					throw new Error("unexpected live call");
				},
				deleteProduct: async () => {
					throw new Error("unexpected live call");
				},
				readProductsByGid: async () => ({ value: [] }),
			},
			{ ensureReady: async () => {}, append: async () => {} },
		),
		keyring,
	);
	const adminService = new AdminClassCatalogService(repo, sync);
	const orgService = new OrganizationService(repo);
	return {
		repo,
		org,
		festival,
		otherFestival,
		celloDiv,
		violinDiv,
		soloSubtype,
		concertoSubtype,
		adminService,
		orgService,
	};
}

describe("AdminClassCatalogService & RegistrationCatalogService prerequisite warnings", () => {
	it("creates dependent class first without blocking, clears warning when matching prerequisite is created, and re-warns on deactivate/reactivate", async () => {
		const {
			org,
			festival,
			celloDiv,
			soloSubtype,
			concertoSubtype,
			adminService,
		} = await setupServiceFixture();

		const concerto = await adminService.createClass(
			org.slug,
			festival.shortName,
			{
				displayName: "Cello: Concerto 8-9",
				divisionId: celloDiv.id,
				classSubtypeId: concertoSubtype.id,
				minimumAge: 0,
				maximumAge: 9,
				price: "55.00",
				performanceMinutes: 15,
				maximumPerformancePieces: 1,
				capacity: 20,
				isActive: true,
			},
		);
		expect(concerto.prerequisiteWarning).toBeDefined();
		expect(concerto.prerequisiteWarning?.requiredSubtypeId).toBe(
			soloSubtype.id,
		);
		expect(concerto.prerequisiteWarning?.message).toContain("0–9");

		const solo = await adminService.createClass(org.slug, festival.shortName, {
			displayName: "Cello: Solo Ages 8-9",
			divisionId: celloDiv.id,
			classSubtypeId: soloSubtype.id,
			minimumAge: 8,
			maximumAge: 9,
			price: "40.00",
			performanceMinutes: 10,
			maximumPerformancePieces: 1,
			capacity: 25,
			isActive: true,
		});
		expect(solo.prerequisiteWarning).toBeUndefined();

		const listMismatch = await adminService.listClasses(
			org.slug,
			festival.shortName,
		);
		const concertoAfterSolo = listMismatch.find((c) => c.id === concerto.id);
		expect(concertoAfterSolo?.prerequisiteWarning?.message).toBe(
			"No active matching Solo class is available for this division and age range 0–9. Cello: Solo Ages 8-9 is configured for 8–9 and does not match. Correct the age range or create a matching prerequisite class.",
		);

		const fixedConcerto = await adminService.updateClass(
			org.slug,
			festival.shortName,
			concerto.id,
			{ minimumAge: 8, maximumAge: 9 },
		);
		expect(fixedConcerto.prerequisiteWarning).toBeUndefined();

		await adminService.deactivateClass(org.slug, festival.shortName, solo.id);
		const listAfterDeactivate = await adminService.listClasses(
			org.slug,
			festival.shortName,
		);
		const concertoWhenInactive = listAfterDeactivate.find(
			(c) => c.id === concerto.id,
		);
		expect(concertoWhenInactive?.prerequisiteWarning?.message).toContain(
			"Existing confirmed Solo registrations in that class still count.",
		);

		await adminService.reactivateClass(org.slug, festival.shortName, solo.id);
		const listAfterReactivate = await adminService.listClasses(
			org.slug,
			festival.shortName,
		);
		expect(
			listAfterReactivate.find((c) => c.id === concerto.id)
				?.prerequisiteWarning,
		).toBeUndefined();
	});

	it("isolates warnings across festivals and divisions and clears/attaches via RegistrationCatalogService direct path", async () => {
		const {
			org,
			festival,
			otherFestival,
			celloDiv,
			violinDiv,
			soloSubtype,
			concertoSubtype,
			orgService,
		} = await setupServiceFixture();

		await orgService.createFestivalClass(org.slug, otherFestival.shortName, {
			displayName: "Cello Solo Next Year",
			divisionId: celloDiv.id,
			classSubtypeId: soloSubtype.id,
			minimumAge: 8,
			maximumAge: 9,
			price: "40.00",
			performanceMinutes: 10,
			maximumPerformancePieces: 1,
			capacity: 20,
			shopifyProductGid: "gid://shopify/Product/1",
			shopifyVariantGid: "gid://shopify/ProductVariant/1",
		});
		await orgService.createFestivalClass(org.slug, festival.shortName, {
			displayName: "Violin Solo Same Year",
			divisionId: violinDiv.id,
			classSubtypeId: soloSubtype.id,
			minimumAge: 8,
			maximumAge: 9,
			price: "40.00",
			performanceMinutes: 10,
			maximumPerformancePieces: 1,
			capacity: 20,
			shopifyProductGid: "gid://shopify/Product/2",
			shopifyVariantGid: "gid://shopify/ProductVariant/2",
		});

		const concerto = await orgService.createFestivalClass(
			org.slug,
			festival.shortName,
			{
				displayName: "Cello Concerto",
				divisionId: celloDiv.id,
				classSubtypeId: concertoSubtype.id,
				minimumAge: 8,
				maximumAge: 9,
				price: "55.00",
				performanceMinutes: 15,
				maximumPerformancePieces: 1,
				capacity: 20,
				shopifyProductGid: "gid://shopify/Product/3",
				shopifyVariantGid: "gid://shopify/ProductVariant/3",
			},
		);
		expect(concerto.prerequisiteWarning).toBeDefined();
		expect(concerto.prerequisiteWarning?.nearMatches).toEqual([]);

		const matchingSolo = await orgService.createFestivalClass(
			org.slug,
			festival.shortName,
			{
				displayName: "Cello Solo",
				divisionId: celloDiv.id,
				classSubtypeId: soloSubtype.id,
				minimumAge: 8,
				maximumAge: 9,
				price: "40.00",
				performanceMinutes: 10,
				maximumPerformancePieces: 1,
				capacity: 20,
				shopifyProductGid: "gid://shopify/Product/4",
				shopifyVariantGid: "gid://shopify/ProductVariant/4",
			},
		);
		const listed = await orgService.listFestivalClasses(
			org.slug,
			festival.shortName,
		);
		expect(
			listed.find((c) => c.id === concerto.id)?.prerequisiteWarning,
		).toBeUndefined();

		const shiftedSolo = await orgService.updateFestivalClass(
			org.slug,
			festival.shortName,
			matchingSolo.id,
			{ minimumAge: 10, maximumAge: 12 },
		);
		expect(shiftedSolo.prerequisiteWarning).toBeUndefined();

		const listedAfterShift = await orgService.listFestivalClasses(
			org.slug,
			festival.shortName,
		);
		expect(
			listedAfterShift.find((c) => c.id === concerto.id)?.prerequisiteWarning
				?.nearMatches[0]?.classId,
		).toBe(matchingSolo.id);
	});

	it("returns prerequisiteWarning over HTTP admin class endpoints without blocking saves", async () => {
		const repo = new InMemoryOrganizationRepository();
		const appResult = await createApp({
			env: { port: 3000 },
			repository: repo,
			authVerifier: new FakeAuthVerifier({
				admin: {
					uid: "uid-admin",
					email: "admin@example.com",
					displayName: "Admin",
				},
			}),
		});
		const authHeader = {
			"Content-Type": "application/json",
			Authorization: "Bearer admin",
		};
		await appResult.app.fetch(
			new Request("http://test/api/organizations", {
				method: "POST",
				headers: authHeader,
				body: JSON.stringify({ name: "Cello Guild", shortName: "cello" }),
			}),
		);
		await appResult.app.fetch(
			new Request("http://test/api/organizations/cello/admin/festivals", {
				method: "POST",
				headers: authHeader,
				body: JSON.stringify({
					name: "Spring Festival",
					shortName: "spring",
					startDate: "2027-04-01",
					endDate: "2027-04-03",
				}),
			}),
		);
		const org = await repo.findOrganizationBySlug("cello");
		if (!org) throw new Error("Expected org");
		const fest = await repo.findFestivalByShortName(org.id, "spring");
		if (!fest) throw new Error("Expected fest");
		const div = await repo.createDivision({
			organizationId: org.id,
			displayName: "Cello",
			normalizedName: "cello",
		});
		const soloSub = await repo.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: "Solo",
			normalizedName: "solo",
		});
		const concertoSub = await repo.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: "Concerto",
			normalizedName: "concerto",
			requiredSubtypeId: soloSub.id,
		});
		await repo.associateFestivalClassSubtype({
			organizationId: org.id,
			festivalId: fest.id,
			classSubtypeId: soloSub.id,
		});
		await repo.associateFestivalClassSubtype({
			organizationId: org.id,
			festivalId: fest.id,
			classSubtypeId: concertoSub.id,
		});

		const baseUrl =
			"http://test/api/organizations/cello/admin/festivals/spring/classes";
		const createConcertoRes = await appResult.app.fetch(
			new Request(baseUrl, {
				method: "POST",
				headers: authHeader,
				body: JSON.stringify({
					displayName: "Cello: Concerto 8-9",
					divisionId: div.id,
					classSubtypeId: concertoSub.id,
					minimumAge: 0,
					maximumAge: 9,
					price: "50.00",
					performanceMinutes: 15,
					maximumPerformancePieces: 1,
					capacity: 20,
				}),
			}),
		);
		expect(createConcertoRes.status).toBe(200);
		const createdConcerto =
			(await createConcertoRes.json()) as FestivalClassConfiguration;
		expect(createdConcerto.prerequisiteWarning?.requiredSubtypeId).toBe(
			soloSub.id,
		);

		await appResult.app.fetch(
			new Request(baseUrl, {
				method: "POST",
				headers: authHeader,
				body: JSON.stringify({
					displayName: "Cello: Solo Ages 8-9",
					divisionId: div.id,
					classSubtypeId: soloSub.id,
					minimumAge: 8,
					maximumAge: 9,
					price: "40.00",
					performanceMinutes: 10,
					maximumPerformancePieces: 1,
					capacity: 25,
				}),
			}),
		);

		const patchRes = await appResult.app.fetch(
			new Request(`${baseUrl}/${createdConcerto.id}`, {
				method: "PATCH",
				headers: authHeader,
				body: JSON.stringify({ minimumAge: 8, maximumAge: 9 }),
			}),
		);
		expect(patchRes.status).toBe(200);
		const patchedConcerto =
			(await patchRes.json()) as FestivalClassConfiguration;
		expect(patchedConcerto.prerequisiteWarning).toBeUndefined();

		const listRes = await appResult.app.fetch(
			new Request(baseUrl, { method: "GET", headers: authHeader }),
		);
		expect(listRes.status).toBe(200);
		const listed = (await listRes.json()) as FestivalClassConfiguration[];
		expect(listed.every((c) => c.prerequisiteWarning === undefined)).toBe(true);
	});
});
