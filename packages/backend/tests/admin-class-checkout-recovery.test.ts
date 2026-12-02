import { describe, expect, it } from "bun:test";
import type { AuthenticatedUser, OrganizationRole } from "@festival/common";
import { Hono } from "hono";
import type { ClassCheckoutService } from "../src/checkout/class-checkout-service.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { buildAdminClassCheckoutRecoveryRoutes } from "../src/routes/admin-class-checkout-recovery.routes.js";

const abandonedCart = {
	recoveryReference: "CCR-08B4965465B9",
	generation: 2,
	expiresAtIso: "2026-11-15T00:00:00.000Z",
	customerId: "parent",
	correlationId: "cart-correlation",
};
const customerProfile = {
	name: "Test Parent",
	email: "parent@example.com",
	phone: null,
	mailingAddress: null,
	updatedAtIso: null,
};

function mockRecoveryService(calls: unknown[]): ClassCheckoutService {
	const record =
		<T>(value: T) =>
		async (input: unknown) => {
			calls.push(input);
			return value;
		};
	return {
		listAbandonedCarts: record([abandonedCart]),
		clearAbandonedCart: record({ cleared: true }),
		listRecoveries: record([
			{
				recoveryReference: "recovery",
				status: "recovery_required",
				reasonCode: "checkout_creation_unknown",
				generation: 2,
			},
		]),
		resolveRecovery: record({
			status: "rejected",
			recoveryReference: "recovery",
			generation: 3,
		}),
		reapExpiredRecoveries: record(2),
	} as unknown as ClassCheckoutService;
}

async function fixture(
	options: { publicOrigin?: string; customerProfileVisible?: boolean } = {
		publicOrigin: "https://festival.example",
	},
) {
	const repository = new InMemoryOrganizationRepository();
	const organization = await repository.createOrganization({
		name: "Festival",
		slug: "festival",
	});
	for (const [uid, role] of [
		["admin", "Admin"],
		["reader", "Reader"],
	] as const) {
		const user = await repository.upsertUser({
			uid,
			email: `${uid}@example.com`,
			displayName: uid,
		});
		await repository.createMembership({
			organizationId: organization.id,
			userId: user.id,
			role: role as unknown as OrganizationRole,
			origin: "creator",
		});
	}
	const calls: unknown[] = [];
	const profileCalls: [string, string, string][] = [];
	const app = new Hono();
	app.route(
		"/api",
		buildAdminClassCheckoutRecoveryRoutes({
			repository,
			classCheckoutService: mockRecoveryService(calls),
			customerAccountService: {
				findAdminCustomerProfile: async (...args) => {
					profileCalls.push(args);
					return options.customerProfileVisible === false
						? null
						: { customerId: args[1], profile: customerProfile };
				},
			},
			publicOrigin: options.publicOrigin,
			authVerifier: {
				verify: async (uid: string): Promise<AuthenticatedUser> => ({
					uid,
					email: `${uid}@example.com`,
					displayName: uid,
				}),
			},
		}),
	);
	return { app, calls, organization, profileCalls };
}

