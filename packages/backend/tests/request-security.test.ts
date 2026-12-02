import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import {
	apiRequestSecurity,
	MAX_API_BODY_BYTES,
} from "../src/security/request-security.js";

function createTestApp() {
	const app = new Hono();
	app.use("/api/*", apiRequestSecurity());
	app.get("/api/*", (c) => c.json({ ok: true }));
	app.post("/api/organizations/:slug/customer/logout", (c) =>
		c.json({ ok: true }),
	);
	app.post("/api/*", (c) => c.json({ ok: true }));
	app.put("/api/*", (c) => c.json({ ok: true }));
	app.patch("/api/*", (c) => c.json({ ok: true }));
	app.delete("/api/*", (c) => c.json({ ok: true }));
	return app;
}

const MULTIPART_HEADERS = {
	"Content-Type": "multipart/form-data; boundary=----Boundary123",
};
const MULTIPART_BODY =
	'------Boundary123\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\n\r\nhello\r\n------Boundary123--\r\n';
const OCTET_HEADERS = { "Content-Type": "application/octet-stream" };
const JSON_UTF8_HEADERS = { "Content-Type": "application/json; charset=utf-8" };
const OVERSIZED_JSON = JSON.stringify({
	data: "x".repeat(MAX_API_BODY_BYTES + 1),
});
const OVERSIZED_FORM = `csrfToken=${"a".repeat(MAX_API_BODY_BYTES + 1)}`;

describe("apiRequestSecurity", () => {
	it("globally rejects multipart/form-data with 415 on mutating routes and customer logout", async () => {
		const app = createTestApp();
		const cases = [
			["POST", "/api/organizations/pafe/customer/children"],
			["PUT", "/api/organizations/pafe/customer/children/1"],
			["PATCH", "/api/organizations/pafe/customer/profile"],
			["POST", "/api/organizations/pafe/customer/logout"],
		] as const;

		for (const [method, path] of cases) {
			const res = await app.request(path, {
				method,
				headers: MULTIPART_HEADERS,
				body: MULTIPART_BODY,
			});
			expect(res.status).toBe(415);
		}
	});

	it("globally rejects application/octet-stream with 415 on POST and PUT", async () => {
		const app = createTestApp();
		for (const method of ["POST", "PUT"] as const) {
			const res = await app.request("/api/organizations/pafe/uploads", {
				method,
				headers: OCTET_HEADERS,
				body: "binary-payload",
			});
			expect(res.status).toBe(415);
		}
	});

	it("enforces application/json (415) on unauthenticated/cookie mutating routes with a body", async () => {
		const app = createTestApp();
		const cases = [
			["POST", "/api/organizations/pafe/customer/children"],
			["PUT", "/api/organizations/pafe/customer/children/1"],
			["PATCH", "/api/organizations/pafe/customer/profile"],
			["DELETE", "/api/organizations/pafe/admin/invites/1"],
		] as const;

		for (const [method, path] of cases) {
			const res = await app.request(path, {
				method,
				headers: { "Content-Type": "text/plain" },
				body: "plain-text",
			});
			expect(res.status).toBe(415);
		}
	});

	it("enforces 64 KB body-size cap (413) on unauthenticated/cookie mutating routes", async () => {
		const app = createTestApp();
		const cases = [
			["POST", "/api/organizations/pafe/customer/children"],
			["PUT", "/api/organizations/pafe/customer/children/1"],
			["PATCH", "/api/organizations/pafe/customer/profile"],
			["DELETE", "/api/organizations/pafe/admin/invites/1"],
		] as const;

		for (const [method, path] of cases) {
			const res = await app.request(path, {
				method,
				headers: JSON_UTF8_HEADERS,
				body: OVERSIZED_JSON,
			});
			expect(res.status).toBe(413);
		}
	});

	it("allows empty-body POST and DELETE requests without Content-Type header", async () => {
		const app = createTestApp();
		const postRes = await app.request("/api/v1/auth/sync", { method: "POST" });
		expect(postRes.status).toBe(200);

		const deleteRes = await app.request(
			"/api/organizations/pafe/admin/invites/1",
			{ method: "DELETE" },
		);
		expect(deleteRes.status).toBe(200);
	});

	it("allows application/json; charset=utf-8 within 64 KB on POST, PUT, PATCH, DELETE", async () => {
		const app = createTestApp();
		const cases = [
			["POST", "/api/organizations/pafe/customer/children"],
			["PUT", "/api/organizations/pafe/customer/children/1"],
			["PATCH", "/api/organizations/pafe/customer/profile"],
			["DELETE", "/api/organizations/pafe/admin/invites/1"],
		] as const;

		for (const [method, path] of cases) {
			const res = await app.request(path, {
				method,
				headers: JSON_UTF8_HEADERS,
				body: JSON.stringify({ ok: true }),
			});
			expect(res.status).toBe(200);
		}
	});

	it("allows form-urlencoded on customer/logout within 64 KB and rejects other types or >64 KB", async () => {
		const app = createTestApp();
		const path = "/api/organizations/pafe/customer/logout";

		for (const contentType of [
			"application/x-www-form-urlencoded",
			"application/x-www-form-urlencoded; charset=UTF-8",
		]) {
			const res = await app.request(path, {
				method: "POST",
				headers: { "Content-Type": contentType },
				body: "csrfToken=valid-csrf",
			});
			expect(res.status).toBe(200);
		}

		const badCases = [
			["application/json", "{}"],
			["multipart/form-data; boundary=----Boundary123", MULTIPART_BODY],
			["text/plain", "csrfToken=valid-csrf"],
		] as const;

		for (const [contentType, body] of badCases) {
			const res = await app.request(path, {
				method: "POST",
				headers: { "Content-Type": contentType },
				body,
			});
			expect(res.status).toBe(415);
		}

		const oversized = await app.request(path, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: OVERSIZED_FORM,
		});
		expect(oversized.status).toBe(413);
	});
});
