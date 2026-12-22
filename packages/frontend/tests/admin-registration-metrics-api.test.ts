import { afterEach, describe, expect, it } from "bun:test";
import { getAdminRegistrationMetrics } from "../src/lib/api/admin-registration-metrics.js";
import { ApiError } from "../src/lib/api/client.js";

interface Call {
	url: URL;
	method: string;
	headers: Record<string, string>;
}

let calls: Call[] = [];
const originalFetch = globalThis.fetch;

function mockFetch(body: unknown, status = 200) {
	calls = [];
	globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
		const raw =
			typeof url === "string"
				? url
				: url instanceof URL
					? url.toString()
					: url.url;
		calls.push({
			url: new URL(raw, "http://localhost"),
			method: init?.method ?? "GET",
			headers: (init?.headers ?? {}) as Record<string, string>,
		});
		return Promise.resolve(
			new Response(JSON.stringify(body), {
				status,
				headers: { "Content-Type": "application/json" },
			}),
		);
	}) as typeof fetch;
}

afterEach(() => {
	globalThis.fetch = originalFetch;
	calls = [];
});

describe("admin registration metrics API", () => {
	it("fetches read-only registration metrics with auth header and no CSRF header", async () => {
		const payload = {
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
				buckets: [],
			},
			bufferUsage: [],
		};
		mockFetch(payload);

		const result = await getAdminRegistrationMetrics("pafe", "tok");
		expect(result).toEqual(payload);
		expect(calls).toHaveLength(1);
		expect(calls[0].method).toBe("GET");
		expect(calls[0].url.pathname).toBe(
			"/api/organizations/pafe/admin/registration-metrics",
		);
		expect(calls[0].headers.Authorization).toBe("Bearer tok");
		expect(calls[0].headers["X-CSRF-Token"]).toBeUndefined();
	});

	it("surfaces non-2xx responses as ApiError", async () => {
		mockFetch({ error: "Forbidden." }, 403);
		await expect(getAdminRegistrationMetrics("pafe", "tok")).rejects.toThrow(
			ApiError,
		);
	});
});
