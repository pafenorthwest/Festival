import { describe, expect, it } from "bun:test";
import type {
	AdminRegistrationMetricsResponse,
	AuthenticatedUser,
	OrganizationRole,
} from "@festival/common";
import { Hono } from "hono";
import {
	type AdminRegistrationMetricsReader,
	mapRegistrationMetricsRows,
} from "../src/checkout/postgres-registration-metrics-reader.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import {
	ADMIN_REGISTRATION_METRICS_ROUTE_SECURITY,
	buildAdminRegistrationMetricsRoutes,
} from "../src/routes/admin-registration-metrics.routes.js";

const EMPTY_METRICS: AdminRegistrationMetricsResponse = {
	generatedAtIso: "2026-12-22T20:00:00.000Z",
	unpaidCarts: {
		totalCarts: 0,
		activeUnpaidCarts: 0,
		abandonedCarts: 0,
		cartStatusBreakdown: [],
		intentStatusBreakdown: [],
	},
	timeToPay: {
		sampleCount: 0,
		medianMinutes: null,
		p95Minutes: null,
		buckets: [
			{ label: "<5m", count: 0 },
			{ label: "5-15m", count: 0 },
			{ label: "15-30m", count: 0 },
			{ label: "30-60m", count: 0 },
			{ label: ">60m", count: 0 },
		],
	},
	bufferUsage: [],
};

async function createRouteFixture(reader?: AdminRegistrationMetricsReader) {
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
	const app = new Hono();
	app.route(
		"/api",
		buildAdminRegistrationMetricsRoutes({
			repository,
			registrationMetricsReader: reader,
			authVerifier: {
				verify: async (uid: string): Promise<AuthenticatedUser> => ({
					uid,
					email: `${uid}@example.com`,
					displayName: uid,
				}),
			},
		}),
	);
	return { app, organization };
}

describe("admin registration surge metrics mapping", () => {
	it("returns zeroed metrics and null percentiles for empty data", () => {
		const result = mapRegistrationMetricsRows({
			cartRows: [],
			intentRows: [],
			timeToPayRow: null,
			bufferRows: [],
			generatedAtIso: "2026-12-22T20:00:00.000Z",
		});

		expect(result).toEqual(EMPTY_METRICS);
	});

	it("aggregates active/abandoned carts, time-to-pay buckets, and buffer snapshots", () => {
		const result = mapRegistrationMetricsRows({
			cartRows: [
				{
					status: "ready",
					count: "5",
					active_unpaid_count: "3",
					abandoned_count: "2",
				},
				{
					status: "checkout_started",
					count: 4,
					active_unpaid_count: 2,
					abandoned_count: 2,
				},
				{
					status: "expired",
					count: 6,
					active_unpaid_count: 0,
					abandoned_count: 6,
				},
				{
					status: "superseded",
					count: 1,
					active_unpaid_count: 0,
					abandoned_count: 0,
				},
			],
			intentRows: [
				{ status: "approved", count: 10 },
				{ status: "checkout_started", count: "4" },
				{ status: "expired", count: 3 },
			],
			timeToPayRow: {
				sample_count: 10,
				median_seconds: "450",
				p95_seconds: 2130,
				under_5m: 3,
				from_5_to_15m: 4,
				from_15_to_30m: 2,
				from_30_to_60m: 1,
				over_60m: 0,
			},
			bufferRows: [
				{
					festival_id: "fest-1",
					festival_short_name: "2026",
					festival_class_id: "cls-1",
					class_display_name: "Junior Piano",
					capacity: 10,
					registered_count: 12,
					allocated_count: 12,
					over_capacity_allocation_count: 2,
					max_placed_before_allocation: 11,
					min_capacity_at_allocation: 10,
					max_capacity_at_allocation: 10,
				},
				{
					festival_id: "fest-1",
					festival_short_name: "2026",
					festival_class_id: "cls-2",
					class_display_name: "Senior Violin",
					capacity: 8,
					registered_count: 2,
					allocated_count: 0,
					over_capacity_allocation_count: 0,
					max_placed_before_allocation: null,
					min_capacity_at_allocation: null,
					max_capacity_at_allocation: null,
				},
			],
			generatedAtIso: "2026-12-22T20:05:00.000Z",
		});

		expect(result.unpaidCarts).toEqual({
			totalCarts: 16,
			activeUnpaidCarts: 5,
			abandonedCarts: 10,
			cartStatusBreakdown: [
				{ status: "ready", count: 5 },
				{ status: "checkout_started", count: 4 },
				{ status: "expired", count: 6 },
				{ status: "superseded", count: 1 },
			],
			intentStatusBreakdown: [
				{ status: "approved", count: 10 },
				{ status: "checkout_started", count: 4 },
				{ status: "expired", count: 3 },
			],
		});
		expect(result.timeToPay).toEqual({
			sampleCount: 10,
			medianMinutes: 7.5,
			p95Minutes: 35.5,
			buckets: [
				{ label: "<5m", count: 3 },
				{ label: "5-15m", count: 4 },
				{ label: "15-30m", count: 2 },
				{ label: "30-60m", count: 1 },
				{ label: ">60m", count: 0 },
			],
		});
		expect(result.bufferUsage).toEqual([
			{
				festivalId: "fest-1",
				festivalShortName: "2026",
				festivalClassId: "cls-1",
				classDisplayName: "Junior Piano",
				capacity: 10,
				registeredCount: 12,
				remainingBuffer: -2,
				utilizationPercent: 120,
				allocatedCount: 12,
				overCapacityAllocationCount: 2,
				maxPlacedBeforeAllocation: 11,
				minCapacityAtAllocation: 10,
				maxCapacityAtAllocation: 10,
			},
			{
				festivalId: "fest-1",
				festivalShortName: "2026",
				festivalClassId: "cls-2",
				classDisplayName: "Senior Violin",
				capacity: 8,
				registeredCount: 2,
				remainingBuffer: 6,
				utilizationPercent: 25,
				allocatedCount: 0,
				overCapacityAllocationCount: 0,
				maxPlacedBeforeAllocation: null,
				minCapacityAtAllocation: null,
				maxCapacityAtAllocation: null,
			},
		]);
	});
});

