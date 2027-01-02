import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { AppError, isFestivalRegistrationOpen } from "@festival/common";
import { sql } from "bun";
import { DomainCacheInvalidator } from "../src/lib/domain-cache-invalidator.js";
import { PostgresOrgReadCache } from "../src/repo/postgres-org-read-cache.js";
import { PostgresOrganizationRepository } from "../src/repo/postgres-organization-repository.js";

async function source(
	relativePath = "../src/repo/postgres-organization-repository.ts",
) {
	return (
		await Bun.file(new URL(relativePath, import.meta.url)).text()
	).replace(/\r\n/g, "\n");
}

function normalizeSql(query: unknown): string {
	return String(query).replace(/\s+/g, " ").trim();
}

function normalizedCalls(spy: ReturnType<typeof spyOn>) {
	return (spy.mock.calls as Array<[unknown, unknown]>).map(([q, p]) => [
		normalizeSql(q),
		p,
	]);
}

const mockRow = {
	id: "class-1",
	organization_id: "org-1",
	festival_id: "fest-1",
	display_name: "Piano Solo Junior",
	class_subtype_id: "subtype-1",
	division_id: "division-1",
	minimum_age: 7,
	maximum_age: 12,
	minimum_performers: 3,
	maximum_performers: 6,
	price: "45.00",
	maximum_performance_pieces: 2 as const,
	performance_minutes: 8,
	capacity: 20,
	is_active: true,
	shopify_product_gid: "gid://shopify/Product/1",
	shopify_variant_gid: "gid://shopify/ProductVariant/1",
	created_at: "2026-01-01T00:00:00.000Z",
	updated_at: "2026-01-02T00:00:00.000Z",
};

const expectedClassConfig = {
	id: "class-1",
	organizationId: "org-1",
	festivalId: "fest-1",
	displayName: "Piano Solo Junior",
	classSubtypeId: "subtype-1",
	divisionId: "division-1",
	minimumAge: 7,
	maximumAge: 12,
	minimumPerformers: 3,
	maximumPerformers: 6,
	price: "45.00",
	maximumPerformancePieces: 2 as const,
	performanceMinutes: 8,
	capacity: 20,
	isActive: true,
	shopifyProductGid: "gid://shopify/Product/1",
	shopifyVariantGid: "gid://shopify/ProductVariant/1",
	createdAtIso: "2026-01-01T00:00:00.000Z",
	updatedAtIso: "2026-01-02T00:00:00.000Z",
};

