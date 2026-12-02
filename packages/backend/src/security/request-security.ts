import type { Context, MiddlewareHandler } from "hono";

export const MAX_API_BODY_BYTES = 64 * 1024;

const DISALLOWED_UPLOAD_MEDIA_TYPES = new Set([
	"multipart/form-data",
	"application/octet-stream",
]);

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function parseMediaType(header: string | undefined): string {
	return (header ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function parseContentLength(header: string | undefined): number | null {
	if (header === undefined) {
		return 0;
	}
	const trimmed = header.trim();
	if (!/^\d+$/.test(trimmed)) {
		return null;
	}
	return Number(trimmed);
}

async function requestBodyIsTooLarge(
	c: Context,
	declaredSize: number,
): Promise<boolean> {
	if (declaredSize > MAX_API_BODY_BYTES) {
		return true;
	}

	if (!c.req.raw.body) {
		return false;
	}

	const reader = c.req.raw.clone().body?.getReader();
	if (!reader) {
		return false;
	}

	let size = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) {
			return false;
		}

		size += value.byteLength;
		if (size > MAX_API_BODY_BYTES) {
			await reader.cancel();
			return true;
		}
	}
}

export function apiRequestSecurity(): MiddlewareHandler {
	return async (c, next) => {
		const mediaType = parseMediaType(c.req.header("content-type"));
		if (DISALLOWED_UPLOAD_MEDIA_TYPES.has(mediaType)) {
			return c.json({ error: "File uploads are not supported." }, 415);
		}

		const declaredSize = parseContentLength(c.req.header("content-length"));
		if (declaredSize === null) {
			return c.json({ error: "Invalid Content-Length header." }, 400);
		}
		const hasBody = c.req.raw.body !== null || declaredSize > 0;
		if (MUTATING_METHODS.has(c.req.method) && hasBody) {
			if (await requestBodyIsTooLarge(c, declaredSize)) {
				return c.json({ error: "Request body is too large." }, 413);
			}

			const isCustomerLogout =
				c.req.method === "POST" &&
				/^\/api\/organizations\/[^/]+\/customer\/logout$/.test(c.req.path);
			if (isCustomerLogout) {
				if (mediaType !== "application/x-www-form-urlencoded") {
					return c.json(
						{
							error: "Content-Type must be application/x-www-form-urlencoded.",
						},
						415,
					);
				}
			} else if (mediaType !== "application/json") {
				return c.json({ error: "Content-Type must be application/json." }, 415);
			}
		}

		return next();
	};
}