describe("class checkout operator recovery routes", () => {
	const base = "/api/organizations/festival/admin/class-checkout-recoveries";
	const headers = {
		Authorization: "Bearer admin",
		Origin: "https://festival.example",
		"X-CSRF-Token": "operator-command",
		"Content-Type": "application/json",
	};

	it("looks up abandoned carts by customer or an exact normalized reference", async () => {
		const f = await fixture();
		for (const query of [
			"customerId=parent",
			"recoveryReference=%20ccr-08b4965465b9%20",
		]) {
			const result = await f.app.request(`${base}/abandoned-carts?${query}`, {
				headers,
			});
			expect(result.status).toBe(200);
			expect(result.headers.get("Cache-Control")).toBe("no-store");
			expect(await result.json()).toEqual({
				carts: [
					{
						...abandonedCart,
						customerName: customerProfile.name,
						customerEmail: customerProfile.email,
					},
				],
			});
		}
		expect(f.calls).toEqual([
			{ organizationId: f.organization.id, customerId: "parent" },
			{
				organizationId: f.organization.id,
				recoveryReference: abandonedCart.recoveryReference,
			},
		]);
		expect(f.profileCalls).toEqual([
			[f.organization.id, "parent", "admin"],
			[f.organization.id, "parent", "admin"],
		]);
	});

	it("returns matching identifiers when the customer profile is unavailable to staff", async () => {
		const f = await fixture({ customerProfileVisible: false });
		const result = await f.app.request(
			`${base}/abandoned-carts?recoveryReference=${abandonedCart.recoveryReference}`,
			{ headers },
		);
		expect(result.status).toBe(200);
		expect(await result.json()).toEqual({
			carts: [{ ...abandonedCart, customerName: null, customerEmail: null }],
		});
	});

	it("rejects unscoped, ambiguous, or partial abandoned cart lookups", async () => {
		const f = await fixture();
		for (const query of [
			"",
			"customerId=parent&recoveryReference=CCR-08B4965465B9",
			"recoveryReference=CCR-08B496",
			"customerId=parent&customerId=another",
		]) {
			const result = await f.app.request(`${base}/abandoned-carts?${query}`, {
				headers,
			});
			expect(result.status).toBe(400);
		}
		expect(f.calls).toEqual([]);
	});

	it("requires an Admin, same-origin CSRF, and affirmative payment confirmation before clearing", async () => {
		const f = await fixture();
		const clearPath = `${base}/${abandonedCart.recoveryReference}/clear-abandoned`;
		const confirmed = { expectedGeneration: 2, confirmNoPayment: true };
		const requestCases = [
			{
				headers: { ...headers, Authorization: "Bearer reader" },
				body: confirmed,
				status: 403,
			},
			{
				headers: { ...headers, Origin: "https://other.example" },
				body: confirmed,
				status: 403,
			},
			{
				headers: { ...headers, "X-CSRF-Token": "" },
				body: confirmed,
				status: 403,
			},
			{ headers, body: { expectedGeneration: 2 }, status: 400 },
			{
				headers,
				body: { expectedGeneration: 2, confirmNoPayment: false },
				status: 400,
			},
			{
				headers,
				body: { expectedGeneration: -1, confirmNoPayment: true },
				status: 400,
			},
			{
				headers,
				body: { expectedGeneration: 1e20, confirmNoPayment: true },
				status: 400,
			},
		];
		for (const request of requestCases) {
			const result = await f.app.request(clearPath, {
				method: "POST",
				headers: request.headers,
				body: JSON.stringify(request.body),
			});
			expect(result.status).toBe(request.status);
		}
		expect(f.calls).toEqual([]);
	});

	it("passes the authenticated actor and current generation when clearing a cart", async () => {
		const f = await fixture();
		const result = await f.app.request(
			`${base}/${abandonedCart.recoveryReference.toLowerCase()}/clear-abandoned`,
			{
				method: "POST",
				headers,
				body: JSON.stringify({ expectedGeneration: 2, confirmNoPayment: true }),
			},
		);
		expect(result.status).toBe(200);
		expect(result.headers.get("Cache-Control")).toBe("no-store");
		expect(await result.json()).toEqual({ cleared: true });
		expect(f.calls).toEqual([
			{
				organizationId: f.organization.id,
				actorId: "admin",
				recoveryReference: abandonedCart.recoveryReference,
				expectedGeneration: 2,
				confirmNoPayment: true,
			},
		]);
	});

	for (const endpoint of ["reap", "recovery/resolve"]) {
		const body = JSON.stringify({
			action: "abandon_unknown",
			expectedGeneration: 2,
			reason: "Reviewed the unresolved provider call",
			acknowledgeUnknown: true,
		});
		it.each([
			["https://Festival.Example:443", "https://festival.example"],
			["https://Festival.Example/", "https://festival.example"],
			["http://LOCALHOST:80", "http://localhost"],
			["https://Festival.Example:8443", "https://festival.example:8443"],
		])(`accepts equivalent configured origin %s for ${endpoint}`, async (publicOrigin, origin) => {
			const f = await fixture({ publicOrigin });
			const result = await f.app.request(`${base}/${endpoint}`, {
				method: "POST",
				headers: { ...headers, Origin: origin },
				body,
			});
			expect(result.status).toBe(200);
			expect(f.calls).toHaveLength(1);
		});
		it.each([
			undefined,
			"",
			"null",
			"not-a-url",
			"mailto:operator@festival.example",
			"file:///festival",
			"https://operator:secret@festival.example",
			"https://@festival.example",
			"https://festival.example/admin",
			"https://festival.example/.",
			"https://festival.example?mode=admin",
			"https://festival.example?",
			"https://festival.example#admin",
		])(`rejects invalid configured origin %s for ${endpoint}`, async (publicOrigin) => {
			const f = await fixture({ publicOrigin });
			const result = await f.app.request(`${base}/${endpoint}`, {
				method: "POST",
				headers,
				body,
			});
			expect(result.status).toBe(403);
			expect(await result.json()).toEqual({ error: "CSRF validation failed." });
			expect(f.calls).toEqual([]);
		});
		it.each([
			undefined,
			"",
			"   ",
		])(`requires CSRF evidence %s with a normalized origin for ${endpoint}`, async (csrf) => {
			const f = await fixture({ publicOrigin: "https://Festival.Example:443" });
			const requestHeaders = new Headers(headers);
			requestHeaders.delete("X-CSRF-Token");
			if (csrf !== undefined) requestHeaders.set("X-CSRF-Token", csrf);
			const result = await f.app.request(`${base}/${endpoint}`, {
				method: "POST",
				headers: requestHeaders,
				body,
			});
			expect(result.status).toBe(403);
			expect(f.calls).toEqual([]);
		});
	}
	it("requires admin tenant membership for evidence and resolution", async () => {
		const f = await fixture();
		for (const token of ["reader", "outsider"]) {
			const result = await f.app.request(base, {
				headers: { Authorization: `Bearer ${token}` },
			});
			expect(result.status).toBe(403);
		}
		expect((await f.app.request(base)).status).toBe(401);
		expect(f.calls).toHaveLength(0);
	});
	it("scopes evidence listings to the resolved organization and optional customer", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}?customerId=parent`, {
			headers,
		});
		expect(result.status).toBe(200);
		expect(result.headers.get("Cache-Control")).toBe("no-store");
		expect(f.calls).toEqual([
			{ organizationId: f.organization.id, customerId: "parent" },
		]);
		expect(await result.json()).toMatchObject({
			recoveries: [{ status: "recovery_required" }],
		});
	});
	it("requires a bounded reason, action, generation, and CSRF evidence", async () => {
		const f = await fixture();
		for (const body of [
			{},
			{ action: "recreate" },
			{ action: "abandon_unknown", expectedGeneration: -1, reason: "reviewed" },
			{ action: "abandon_unknown", expectedGeneration: 2, reason: "" },
		]) {
			expect(
				(
					await f.app.request(`${base}/recovery/resolve`, {
						method: "POST",
						headers,
						body: JSON.stringify(body),
					})
				).status,
			).toBe(400);
		}
		expect(
			(
				await f.app.request(`${base}/recovery/resolve`, {
					method: "POST",
					headers: {
						Authorization: "Bearer admin",
						"Content-Type": "application/json",
					},
					body: "{}",
				})
			).status,
		).toBe(403);
		expect(f.calls).toHaveLength(0);
	});
	it("forwards explicit abandonment acknowledgement and actor with compare-and-set generation", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}/recovery/resolve`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				action: "abandon_unknown",
				expectedGeneration: 2,
				reason: "Reviewed the unresolved provider call",
				acknowledgeUnknown: true,
			}),
		});
		expect(result.status).toBe(200);
		expect(f.calls).toEqual([
			{
				organizationId: f.organization.id,
				recoveryReference: "recovery",
				expectedGeneration: 2,
				actorId: "admin",
				reason: "Reviewed the unresolved provider call",
				action: "abandon_unknown",
				shopifyCartId: undefined,
				evidenceEventId: undefined,
				acknowledgeUnknown: true,
			},
		]);
	});
	it("runs an authorized tenant-scoped expired-lease recovery pass", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}/reap`, {
			method: "POST",
			headers,
		});
		expect(result.status).toBe(200);
		expect(await result.json()).toEqual({ recoveredCount: 2 });
		expect(f.calls).toEqual([{ organizationId: f.organization.id }]);
	});
	it("rejects cross-origin Origin header on POST /reap with 403", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}/reap`, {
			method: "POST",
			headers: {
				...headers,
				Origin: "https://evil.example",
			},
		});
		expect(result.status).toBe(403);
		expect(await result.json()).toEqual({ error: "CSRF validation failed." });
		expect(f.calls).toHaveLength(0);
	});
	it("rejects literal 'null' Origin header on POST /reap with 403", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}/reap`, {
			method: "POST",
			headers: {
				...headers,
				Origin: "null",
				Referer: "https://festival.example/admin",
			},
		});
		expect(result.status).toBe(403);
		expect(await result.json()).toEqual({ error: "CSRF validation failed." });
		expect(f.calls).toHaveLength(0);
	});
	it("rejects forged X-Forwarded-Host when Origin and Referer are omitted on POST /reap", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}/reap`, {
			method: "POST",
			headers: {
				Authorization: "Bearer admin",
				"X-CSRF-Token": "operator-command",
				"Content-Type": "application/json",
				"X-Forwarded-Host": "festival.example",
				"X-Forwarded-Proto": "https",
				Host: "festival.example",
			},
		});
		expect(result.status).toBe(403);
		expect(await result.json()).toEqual({ error: "CSRF validation failed." });
		expect(f.calls).toHaveLength(0);
	});
	it("rejects cross-origin Origin header on POST /recovery/resolve with 403", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}/recovery/resolve`, {
			method: "POST",
			headers: {
				...headers,
				Origin: "https://evil.example",
			},
			body: JSON.stringify({
				action: "abandon_unknown",
				expectedGeneration: 2,
				reason: "Reviewed the unresolved provider call",
				acknowledgeUnknown: true,
			}),
		});
		expect(result.status).toBe(403);
		expect(await result.json()).toEqual({ error: "CSRF validation failed." });
		expect(f.calls).toHaveLength(0);
	});
	it("rejects literal 'null' Origin header on POST /recovery/resolve with 403", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}/recovery/resolve`, {
			method: "POST",
			headers: {
				...headers,
				Origin: "null",
				Referer: "https://festival.example/admin",
			},
			body: JSON.stringify({
				action: "abandon_unknown",
				expectedGeneration: 2,
				reason: "Reviewed the unresolved provider call",
				acknowledgeUnknown: true,
			}),
		});
		expect(result.status).toBe(403);
		expect(await result.json()).toEqual({ error: "CSRF validation failed." });
		expect(f.calls).toHaveLength(0);
	});
	it("rejects forged X-Forwarded-Host when Origin and Referer are omitted on POST /recovery/resolve", async () => {
		const f = await fixture();
		const result = await f.app.request(`${base}/recovery/resolve`, {
			method: "POST",
			headers: {
				Authorization: "Bearer admin",
				"X-CSRF-Token": "operator-command",
				"Content-Type": "application/json",
				"X-Forwarded-Host": "festival.example",
				"X-Forwarded-Proto": "https",
				Host: "festival.example",
			},
			body: JSON.stringify({
				action: "abandon_unknown",
				expectedGeneration: 2,
				reason: "Reviewed the unresolved provider call",
				acknowledgeUnknown: true,
			}),
		});
		expect(result.status).toBe(403);
		expect(await result.json()).toEqual({ error: "CSRF validation failed." });
		expect(f.calls).toHaveLength(0);
	});
	it("fails closed with 403 when publicOrigin is omitted on POST /reap and POST /recovery/resolve", async () => {
		const f = await fixture({ publicOrigin: undefined });
		const reapResult = await f.app.request(`${base}/reap`, {
			method: "POST",
			headers,
		});
		expect(reapResult.status).toBe(403);
		expect(await reapResult.json()).toEqual({
			error: "CSRF validation failed.",
		});
		const resolveResult = await f.app.request(`${base}/recovery/resolve`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				action: "abandon_unknown",
				expectedGeneration: 2,
				reason: "Reviewed the unresolved provider call",
				acknowledgeUnknown: true,
			}),
		});
		expect(resolveResult.status).toBe(403);
		expect(await resolveResult.json()).toEqual({
			error: "CSRF validation failed.",
		});
		expect(f.calls).toHaveLength(0);
	});
});