describe("PostgresOrganizationRepository", () => {
	it("binds every festival column and makes the first festival primary", async () => {
		const value = await source(
			"../src/domains/catalog-repertoire/division-festival-repository.ts",
		);
		const createFestival = value.slice(
			value.indexOf("async createFestival("),
			value.indexOf("async findFestivalByName("),
		);

		expect(createFestival).toContain("is_primary,");
		expect(createFestival).toContain("NOT EXISTS (");
		expect(createFestival).toContain("WHERE organization_id = $2");
		expect(createFestival).toContain("$5, $6::date, $7::date");
	});

	it("does not add festival values to the invite insert", async () => {
		const value = await source(
			"../src/domains/tenant-org/app-user-membership-repository.ts",
		);
		const createInvite = value.slice(
			value.indexOf("async createInvite("),
			value.indexOf("async findInviteByToken("),
		);

		expect(createInvite).toContain("VALUES ($1, $2, $3, $4, $5, $6)");
		expect(createInvite).not.toContain("is_primary");
	});

	it("retries accompanist cohort contention and returns a typed conflict", async () => {
		const delegate = await source(
			"../src/repo/postgres-membership-grant-delegate.ts",
		);
		const helpers = await source(
			"../src/repo/postgres-membership-grant-helpers.ts",
		);
		const createGrant = delegate.slice(
			delegate.indexOf("async createAccompanistMembershipGrant("),
			delegate.indexOf("async findCurrentAccompanistMembershipGrant("),
		);

		expect(createGrant).toContain("attempt < 2");
		expect(createGrant).toContain("AccompanistMembershipCohortContentionError");
		expect(createGrant).toContain("attempt === 0");
		expect(createGrant).toContain("new AccompanistMembershipConflictError()");
		expect(helpers).toContain("RETURNING customer_id");
		expect(helpers).toContain("unique|duplicate|exclusion");
	});

	it("persists the write_inventory verification capability", async () => {
		const value = await source(
			"../src/repo/postgres-shopify-integration-delegate.ts",
		);

		expect(value).toContain("can_write_inventory");
		expect(value).toContain(
			'input.capabilities?.write_inventory === "granted"',
		);
	});

	describe("findFestivalClassConfigurationById", () => {
		let repo: PostgresOrganizationRepository;
		let unsafeSpy: ReturnType<typeof spyOn>;

		beforeEach(() => {
			repo = new PostgresOrganizationRepository("test_schema");
			spyOn(repo, "ensureReady").mockResolvedValue();
			unsafeSpy = spyOn(sql, "unsafe");
		});

		afterEach(() => {
			unsafeSpy.mockRestore();
		});

		it("returns null when not found", async () => {
			unsafeSpy.mockResolvedValueOnce([]);

			const result = await repo.findFestivalClassConfigurationById(
				"org-1",
				"fest-1",
				"non-existent",
			);

			expect(result).toBeNull();
			const calls = normalizedCalls(unsafeSpy);
			expect(calls).toContainEqual([
				expect.stringContaining(
					"FROM test_schema.festival_class_configurations WHERE organization_id = $1 AND festival_id = $2 AND id = $3 LIMIT 1",
				),
				["org-1", "fest-1", "non-existent"],
			]);
		});

		it("returns correct record when found", async () => {
			unsafeSpy.mockResolvedValueOnce([mockRow]);

			const result = await repo.findFestivalClassConfigurationById(
				"org-1",
				"fest-1",
				"class-1",
			);

			expect(result).toEqual(expectedClassConfig);
			const calls = normalizedCalls(unsafeSpy);
			expect(calls).toContainEqual([
				expect.stringContaining(
					"FROM test_schema.festival_class_configurations WHERE organization_id = $1 AND festival_id = $2 AND id = $3 LIMIT 1",
				),
				["org-1", "fest-1", "class-1"],
			]);
		});

		it("propagates unexpected database errors", async () => {
			const dbError = new Error("Connection failed");
			unsafeSpy.mockRejectedValueOnce(dbError);

			await expect(
				repo.findFestivalClassConfigurationById("org-1", "fest-1", "class-1"),
			).rejects.toThrow("Connection failed");
		});
	});

	describe("findActiveFestivalClassByShortName", () => {
		it("resolves an active class and festival in one scoped query", async () => {
			const repo = new PostgresOrganizationRepository("test_schema");
			const readySpy = spyOn(repo, "ensureReady").mockResolvedValue();
			const unsafeSpy = spyOn(sql, "unsafe").mockResolvedValueOnce([mockRow]);
			try {
				const result = await repo.findActiveFestivalClassByShortName(
					"org-1",
					" PNW2026 ",
					"class-1",
					"fest-1",
				);
				expect(result).toEqual(expectedClassConfig);
				expect(unsafeSpy).toHaveBeenCalledTimes(1);
				const [rawQuery, params] = unsafeSpy.mock.calls[0] as [
					string,
					unknown[],
				];
				const query = normalizeSql(rawQuery);
				expect(query).toContain("JOIN test_schema.festivals f");
				expect(query).toContain("c.organization_id = $1");
				expect(query).toContain("LOWER(f.short_name) = LOWER($2)");
				expect(query).toContain("c.id = $3 AND c.is_active = TRUE");
				expect(query).toContain("c.festival_id = $4");
				expect(params).toEqual(["org-1", "PNW2026", "class-1", "fest-1"]);
			} finally {
				unsafeSpy.mockRestore();
				readySpy.mockRestore();
			}
		});

		it("returns null when no active scoped class matches", async () => {
			const repo = new PostgresOrganizationRepository("test_schema");
			const readySpy = spyOn(repo, "ensureReady").mockResolvedValue();
			const unsafeSpy = spyOn(sql, "unsafe").mockResolvedValueOnce([]);
			try {
				expect(
					await repo.findActiveFestivalClassByShortName(
						"org-1",
						"pnw2026",
						"missing",
					),
				).toBeNull();
				expect(unsafeSpy).toHaveBeenCalledTimes(1);
				expect(unsafeSpy.mock.calls[0]?.[1]).toEqual([
					"org-1",
					"pnw2026",
					"missing",
					null,
				]);
			} finally {
				unsafeSpy.mockRestore();
				readySpy.mockRestore();
			}
		});
	});

	describe("updateFestivalClassConfiguration", () => {
		let repo: PostgresOrganizationRepository;
		let unsafeSpy: ReturnType<typeof spyOn>;

		beforeEach(() => {
			repo = new PostgresOrganizationRepository("test_schema");
			spyOn(repo, "ensureReady").mockResolvedValue();
			unsafeSpy = spyOn(sql, "unsafe");
		});

		afterEach(() => {
			unsafeSpy.mockRestore();
		});

		it("updates mutable fields without updating division_id or class_subtype_id", async () => {
			const updatedRow = {
				...mockRow,
				display_name: "Piano Solo Intermediate",
				minimum_age: 8,
				maximum_age: 14,
				price: "50.00",
				maximum_performance_pieces: 3 as const,
				performance_minutes: 10,
				capacity: 15,
				is_active: false,
				shopify_product_gid: "gid://shopify/Product/2",
				shopify_variant_gid: "gid://shopify/ProductVariant/2",
				updated_at: "2026-01-03T00:00:00.000Z",
			};

			unsafeSpy.mockResolvedValueOnce([updatedRow]);

			const result = await repo.updateFestivalClassConfiguration({
				id: "class-1",
				organizationId: "org-1",
				festivalId: "fest-1",
				displayName: "Piano Solo Intermediate",
				minimumAge: 8,
				maximumAge: 14,
				price: "50.00",
				maximumPerformancePieces: 3,
				performanceMinutes: 10,
				capacity: 15,
				isActive: false,
				shopifyProductGid: "gid://shopify/Product/2",
				shopifyVariantGid: "gid://shopify/ProductVariant/2",
			});

			expect(result).toEqual({
				...expectedClassConfig,
				displayName: "Piano Solo Intermediate",
				minimumAge: 8,
				maximumAge: 14,
				price: "50.00",
				maximumPerformancePieces: 3,
				performanceMinutes: 10,
				capacity: 15,
				isActive: false,
				shopifyProductGid: "gid://shopify/Product/2",
				shopifyVariantGid: "gid://shopify/ProductVariant/2",
				updatedAtIso: "2026-01-03T00:00:00.000Z",
			});

			const [query, params] = unsafeSpy.mock.calls[0] as [string, unknown[]];
			const setClause = query.slice(
				query.indexOf("SET"),
				query.indexOf("WHERE"),
			);

			expect(setClause).toContain("display_name = COALESCE($4, display_name)");
			expect(setClause).toContain("minimum_age = COALESCE($5, minimum_age)");
			expect(setClause).toContain("maximum_age = COALESCE($6, maximum_age)");
			expect(setClause).toContain("price = COALESCE($7, price)");
			expect(setClause).toContain(
				"maximum_performance_pieces = COALESCE($8, maximum_performance_pieces)",
			);
			expect(setClause).toContain(
				"performance_minutes = COALESCE($9, performance_minutes)",
			);
			expect(setClause).toContain("capacity = COALESCE($10, capacity)");
			expect(setClause).toContain("is_active = COALESCE($11, is_active)");
			expect(setClause).toContain(
				"shopify_product_gid = COALESCE($12, shopify_product_gid)",
			);
			expect(setClause).toContain(
				"shopify_variant_gid = COALESCE($13, shopify_variant_gid)",
			);
			expect(setClause).toContain("updated_at = NOW()");
			expect(setClause).not.toContain("division_id");
			expect(setClause).not.toContain("class_subtype_id");

			expect(params).toEqual([
				"org-1",
				"fest-1",
				"class-1",
				"Piano Solo Intermediate",
				8,
				14,
				"50.00",
				3,
				10,
				15,
				false,
				"gid://shopify/Product/2",
				"gid://shopify/ProductVariant/2",
				null,
				null,
			]);
		});

		it("passes nulls for omitted optional mutable fields to preserve existing values", async () => {
			unsafeSpy.mockResolvedValueOnce([mockRow]);

			await repo.updateFestivalClassConfiguration({
				id: "class-1",
				organizationId: "org-1",
				festivalId: "fest-1",
			});

			const [, params] = unsafeSpy.mock.calls[0] as [string, unknown[]];
			expect(params).toEqual([
				"org-1",
				"fest-1",
				"class-1",
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
				null,
			]);
		});

		it("confirms source SQL does not update division_id or class_subtype_id in SET clause", async () => {
			const value = await source(
				"../src/domains/catalog-repertoire/registration-catalog-helpers.ts",
			);
			const updateFn = value.slice(
				value.indexOf("export async function updateFestivalClassRow("),
				value.indexOf("export async function insertCapacityAuditRow("),
			);
			const setClause = updateFn.slice(
				updateFn.indexOf("SET"),
				updateFn.indexOf("WHERE"),
			);

			expect(setClause).not.toContain("division_id");
			expect(setClause).not.toContain("class_subtype_id");
		});

		it("throws error when festival class configuration is not found", async () => {
			unsafeSpy.mockResolvedValueOnce([]);

			await expect(
				repo.updateFestivalClassConfiguration({
					id: "missing",
					organizationId: "org-1",
					festivalId: "fest-1",
				}),
			).rejects.toThrow("Festival class configuration not found.");
		});

		it("maps foreign key violation (23503) code to AppError 400", async () => {
			unsafeSpy.mockRejectedValueOnce({ code: "23503" });

			const error = await repo
				.updateFestivalClassConfiguration({
					id: "class-1",
					organizationId: "org-1",
					festivalId: "fest-1",
				})
				.catch((e) => e);

			expect(error).toBeInstanceOf(AppError);
			expect(error.message).toBe(
				"Foreign key constraint violation in festival class configuration.",
			);
			expect(error.status).toBe(400);
		});

		it("maps foreign key violation (23503) errno to AppError 400", async () => {
			unsafeSpy.mockRejectedValueOnce({ errno: "23503" });

			const error = await repo
				.updateFestivalClassConfiguration({
					id: "class-1",
					organizationId: "org-1",
					festivalId: "fest-1",
				})
				.catch((e) => e);

			expect(error).toBeInstanceOf(AppError);
			expect(error.message).toBe(
				"Foreign key constraint violation in festival class configuration.",
			);
			expect(error.status).toBe(400);
		});

		it("maps unique constraint violation (23505) code to AppError 400", async () => {
			unsafeSpy.mockRejectedValueOnce({ code: "23505" });

			const error = await repo
				.updateFestivalClassConfiguration({
					id: "class-1",
					organizationId: "org-1",
					festivalId: "fest-1",
				})
				.catch((e) => e);

			expect(error).toBeInstanceOf(AppError);
			expect(error.message).toBe(
				"Unique constraint violation in festival class configuration.",
			);
			expect(error.status).toBe(400);
		});

		it("maps unique constraint violation (23505) errno to AppError 400", async () => {
			unsafeSpy.mockRejectedValueOnce({ errno: "23505" });

			const error = await repo
				.updateFestivalClassConfiguration({
					id: "class-1",
					organizationId: "org-1",
					festivalId: "fest-1",
				})
				.catch((e) => e);

			expect(error).toBeInstanceOf(AppError);
			expect(error.message).toBe(
				"Unique constraint violation in festival class configuration.",
			);
			expect(error.status).toBe(400);
		});

		it("maps check constraint violation (23514) code to AppError 400", async () => {
			unsafeSpy.mockRejectedValueOnce({ code: "23514" });

			const error = await repo
				.updateFestivalClassConfiguration({
					id: "class-1",
					organizationId: "org-1",
					festivalId: "fest-1",
				})
				.catch((e) => e);

			expect(error).toBeInstanceOf(AppError);
			expect(error.message).toBe(
				"Check constraint violation in festival class configuration.",
			);
			expect(error.status).toBe(400);
		});

		it("maps check constraint violation (23514) errno to AppError 400", async () => {
			unsafeSpy.mockRejectedValueOnce({ errno: "23514" });

			const error = await repo
				.updateFestivalClassConfiguration({
					id: "class-1",
					organizationId: "org-1",
					festivalId: "fest-1",
				})
				.catch((e) => e);

			expect(error).toBeInstanceOf(AppError);
			expect(error.message).toBe(
				"Check constraint violation in festival class configuration.",
			);
			expect(error.status).toBe(400);
		});

		it("rethrows AppError without modification", async () => {
			const customAppError = new AppError("Custom error", 422);
			unsafeSpy.mockRejectedValueOnce(customAppError);

			const error = await repo
				.updateFestivalClassConfiguration({
					id: "class-1",
					organizationId: "org-1",
					festivalId: "fest-1",
				})
				.catch((e) => e);

			expect(error).toBe(customAppError);
		});

		it("rethrows unexpected generic errors", async () => {
			const unexpectedError = new Error("Database network failure");
			unsafeSpy.mockRejectedValueOnce(unexpectedError);

			const error = await repo
				.updateFestivalClassConfiguration({
					id: "class-1",
					organizationId: "org-1",
					festivalId: "fest-1",
				})
				.catch((e) => e);

			expect(error).toBe(unexpectedError);
		});
	});

	describe("findActiveTeacherEntitlementGrant and findCurrentAccompanistMembershipGrant", () => {
		let repo: PostgresOrganizationRepository;
		let unsafeSpy: ReturnType<typeof spyOn>;

		beforeEach(() => {
			repo = new PostgresOrganizationRepository("test_schema");
			spyOn(repo, "ensureReady").mockResolvedValue();
			unsafeSpy = spyOn(sql, "unsafe");
		});

		afterEach(() => {
			unsafeSpy.mockRestore();
		});

		it("findActiveTeacherEntitlementGrant queries with division, active lifecycle, and deterministic ORDER BY created_at ASC, id ASC LIMIT 1", async () => {
			const dbRow = {
				id: "grant-1",
				organization_id: "org-1",
				customer_id: "teacher-1",
				entitlement_class: "teacher_membership",
				offering_id: "offering-1",
				duration_days: 365,
				division_id: "div-1",
				division_name_snapshot: "Junior Piano",
				paid_amount: "50.00",
				paid_currency_code: "USD",
				checkout_intent_id: "intent-1",
				shopify_order_gid: "gid://shopify/Order/1",
				shopify_order_line_gid: "gid://shopify/LineItem/1",
				starts_on: "2026-01-01",
				ends_on: "2027-01-01",
				status: "active",
				created_at: "2026-01-01T00:00:00.000Z",
			};
			unsafeSpy.mockResolvedValueOnce([dbRow]);

			const result = await repo.findActiveTeacherEntitlementGrant({
				organizationId: "org-1",
				customerId: "teacher-1",
				divisionId: "div-1",
			});

			expect(result).toEqual({
				id: "grant-1",
				organizationId: "org-1",
				customerId: "teacher-1",
				entitlementClass: "teacher_membership",
				offeringId: "offering-1",
				durationDays: 365,
				divisionId: "div-1",
				divisionNameSnapshot: "Junior Piano",
				paidAmount: "50.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "intent-1",
				shopifyOrderGid: "gid://shopify/Order/1",
				shopifyOrderLineGid: "gid://shopify/LineItem/1",
				startsOn: "2026-01-01",
				endsOn: "2027-01-01",
				status: "active",
				createdAtIso: "2026-01-01T00:00:00.000Z",
			});
			const calls = normalizedCalls(unsafeSpy);
			const [grantQuery, grantParams] = calls[0] ?? ["", []];
			expect(grantParams).toEqual(["org-1", "teacher-1", "div-1"]);
			expect(grantQuery).toContain(
				"LEFT JOIN test_schema.teacher_profiles tp ON",
			);
			expect(grantQuery).toContain(
				"LEFT JOIN test_schema.teacher_profile_divisions tpd ON",
			);
			expect(grantQuery).toMatch(
				/\(\(tp\.id IS NOT NULL AND tpd\.division_id\s*=\s*\$3\) OR \(tp\.id IS NULL AND ed\.division_id\s*=\s*\$3\)\)/,
			);
			expect(grantQuery).toContain(
				"AND e.revoked_at IS NULL AND (e.superseded_on IS NULL OR e.superseded_on > (NOW() AT TIME ZONE o.timezone)::date) AND e.starts_on <= (NOW() AT TIME ZONE o.timezone)::date AND e.ends_on > (NOW() AT TIME ZONE o.timezone)::date ORDER BY e.created_at ASC, e.id ASC LIMIT 1",
			);
		});

		it("findActiveTeacherEntitlementGrant returns null when no active grant matches", async () => {
			unsafeSpy.mockResolvedValueOnce([]);
			const result = await repo.findActiveTeacherEntitlementGrant({
				organizationId: "org-1",
				customerId: "teacher-1",
				divisionId: "div-missing",
			});
			expect(result).toBeNull();
		});

		it("findCurrentAccompanistMembershipGrant queries with active lifecycle and deterministic ORDER BY e.created_at ASC, e.id ASC LIMIT 1", async () => {
			const dbRow = {
				id: "acc-grant-1",
				organization_id: "org-1",
				customer_id: "acc-1",
				normalized_email: "acc@example.com",
				offering_id: "offering-acc",
				offering_name_snapshot: "Accompanist Membership",
				source: "accompanist_form",
				contact_name: "Sam Acc",
				contact_email: "acc@example.com",
				contact_city: "Seattle",
				contact_phone: "555-0100",
				divisions: [{ divisionId: "div-1", divisionName: "Junior Piano" }],
				starts_on: "2026-01-01",
				ends_on: "2027-01-01",
				status: "active",
				is_current: true,
				created_at: "2026-01-01T00:00:00.000Z",
			};
			unsafeSpy.mockResolvedValueOnce([dbRow]);

			const result = await repo.findCurrentAccompanistMembershipGrant({
				organizationId: "org-1",
				customerId: "acc-1",
			});

			expect(result).toEqual({
				id: "acc-grant-1",
				organizationId: "org-1",
				customerId: "acc-1",
				normalizedEmail: "acc@example.com",
				offeringId: "offering-acc",
				offeringNameSnapshot: "Accompanist Membership",
				source: "accompanist_form",
				contact: {
					name: "Sam Acc",
					email: "acc@example.com",
					city: "Seattle",
					phone: "555-0100",
				},
				divisions: [{ divisionId: "div-1", divisionName: "Junior Piano" }],
				startsOn: "2026-01-01",
				endsOn: "2027-01-01",
				status: "active",
				isCurrent: true,
				createdAtIso: "2026-01-01T00:00:00.000Z",
			});
			const calls = normalizedCalls(unsafeSpy);
			expect(calls).toContainEqual([
				expect.stringContaining(
					"WHERE e.organization_id=$1 AND e.customer_id=$2 AND e.entitlement_class='accompanist_membership' AND e.revoked_at IS NULL AND (e.superseded_on IS NULL OR e.superseded_on > (NOW() AT TIME ZONE o.timezone)::date) AND e.starts_on <= (NOW() AT TIME ZONE o.timezone)::date AND e.ends_on > (NOW() AT TIME ZONE o.timezone)::date",
				),
				["org-1", "acc-1"],
			]);
			expect(calls).toContainEqual([
				expect.stringContaining("ORDER BY e.created_at ASC, e.id ASC LIMIT 1"),
				["org-1", "acc-1"],
			]);
		});

		it("listAccompanistMembershipGrants derives superseded status and excludes superseded grants when currentOnly is true", async () => {
			unsafeSpy.mockResolvedValueOnce([
				{
					id: "acc-grant-sup",
					organization_id: "org-1",
					customer_id: "acc-1",
					normalized_email: "acc@example.com",
					offering_id: "offering-acc",
					offering_name_snapshot: "Accompanist Membership",
					source: "accompanist_form",
					contact_name: "Sam Acc",
					contact_email: "acc@example.com",
					contact_city: "Seattle",
					contact_phone: "555-0100",
					divisions: [{ divisionId: "div-1", divisionName: "Junior Piano" }],
					starts_on: "2026-01-01",
					ends_on: "2027-01-01",
					status: "superseded",
					is_current: false,
					created_at: "2026-01-01T00:00:00.000Z",
				},
			]);

			const result = await repo.listAccompanistMembershipGrants({
				organizationId: "org-1",
				customerId: "acc-1",
				currentOnly: true,
			});

			expect(result[0]).toMatchObject({
				id: "acc-grant-sup",
				status: "superseded",
				isCurrent: false,
			});
			const calls = normalizedCalls(unsafeSpy);
			expect(calls).toContainEqual([
				expect.stringContaining(
					"WHEN e.revoked_at IS NOT NULL THEN 'revoked' WHEN e.superseded_on IS NOT NULL AND e.superseded_on <= (NOW() AT TIME ZONE o.timezone)::date THEN 'superseded'",
				),
				["org-1", "acc-1", null, true],
			]);
			expect(calls).toContainEqual([
				expect.stringContaining(
					"AND ($4::boolean = FALSE OR (e.revoked_at IS NULL AND (e.superseded_on IS NULL OR e.superseded_on > (NOW() AT TIME ZONE o.timezone)::date) AND e.starts_on <= (NOW() AT TIME ZONE o.timezone)::date AND e.ends_on > (NOW() AT TIME ZONE o.timezone)::date))",
				),
				["org-1", "acc-1", null, true],
			]);
		});

		it("findCurrentAccompanistMembershipGrant returns null when no current grant matches", async () => {
			unsafeSpy.mockResolvedValueOnce([]);
			const result = await repo.findCurrentAccompanistMembershipGrant({
				organizationId: "org-1",
				customerId: "acc-missing",
			});
			expect(result).toBeNull();
		});
	});

	describe("Festival class capacity audit logs", () => {
		let repo: PostgresOrganizationRepository;
		let unsafeSpy: ReturnType<typeof spyOn>;

		beforeEach(() => {
			repo = new PostgresOrganizationRepository("test_schema");
			spyOn(repo, "ensureReady").mockResolvedValue();
			unsafeSpy = spyOn(sql, "unsafe");
		});

		afterEach(() => {
			unsafeSpy.mockRestore();
		});

		it("records class_created and capacity_updated audit entries with derived defaults", async () => {
			unsafeSpy.mockResolvedValueOnce([
				{
					id: "audit-1",
					organization_id: "org-1",
					festival_id: "fest-1",
					festival_class_id: "class-1",
					actor_uid: "admin-1",
					action: "class_created",
					previous_capacity: null,
					new_capacity: 100,
					placed_count_at_change: 0,
					availability_after_change: "open",
					created_at: "2026-01-01T00:00:00.000Z",
				},
			]);

			const createdAudit = await repo.recordFestivalClassCapacityAudit({
				id: "audit-1",
				organizationId: "org-1",
				festivalId: "fest-1",
				festivalClassId: "class-1",
				actorUid: "admin-1",
				previousCapacity: null,
				newCapacity: 100,
				placedCountAtChange: 0,
				createdAtIso: "2026-01-01T00:00:00.000Z",
			});

			expect(createdAudit).toEqual({
				id: "audit-1",
				organizationId: "org-1",
				festivalId: "fest-1",
				festivalClassId: "class-1",
				actorUid: "admin-1",
				action: "class_created",
				previousCapacity: null,
				newCapacity: 100,
				placedCountAtChange: 0,
				availabilityAfterChange: "open",
				createdAtIso: "2026-01-01T00:00:00.000Z",
			});
			expect(unsafeSpy).toHaveBeenCalledWith(
				expect.stringContaining(
					"INSERT INTO test_schema.festival_class_capacity_audit_logs",
				),
				[
					"audit-1",
					"org-1",
					"fest-1",
					"class-1",
					"admin-1",
					"class_created",
					null,
					100,
					0,
					"open",
					"2026-01-01T00:00:00.000Z",
				],
			);

			unsafeSpy.mockResolvedValueOnce([
				{
					id: "audit-2",
					organization_id: "org-1",
					festival_id: "fest-1",
					festival_class_id: "class-1",
					actor_uid: null,
					action: "capacity_updated",
					previous_capacity: 100,
					new_capacity: 2,
					placed_count_at_change: 2,
					availability_after_change: "waitlist",
					created_at: "2026-01-02T00:00:00.000Z",
				},
			]);

			const updatedAudit = await repo.recordFestivalClassCapacityAudit({
				id: "audit-2",
				organizationId: "org-1",
				festivalId: "fest-1",
				festivalClassId: "class-1",
				previousCapacity: 100,
				newCapacity: 2,
				placedCountAtChange: 2,
			});

			expect(updatedAudit).toEqual({
				id: "audit-2",
				organizationId: "org-1",
				festivalId: "fest-1",
				festivalClassId: "class-1",
				actorUid: null,
				action: "capacity_updated",
				previousCapacity: 100,
				newCapacity: 2,
				placedCountAtChange: 2,
				availabilityAfterChange: "waitlist",
				createdAtIso: "2026-01-02T00:00:00.000Z",
			});
		});

		it("lists capacity audit entries ordered by created_at DESC, id DESC", async () => {
			unsafeSpy.mockResolvedValueOnce([
				{
					id: "audit-2",
					organization_id: "org-1",
					festival_id: "fest-1",
					festival_class_id: "class-1",
					actor_uid: "admin-1",
					action: "capacity_updated",
					previous_capacity: 100,
					new_capacity: 50,
					placed_count_at_change: 10,
					availability_after_change: "open",
					created_at: "2026-01-02T00:00:00.000Z",
				},
			]);

			const audits = await repo.listFestivalClassCapacityAudits(
				"org-1",
				"class-1",
			);

			expect(audits).toEqual([
				{
					id: "audit-2",
					organizationId: "org-1",
					festivalId: "fest-1",
					festivalClassId: "class-1",
					actorUid: "admin-1",
					action: "capacity_updated",
					previousCapacity: 100,
					newCapacity: 50,
					placedCountAtChange: 10,
					availabilityAfterChange: "open",
					createdAtIso: "2026-01-02T00:00:00.000Z",
				},
			]);
			const calls = normalizedCalls(unsafeSpy);
			expect(calls).toContainEqual([
				expect.stringContaining(
					"FROM test_schema.festival_class_capacity_audit_logs WHERE organization_id = $1 AND festival_class_id = $2 ORDER BY created_at DESC, id DESC",
				),
				["org-1", "class-1"],
			]);
		});
	});

	describe("updateFestivalRegistrationWindow", () => {
		let repo: PostgresOrganizationRepository;
		let unsafeSpy: ReturnType<typeof spyOn>;

		beforeEach(() => {
			repo = new PostgresOrganizationRepository("test_schema");
			spyOn(repo, "ensureReady").mockResolvedValue();
			unsafeSpy = spyOn(sql, "unsafe");
		});

		afterEach(() => {
			unsafeSpy.mockRestore();
		});

		it("updates registration_opens_at and registration_closes_at and maps Date/string/null", async () => {
			unsafeSpy.mockResolvedValueOnce([
				{
					id: "fest-1",
					organization_id: "org-1",
					code: "abc123",
					short_name: "spring-27",
					is_primary: true,
					name: "Spring Festival",
					start_date: "2027-06-10",
					end_date: "2027-06-12",
					registration_opens_at: new Date("2027-03-01T00:00:00.000Z"),
					registration_closes_at: "2027-05-01T23:59:59.999Z",
					created_at: "2027-01-01T00:00:00.000Z",
				},
			]);

			const result = await repo.updateFestivalRegistrationWindow(
				"org-1",
				"fest-1",
				{
					registrationOpensAt: "2027-03-01T00:00:00.000Z",
					registrationClosesAt: "2027-05-01T23:59:59.999Z",
				},
			);

			expect(result).toEqual({
				id: "fest-1",
				organizationId: "org-1",
				code: "abc123",
				shortName: "spring-27",
				isPrimary: true,
				name: "Spring Festival",
				startDate: "2027-06-10",
				endDate: "2027-06-12",
				registrationOpensAt: "2027-03-01T00:00:00.000Z",
				registrationClosesAt: "2027-05-01T23:59:59.999Z",
				createdAtIso: "2027-01-01T00:00:00.000Z",
			});
			expect(unsafeSpy).toHaveBeenCalledWith(
				expect.stringContaining("SET registration_opens_at = $3"),
				[
					"org-1",
					"fest-1",
					"2027-03-01T00:00:00.000Z",
					"2027-05-01T23:59:59.999Z",
				],
			);
		});

		it("normalizes Postgres timestamptz strings to canonical UTC ISO for window eligibility", async () => {
			unsafeSpy.mockResolvedValueOnce([
				{
					id: "fest-1",
					organization_id: "org-1",
					code: "SPRING",
					short_name: "spring-27",
					is_primary: true,
					name: "PAFE Spring Festival",
					start_date: "2027-03-30",
					end_date: "2027-04-03",
					registration_opens_at: "2027-01-12 20:00:00+00",
					registration_closes_at: "2027-02-16 23:59:00-08",
					created_at: "2027-01-01 00:00:00+00",
				},
			]);

			const result = await repo.updateFestivalRegistrationWindow(
				"org-1",
				"fest-1",
				{
					registrationOpensAt: "2027-01-12T20:00:00.000Z",
					registrationClosesAt: "2027-02-17T07:59:00.000Z",
				},
			);

			expect(result.registrationOpensAt).toBe("2027-01-12T20:00:00.000Z");
			expect(result.registrationClosesAt).toBe("2027-02-17T07:59:00.000Z");
			expect(
				isFestivalRegistrationOpen(
					result,
					new Date("2027-01-12T20:00:00.000Z"),
					"America/Los_Angeles",
				),
			).toBe(true);
		});

		it("throws when festival is not found", async () => {
			unsafeSpy.mockResolvedValueOnce([]);

			await expect(
				repo.updateFestivalRegistrationWindow("org-1", "missing", {
					registrationOpensAt: null,
					registrationClosesAt: null,
				}),
			).rejects.toThrow("Festival not found.");
		});
	});

	describe("teacher membership entitlement supersession and overlap handling", () => {
		let repo: PostgresOrganizationRepository;
		let unsafeSpy: ReturnType<typeof spyOn>;
		let beginSpy: ReturnType<typeof spyOn>;

		const validGrantInput = {
			organizationId: "org-1",
			customerId: "teacher-1",
			verifiedIdentityEmail: "teacher@example.com",
			entitlementClass: "teacher_membership" as const,
			offeringId: "offering-1",
			durationDays: 365,
			divisionId: "div-1",
			divisionNameSnapshot: "Junior Piano",
			paidAmount: "50.00",
			paidCurrencyCode: "USD",
			checkoutIntentId: "intent-1",
			shopifyOrderGid: "gid://shopify/Order/1",
			shopifyOrderLineGid: "gid://shopify/LineItem/1",
			startsOn: "2026-12-15",
			endsOn: "2027-12-15",
			status: "active" as const,
		};

		beforeEach(() => {
			repo = new PostgresOrganizationRepository("test_schema");
			spyOn(repo, "ensureReady").mockResolvedValue();
			unsafeSpy = spyOn(sql, "unsafe");
			beginSpy = spyOn(sql, "begin").mockImplementation(((
				cb: (tx: { unsafe: typeof sql.unsafe }) => unknown,
			) =>
				cb({
					unsafe: unsafeSpy as unknown as typeof sql.unsafe,
				})) as unknown as typeof sql.begin);
		});

		afterEach(() => {
			beginSpy.mockRestore();
			unsafeSpy.mockRestore();
		});

		it("createEntitlementGrantSnapshot sets superseded_on on renewal-window grant and inserts new grant", async () => {
			unsafeSpy
				.mockResolvedValueOnce([{ customer_id: "teacher-1" }])
				.mockResolvedValueOnce([{ ends_on: "2027-01-01" }])
				.mockResolvedValueOnce([{ id: "grant-new" }])
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([]);

			const created =
				await repo.createEntitlementGrantSnapshot(validGrantInput);

			expect(created.organizationId).toBe("org-1");
			expect(created.startsOn).toBe("2026-12-15");
			expect(created.endsOn).toBe("2028-01-01");
			const calls = normalizedCalls(unsafeSpy);
			expect(calls).toContainEqual([
				expect.stringContaining(
					"UPDATE test_schema.membership_entitlements SET superseded_on = $4::date, superseded_at = NOW(), superseded_by_grant_id = $5 WHERE organization_id = $1 AND customer_id = $2 AND entitlement_class = $3 AND revoked_at IS NULL AND superseded_on IS NULL AND starts_on <= $4::date AND ends_on > $4::date AND ends_on <= ($4::date + INTERVAL '30 days')::date",
				),
				["org-1", "teacher-1", "teacher_membership", "2026-12-15", created.id],
			]);
			expect(calls).toContainEqual([
				expect.stringContaining(
					"INSERT INTO test_schema.membership_entitlements",
				),
				[
					created.id,
					"org-1",
					"teacher-1",
					"teacher_membership",
					"offering-1",
					"2026-12-15",
					"2028-01-01",
				],
			]);
		});

		it("createEntitlementGrantSnapshot translates exclusion constraint violation (23P01) into overlap error", async () => {
			unsafeSpy
				.mockResolvedValueOnce([{ customer_id: "teacher-1" }])
				.mockResolvedValueOnce([])
				.mockRejectedValueOnce({ code: "23P01" });

			await expect(
				repo.createEntitlementGrantSnapshot(validGrantInput),
			).rejects.toThrow(
				"Teacher Membership entitlement intervals may not overlap.",
			);
		});

		it("listEntitlementGrantSnapshots maps superseded_on and status", async () => {
			unsafeSpy.mockResolvedValueOnce([
				{
					id: "grant-old",
					organization_id: "org-1",
					customer_id: "teacher-1",
					entitlement_class: "teacher_membership",
					offering_id: "offering-1",
					duration_days: 365,
					division_id: "div-1",
					division_name_snapshot: "Junior Piano",
					paid_amount: "50.00",
					paid_currency_code: "USD",
					checkout_intent_id: "intent-old",
					shopify_order_gid: "gid://shopify/Order/1",
					shopify_order_line_gid: "gid://shopify/LineItem/1",
					starts_on: "2026-01-01",
					ends_on: "2027-01-01",
					superseded_on: "2026-12-15",
					superseded_at: "2026-12-15T12:00:00.000Z",
					superseded_by_grant_id: "grant-new",
					status: "active",
					created_at: "2026-01-01T00:00:00.000Z",
				},
			]);

			const grants = await repo.listEntitlementGrantSnapshots(
				"org-1",
				"teacher-1",
			);

			expect(grants).toEqual([
				{
					id: "grant-old",
					organizationId: "org-1",
					customerId: "teacher-1",
					entitlementClass: "teacher_membership",
					offeringId: "offering-1",
					durationDays: 365,
					divisionId: "div-1",
					divisionNameSnapshot: "Junior Piano",
					paidAmount: "50.00",
					paidCurrencyCode: "USD",
					checkoutIntentId: "intent-old",
					shopifyOrderGid: "gid://shopify/Order/1",
					shopifyOrderLineGid: "gid://shopify/LineItem/1",
					startsOn: "2026-01-01",
					endsOn: "2027-01-01",
					supersededOn: "2026-12-15",
					supersededAt: "2026-12-15T12:00:00.000Z",
					supersededByGrantId: "grant-new",
					status: "active",
					createdAtIso: "2026-01-01T00:00:00.000Z",
				},
			]);
			expect(unsafeSpy).toHaveBeenCalledWith(
				expect.stringContaining(
					"WHEN e.superseded_on IS NOT NULL AND e.superseded_on <= (NOW() AT TIME ZONE o.timezone)::date THEN 'superseded'",
				),
				["org-1", "teacher-1"],
			);
		});

		it("listActiveTeachersForDivision and getPublicDirectoryProfiles filter out superseded grants", async () => {
			unsafeSpy.mockResolvedValueOnce([{ id: "teacher-1", name: "Teacher 1" }]);
			const teachers = await repo.listActiveTeachersForDivision(
				"org-1",
				"div-1",
			);
			expect(teachers).toEqual([{ id: "teacher-1", name: "Teacher 1" }]);
			const [activeTeachersQuery, activeTeachersParams] = normalizedCalls(
				unsafeSpy,
			)[0] ?? ["", []];
			expect(activeTeachersParams).toEqual(["org-1", "div-1"]);
			expect(activeTeachersQuery).toContain(
				"LEFT JOIN test_schema.teacher_profiles tp ON",
			);
			expect(activeTeachersQuery).toContain(
				"LEFT JOIN test_schema.teacher_profile_divisions tpd ON",
			);
			expect(activeTeachersQuery).toMatch(
				/\(\(tp\.id IS NOT NULL AND tpd\.division_id\s*=\s*\$2\) OR \(tp\.id IS NULL AND ed\.division_id\s*=\s*\$2\)\)/,
			);
			expect(activeTeachersQuery).toContain(
				"AND (e.superseded_on IS NULL OR e.superseded_on > (NOW() AT TIME ZONE o.timezone)::date)",
			);

			unsafeSpy
				.mockResolvedValueOnce([{ customer_id: "teacher-1" }])
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([]);
			await repo.getPublicDirectoryProfiles("org-1");
			expect(unsafeSpy).toHaveBeenCalledWith(
				expect.stringContaining(
					"AND (e.superseded_on IS NULL OR e.superseded_on > (NOW() AT TIME ZONE o.timezone)::date)",
				),
				["org-1"],
			);
		});
	});

	describe("listFestivals read cache", () => {
		let unsafeSpy: ReturnType<typeof spyOn> | undefined;

		afterEach(() => {
			unsafeSpy?.mockRestore();
			unsafeSpy = undefined;
		});

		it("PostgresOrgReadCache.getOrLoadFestivals caches across calls and reloads after invalidateCatalog", async () => {
			const cache = new PostgresOrgReadCache();
			const invalidator = new DomainCacheInvalidator();
			cache.bind(invalidator);

			const festival = {
				id: "fest-1",
				organizationId: "org-1",
				code: "2026-spring",
				shortName: "spring-2026",
				isPrimary: true,
				name: "Spring Festival 2026",
				startDate: "2026-04-01",
				endDate: "2026-04-03",
				registrationOpensAt: null,
				registrationClosesAt: null,
				createdAtIso: "2026-01-01T00:00:00.000Z",
			};
			let loaderCalls = 0;
			const loader = async () => {
				loaderCalls += 1;
				return [festival];
			};

			expect(await cache.getOrLoadFestivals("org-1", loader)).toEqual([
				festival,
			]);
			expect(await cache.getOrLoadFestivals("org-1", loader)).toEqual([
				festival,
			]);
			expect(loaderCalls).toBe(1);

			cache.invalidateCatalog("org-1");
			expect(await cache.getOrLoadFestivals("org-1", loader)).toEqual([
				festival,
			]);
			expect(loaderCalls).toBe(2);
		});

		it("caches listFestivals SQL queries when bound and invalidates on FestivalCatalogUpdated", async () => {
			const repo = new PostgresOrganizationRepository("test_schema");
			spyOn(repo, "ensureReady").mockResolvedValue();
			unsafeSpy = spyOn(sql, "unsafe");

			const invalidator = new DomainCacheInvalidator();
			repo.bindCacheInvalidator(invalidator);

			const row1 = {
				id: "fest-1",
				organization_id: "org-1",
				code: "2026-spring",
				short_name: "spring-2026",
				is_primary: true,
				name: "Spring Festival 2026",
				start_date: "2026-04-01",
				end_date: "2026-04-03",
				registration_opens_at: null,
				registration_closes_at: null,
				created_at: "2026-01-01T00:00:00.000Z",
			};
			const row2 = {
				...row1,
				name: "Spring Festival 2026 Updated",
			};
			unsafeSpy.mockResolvedValueOnce([row1]).mockResolvedValueOnce([row2]);

			const first = await repo.listFestivals("org-1");
			const second = await repo.listFestivals("org-1");

			expect(first).toHaveLength(1);
			expect(first[0]?.name).toBe("Spring Festival 2026");
			expect(second).toEqual(first);
			expect(unsafeSpy).toHaveBeenCalledTimes(1);

			invalidator.emit({
				type: "FestivalCatalogUpdated",
				organizationId: "org-1",
			});

			const third = await repo.listFestivals("org-1");
			expect(third[0]?.name).toBe("Spring Festival 2026 Updated");
			expect(unsafeSpy).toHaveBeenCalledTimes(2);
		});
	});
});