describe("admin registration surge metrics route", () => {
	const path = "/api/organizations/festival/admin/registration-metrics";

	it("declares admin read-only route security metadata", () => {
		expect(ADMIN_REGISTRATION_METRICS_ROUTE_SECURITY).toEqual([
			{
				method: "GET",
				path: "/organizations/:slug/admin/registration-metrics",
				authenticationClass: "admin",
				csrfRequired: false,
				browserAllowed: true,
			},
		]);
	});

	it("rejects unauthenticated and non-admin requests", async () => {
		const calls: string[] = [];
		const f = await createRouteFixture({
			getRegistrationMetrics: async (orgId) => {
				calls.push(orgId);
				return EMPTY_METRICS;
			},
		});

		expect((await f.app.request(path)).status).toBe(401);
		for (const token of ["reader", "outsider"]) {
			const res = await f.app.request(path, {
				headers: { Authorization: `Bearer ${token}` },
			});
			expect(res.status).toBe(403);
		}
		expect(calls).toEqual([]);
	});

	it("returns tenant-scoped metrics with no-store cache header for Admin", async () => {
		const calls: string[] = [];
		const f = await createRouteFixture({
			getRegistrationMetrics: async (orgId) => {
				calls.push(orgId);
				return EMPTY_METRICS;
			},
		});

		const res = await f.app.request(path, {
			headers: { Authorization: "Bearer admin" },
		});
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
		expect(await res.json()).toEqual(EMPTY_METRICS);
		expect(calls).toEqual([f.organization.id]);
	});

	it("returns 503 when metrics reader is unavailable", async () => {
		const f = await createRouteFixture(undefined);
		const res = await f.app.request(path, {
			headers: { Authorization: "Bearer admin" },
		});
		expect(res.status).toBe(503);
		expect(res.headers.get("Cache-Control")).toBe("no-store");
	});
});
