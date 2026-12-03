import { describe, expect, it, spyOn } from "bun:test";
import type {
	AuthenticatedUser,
	OrganizationRole,
	RegistrarLookupResponse,
} from "@festival/common";
import { sql } from "bun";
import { createApp } from "../src/app.js";
import type { AuthVerifier } from "../src/auth/types.js";
import {
	ClassRegistrationService,
	InMemoryClassRegistrationRepository,
} from "../src/domains/class-registration/index.js";
import { InMemoryAppUserRepository } from "../src/repo/in-memory-app-user-repository.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";

const ORIGIN = "https://festival.test";

const NULL_ROW_FIELDS = Object.fromEntries(
	(
		"queued_at offered_at registered_at withdrawn_at discarded_at " +
		"r_checkout_intent_id r_shopify_order_gid r_paid_amount_cents " +
		"r_paid_currency_code r_admitted_cart_reference ci_id ci_correlation_id " +
		"ci_cart_reference ci_status ci_expires_at ci_amount ci_currency_code " +
		"sop_order_gid sop_fully_paid_at sop_currency_code"
	)
		.split(" ")
		.map((k) => [k, null]),
);

function makeRegRow(
	overrides: Record<string, unknown> & { id: string; state: string },
) {
	return {
		...NULL_ROW_FIELDS,
		festival_id: "fest-a1",
		festival_short_name: "spring-2026",
		festival_name: "Spring 2026",
		festival_class_id: "cls-1",
		class_name: "Piano Solo",
		child_id: "ch-1",
		child_name: "Aria Chen",
		parent_customer_id: "p-1",
		parent_name: "Mei Chen",
		parent_email: "mei@example.com",
		...overrides,
	};
}

async function createRegistrarFixture() {
	const now = new Date("2026-06-01T12:00:00.000Z");
	const repo = new InMemoryOrganizationRepository(() => now);
	Object.assign(repo, { schema: "registrar_test" });
	const regRepo = new InMemoryClassRegistrationRepository();
	const registrationService = new ClassRegistrationService(regRepo);

	const orgA = await repo.createOrganization({ name: "Org A", slug: "org-a" });
	const orgB = await repo.createOrganization({ name: "Org B", slug: "org-b" });
	const mkUser = (id: string, name: string): AuthenticatedUser => ({
		uid: `uid-${id}`,
		email: `${id}@test.com`,
		displayName: name,
	});
	const users: Record<string, AuthenticatedUser> = {
		"admin-a": mkUser("admin-a", "Admin A"),
		"registrar-a": mkUser("reg-a", "Registrar A"),
		"readonly-a": mkUser("ro-a", "ReadOnly A"),
		"registrar-b": mkUser("reg-b", "Registrar B"),
	};
	const addMember = async (
		orgId: string,
		token: keyof typeof users,
		role: OrganizationRole,
	) => {
		const u = await repo.upsertUser(users[token]);
		await repo.createMembership({
			organizationId: orgId,
			userId: u.id,
			role,
			origin: "creator",
		});
	};
	await Promise.all([
		addMember(orgA.id, "admin-a", "Admin"),
		addMember(orgA.id, "registrar-a", "Registrar"),
		addMember(orgA.id, "readonly-a", "Read Only"),
		addMember(orgB.id, "registrar-b", "Registrar"),
	]);

	const mkFest = (
		id: string,
		organizationId: string,
		code: string,
		shortName: string,
		name: string,
	) =>
		repo.createFestival({
			id,
			organizationId,
			code,
			shortName,
			name,
			startDate: "2026-07-01",
			endDate: "2026-07-10",
		});
	const festA1 = await mkFest(
		"fest-a1",
		orgA.id,
		"A126",
		"spring-2026",
		"Spring 2026",
	);
	const festA2 = await mkFest(
		"fest-a2",
		orgA.id,
		"A226",
		"fall-2026",
		"Fall 2026",
	);
	const festB1 = await mkFest(
		"fest-b1",
		orgB.id,
		"B126",
		"other-2026",
		"Other Org 2026",
	);
	const divA = await repo.createDivision({
		organizationId: orgA.id,
		displayName: "Piano",
		normalizedName: "piano",
	});
	const subA = await repo.createRegistrationCatalogValue({
		organizationId: orgA.id,
		kind: "class_subtype",
		displayName: "Solo",
		normalizedName: "solo",
	});
	const clsA1 = await repo.createFestivalClassConfiguration({
		organizationId: orgA.id,
		festivalId: festA1.id,
		displayName: "Piano Solo",
		classSubtypeId: subA.id,
		divisionId: divA.id,
		minimumAge: 8,
		maximumAge: 18,
		price: "50.00",
		maximumPerformancePieces: 2,
		performanceMinutes: 10,
		capacity: 5,
		isActive: true,
	});
	regRepo.registerClass(orgA.id, clsA1.id, {
		festivalId: festA1.id,
		capacity: 5,
		collaborative: false,
	});
	const seededReg = await registrationService.createWaitlistRegistration({
		organizationId: orgA.id,
		festivalId: festA1.id,
		festivalClassId: clsA1.id,
		parentCustomerId: "p-1",
		childId: "ch-1",
		actor: { actorType: "parent", actorId: "p-1" },
	});
	const authVerifier: AuthVerifier = {
		async verify(token: string) {
			const user = users[token];
			if (!user) throw new Error("Unauthorized");
			return user;
		},
	};
	const { app } = await createApp({
		env: { port: 3000, trustProxyHeaders: false, publicOrigin: ORIGIN },
		repository: repo,
		appUserRepository: new InMemoryAppUserRepository(),
		authVerifier,
		classRegistrationRepository: regRepo,
		classRegistrationService: registrationService,
	});
	const lookup = (
		slug: string,
		fest: string,
		q: string,
		token = "registrar-a",
	) =>
		app.request(
			`/api/organizations/${slug}/festivals/${fest}/registrar/lookup?q=${encodeURIComponent(q)}`,
			{ headers: { Authorization: `Bearer ${token}` } },
		);
	return { app, lookup, orgA, orgB, festA1, festA2, festB1, seededReg };
}

