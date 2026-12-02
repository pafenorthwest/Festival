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

	it("rejects missing Content-Type header with 415 when a non-empty body is present", async () => {
		const app = createTestApp();
		const cases = [
			["POST", "/api/organizations/pafe/customer/children"],
			["PUT", "/api/organizations/pafe/customer/children/1"],
			["PATCH", "/api/organizations/pafe/customer/profile"],
			["DELETE", "/api/organizations/pafe/admin/invites/1"],
		] as const;

		for (const [method, path] of cases) {
			const req = new Request(`http://localhost${path}`, {
				method,
				body: new TextEncoder().encode('{"ok":true}'),
			});
			expect(req.headers.get("content-type")).toBeNull();
			const res = await app.request(req);
			expect(res.status).toBe(415);
		}
	});

	it("enforces body-size cap on streaming ReadableStream bodies without Content-Length", async () => {
		const app = createTestApp();
		const makeStream = (chunks: Uint8Array[]) =>
			new ReadableStream<Uint8Array>({
				start(controller) {
					for (const chunk of chunks) {
						controller.enqueue(chunk);
					}
					controller.close();
				},
			});

		const validBytes = new TextEncoder().encode(
			JSON.stringify({ data: "a".repeat(1024) }),
		);
		const validReq = new Request(
			"http://localhost/api/organizations/pafe/customer/children",
			{
				method: "POST",
				headers: JSON_UTF8_HEADERS,
				body: makeStream([validBytes.slice(0, 512), validBytes.slice(512)]),
			},
		);
		expect(validReq.headers.get("content-length")).toBeNull();
		const validRes = await app.request(validReq);
		expect(validRes.status).toBe(200);

		const half = Math.ceil((MAX_API_BODY_BYTES + 1) / 2);
		const oversizedReq = new Request(
			"http://localhost/api/organizations/pafe/customer/children",
			{
				method: "POST",
				headers: JSON_UTF8_HEADERS,
				body: makeStream([
					new Uint8Array(half).fill(0x61),
					new Uint8Array(half).fill(0x62),
				]),
			},
		);
		expect(oversizedReq.headers.get("content-length")).toBeNull();
		const oversizedRes = await app.request(oversizedReq);
		expect(oversizedRes.status).toBe(413);
	});

	it("enforces exact MAX_API_BODY_BYTES boundary (200 at exact limit, 413 at +1 byte)", async () => {
		const app = createTestApp();
		const wrapper = '{"d":""}';
		const exactPayload = JSON.stringify({
			d: "x".repeat(MAX_API_BODY_BYTES - wrapper.length),
		});
		expect(new TextEncoder().encode(exactPayload).byteLength).toBe(
			MAX_API_BODY_BYTES,
		);

		const exactRes = await app.request(
			"/api/organizations/pafe/customer/children",
			{
				method: "POST",
				headers: JSON_UTF8_HEADERS,
				body: exactPayload,
			},
		);
		expect(exactRes.status).toBe(200);

		const overPayload = JSON.stringify({
			d: "x".repeat(MAX_API_BODY_BYTES - wrapper.length + 1),
		});
		expect(new TextEncoder().encode(overPayload).byteLength).toBe(
			MAX_API_BODY_BYTES + 1,
		);

		const overRes = await app.request(
			"/api/organizations/pafe/customer/children",
			{
				method: "POST",
				headers: JSON_UTF8_HEADERS,
				body: overPayload,
			},
		);
		expect(overRes.status).toBe(413);
	});

	it("rejects spoofed small Content-Length with an oversized ReadableStream body (413)", async () => {
		const app = createTestApp();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(MAX_API_BODY_BYTES + 1).fill(0x78));
				controller.close();
			},
		});
		const req = new Request(
			"http://localhost/api/organizations/pafe/customer/children",
			{
				method: "POST",
				headers: {
					...JSON_UTF8_HEADERS,
					"Content-Length": "10",
				},
				body: stream,
			},
		);
		const res = await app.request(req);
		expect(res.status).toBe(413);
	});

	it("rejects malformed or comma-merged Content-Length headers with 400", async () => {
		const app = createTestApp();
		for (const headerValue of ["10, 999999", "10abc"]) {
			const res = await app.request(
				"/api/organizations/pafe/customer/children",
				{
					method: "POST",
					headers: {
						...JSON_UTF8_HEADERS,
						"Content-Length": headerValue,
					},
					body: JSON.stringify({ ok: true }),
				},
			);
			expect(res.status).toBe(400);
		}
	});

	it("normalizes mixed-case media types and rejects comma-joined Content-Type", async () => {
		const app = createTestApp();
		const path = "/api/organizations/pafe/customer/children";

		const multipartRes = await app.request(path, {
			method: "POST",
			headers: { "Content-Type": "MULTIPART/FORM-DATA; Boundary=abc" },
			body: MULTIPART_BODY,
		});
		expect(multipartRes.status).toBe(415);

		const octetRes = await app.request(path, {
			method: "POST",
			headers: { "Content-Type": "Application/Octet-Stream" },
			body: "binary",
		});
		expect(octetRes.status).toBe(415);

		const jsonRes = await app.request(path, {
			method: "POST",
			headers: { "Content-Type": "APPLICATION/JSON" },
			body: JSON.stringify({ ok: true }),
		});
		expect(jsonRes.status).toBe(200);

		const commaJoinedRes = await app.request(path, {
			method: "POST",
			headers: { "Content-Type": "application/json, text/plain" },
			body: JSON.stringify({ ok: true }),
		});
		expect(commaJoinedRes.status).toBe(415);
	});

	it("rejects non-POST methods to customer/logout with application/x-www-form-urlencoded (415)", async () => {
		const app = createTestApp();
		const path = "/api/organizations/pafe/customer/logout";
		for (const method of ["PUT", "PATCH", "DELETE"] as const) {
			const res = await app.request(path, {
				method,
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: "csrfToken=valid-csrf",
			});
			expect(res.status).toBe(415);
		}
	});
});