describe("Registrar Lookup (GET /api/organizations/:slug/festivals/:festivalShortName/registrar/lookup)", () => {
	it("classifies all 5 evidence categories, marks stale/unverifiable checkouts, and gates draft/discarded rows to checkout/payment evidence", async () => {
		const { lookup, orgA, festA1 } = await createRegistrarFixture();
		const unsafeSpy = spyOn(sql, "unsafe");
		try {
			unsafeSpy
				.mockResolvedValueOnce([
					makeRegRow({
						id: "reg-no-order",
						state: "waitlist",
						queued_at: "2026-05-10T10:00:00.000Z",
					}),
					makeRegRow({
						id: "reg-unresolved-active",
						state: "available_for_registration",
						offered_at: "2026-05-11T10:00:00.000Z",
						ci_id: "ci-active-1",
						ci_correlation_id: "corr-active-1",
						ci_status: "checkout_started",
						ci_expires_at: "2030-01-01T00:00:00.000Z",
					}),
					makeRegRow({
						id: "reg-unresolved-stale",
						state: "available_for_registration",
						offered_at: "2026-05-11T11:00:00.000Z",
						ci_id: "ci-stale-1",
						ci_correlation_id: "corr-stale-1",
						ci_status: "expired",
						ci_expires_at: "2026-05-12T00:00:00.000Z",
					}),
					makeRegRow({
						id: "reg-paid-awaiting",
						state: "draft",
						r_checkout_intent_id: "ci-paid-1",
						ci_id: "ci-paid-1",
						ci_correlation_id: "corr-paid-1",
						ci_status: "completed",
						ci_amount: "50.00",
						ci_currency_code: "USD",
						sop_order_gid: "gid://shopify/Order/99001122",
						sop_fully_paid_at: "2026-05-13T12:00:00.000Z",
						sop_currency_code: "USD",
					}),
					makeRegRow({
						id: "reg-completed",
						state: "registered",
						registered_at: "2026-05-14T12:00:00.000Z",
						r_shopify_order_gid: "gid://shopify/Order/88776655",
						r_paid_amount_cents: 5000,
						r_paid_currency_code: "USD",
						sop_order_gid: "gid://shopify/Order/88776655",
						sop_fully_paid_at: "2026-05-14T11:59:00.000Z",
						sop_currency_code: "USD",
					}),
					makeRegRow({
						id: "reg-withdrawn",
						state: "withdrawn",
						withdrawn_at: "2026-05-15T12:00:00.000Z",
						r_shopify_order_gid: "gid://shopify/Order/77665544",
						r_paid_amount_cents: 5000,
						r_paid_currency_code: "USD",
						sop_order_gid: "gid://shopify/Order/77665544",
						sop_fully_paid_at: "2026-05-14T09:00:00.000Z",
					}),
					makeRegRow({
						id: "reg-discarded-with-evidence",
						state: "discarded",
						discarded_at: "2026-05-16T12:00:00.000Z",
						r_checkout_intent_id: "ci-needs-review",
						ci_id: "ci-needs-review",
						ci_status: "needs_review",
					}),
				])
				.mockResolvedValueOnce([]);

			const res = await lookup(orgA.slug, festA1.shortName, "mei@example.com");
			expect(res.status).toBe(200);
			const body = (await res.json()) as RegistrarLookupResponse;
			const byId = new Map(
				body.entries.map((e) => [e.registration?.id ?? "direct", e]),
			);

			expect(byId.get("reg-no-order")?.paymentEvidence).toMatchObject({
				evidenceCategory: "no_linked_order",
				isStaleOrUnverifiable: false,
			});
			expect(byId.get("reg-unresolved-active")?.paymentEvidence).toMatchObject({
				evidenceCategory: "unresolved_checkout",
				isStaleOrUnverifiable: false,
			});
			expect(byId.get("reg-unresolved-stale")?.paymentEvidence).toMatchObject({
				evidenceCategory: "unresolved_checkout",
				isStaleOrUnverifiable: true,
			});
			expect(byId.get("reg-paid-awaiting")?.paymentEvidence).toMatchObject({
				evidenceCategory: "verified_payment_awaiting_registration",
				isStaleOrUnverifiable: false,
				safeOrderReference: "ORD-99001122",
				paidAmountCents: 5000,
			});
			expect(byId.get("reg-completed")?.paymentEvidence).toMatchObject({
				evidenceCategory: "completed_registration",
				isStaleOrUnverifiable: false,
				safeOrderReference: "ORD-88776655",
			});
			expect(byId.get("reg-withdrawn")?.paymentEvidence).toMatchObject({
				evidenceCategory: "withdrawn_history",
				isStaleOrUnverifiable: false,
			});
			expect(
				byId.get("reg-discarded-with-evidence")?.paymentEvidence,
			).toMatchObject({
				evidenceCategory: "unresolved_checkout",
				isStaleOrUnverifiable: true,
				staleReason: "Checkout requires manual review.",
			});

			const regSql = String(unsafeSpy.mock.calls[0]?.[0] ?? "");
			for (const fragment of [
				"r.state IN ('waitlist', 'available_for_registration', 'registered', 'withdrawn')",
				"r.checkout_intent_id IS NOT NULL",
				"r.shopify_order_gid IS NOT NULL",
				"ci.id IS NOT NULL",
				"sop.shopify_order_gid IS NOT NULL",
			]) {
				expect(regSql).toContain(fragment);
			}
		} finally {
			unsafeSpy.mockRestore();
		}
	});

	it("returns direct class checkout evidence when parent has no class_registrations record", async () => {
		const { lookup, orgA, festA1 } = await createRegistrarFixture();
		const unsafeSpy = spyOn(sql, "unsafe");
		try {
			unsafeSpy.mockResolvedValueOnce([]).mockResolvedValueOnce([
				{
					ci_id: "ci-direct-paid",
					ci_correlation_id: "corr-direct-1",
					ci_cart_reference: "CART-DIRECT-1",
					ci_status: "completed",
					ci_expires_at: "2026-06-02T00:00:00.000Z",
					amount: "65.00",
					currency_code: "USD",
					sop_order_gid: "gid://shopify/Order/12345678",
					sop_fully_paid_at: "2026-06-01T10:00:00.000Z",
					sop_currency_code: "USD",
				},
				{
					ci_id: "ci-direct-expired",
					ci_correlation_id: "corr-direct-2",
					ci_cart_reference: null,
					ci_status: "expired",
					ci_expires_at: "2026-05-01T00:00:00.000Z",
					amount: "65.00",
					currency_code: "USD",
					sop_order_gid: null,
					sop_fully_paid_at: null,
					sop_currency_code: null,
				},
			]);

			const res = await lookup(
				orgA.slug,
				festA1.shortName,
				"direct-parent@test.com",
			);
			expect(res.status).toBe(200);
			const body = (await res.json()) as RegistrarLookupResponse;
			expect(body.entries).toHaveLength(2);
			expect(body.entries[0]?.registration).toBeNull();
			expect(body.entries[0]?.paymentEvidence).toMatchObject({
				evidenceCategory: "verified_payment_awaiting_registration",
				safeOrderReference: "ORD-12345678",
				safeCheckoutReference: "CART-DIRECT-1",
				paidAmountCents: 6500,
				isStaleOrUnverifiable: false,
			});
			expect(body.entries[1]?.registration).toBeNull();
			expect(body.entries[1]?.paymentEvidence).toMatchObject({
				evidenceCategory: "unresolved_checkout",
				isStaleOrUnverifiable: true,
			});
		} finally {
			unsafeSpy.mockRestore();
		}
	});

	it("enforces strict RBAC: Registrar reads lookup (200) but gets 403 on all admin write/recovery endpoints; Read Only gets 403", async () => {
		const { app, lookup, orgA, festA1, seededReg } =
			await createRegistrarFixture();
		const regId = seededReg.registration.id;
		const unsafeSpy = spyOn(sql, "unsafe");
		try {
			unsafeSpy.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
			expect((await lookup(orgA.slug, festA1.shortName, "aria")).status).toBe(
				200,
			);
			expect(
				(await lookup(orgA.slug, festA1.shortName, "aria", "readonly-a"))
					.status,
			).toBe(403);

			const headers = {
				Authorization: "Bearer registrar-a",
				"Content-Type": "application/json",
				"X-CSRF-Token": "csrf-1",
				Origin: ORIGIN,
			};
			const regBase = `/api/organizations/${orgA.slug}/festivals/${festA1.shortName}/registrations/${regId}`;
			const forbidden: Array<[string, unknown]> = [
				[`${regBase}/promote`, {}],
				[`${regBase}/reverse-offer`, {}],
				[`${regBase}/withdraw`, {}],
				[`${regBase}/discard`, { reason: "Nope" }],
				[
					`/api/organizations/${orgA.slug}/admin/class-checkout-recoveries/rec-1/resolve`,
					{
						expectedGeneration: 1,
						reason: "Nope",
						action: "retry_pre_dispatch",
					},
				],
				[
					`/api/organizations/${orgA.slug}/admin/class-subtypes`,
					{ displayName: "Forbidden" },
				],
			];
			for (const [path, body] of forbidden) {
				const res = await app.request(path, {
					method: "POST",
					headers,
					body: JSON.stringify(body),
				});
				expect(res.status).toBe(403);
			}
		} finally {
			unsafeSpy.mockRestore();
		}
	});

	it("enforces strict tenant and festival isolation without leaking cross-org or cross-festival records", async () => {
		const { lookup, orgA, orgB, festA1, festA2, festB1 } =
			await createRegistrarFixture();
		const unsafeSpy = spyOn(sql, "unsafe");
		try {
			expect((await lookup(orgB.slug, festB1.shortName, "aria")).status).toBe(
				403,
			);
			expect(unsafeSpy).not.toHaveBeenCalled();

			expect((await lookup(orgA.slug, festB1.shortName, "aria")).status).toBe(
				404,
			);
			expect(unsafeSpy).not.toHaveBeenCalled();

			unsafeSpy
				.mockResolvedValueOnce([
					makeRegRow({
						id: "reg-a1",
						state: "registered",
						festival_id: festA1.id,
					}),
				])
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([])
				.mockResolvedValueOnce([]);

			const fest1Res = await lookup(orgA.slug, festA1.shortName, "aria");
			expect(fest1Res.status).toBe(200);
			const fest1Body = (await fest1Res.json()) as RegistrarLookupResponse;
			expect(fest1Body.entries.map((e) => e.registration?.id)).toEqual([
				"reg-a1",
			]);
			expect(unsafeSpy.mock.calls[0]?.[1]).toEqual([
				orgA.id,
				festA1.id,
				"%aria%",
			]);
			expect(unsafeSpy.mock.calls[1]?.[1]).toEqual([
				orgA.id,
				festA1.id,
				"%aria%",
			]);

			const fest2Res = await lookup(orgA.slug, festA2.shortName, "aria");
			expect(fest2Res.status).toBe(200);
			expect(
				((await fest2Res.json()) as RegistrarLookupResponse).entries,
			).toEqual([]);
			expect(unsafeSpy.mock.calls[2]?.[1]).toEqual([
				orgA.id,
				festA2.id,
				"%aria%",
			]);
			expect(unsafeSpy.mock.calls[3]?.[1]).toEqual([
				orgA.id,
				festA2.id,
				"%aria%",
			]);
		} finally {
			unsafeSpy.mockRestore();
		}
	});
});
