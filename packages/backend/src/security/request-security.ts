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

async function requestBodyIsTooLarge(c: Context): Promise<boolean> {
	const declaredSize = Number.parseInt(
		c.req.header("content-length") ?? "0",
		10,
	);
	if (declaredSize > MAX_API_BODY_BYTES) {
		return true;
	}

	if (!c.req.raw.body || declaredSize > 0) {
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

		const declaredSize = Number.parseInt(
			c.req.header("content-length") ?? "0",
			10,
		);
		const hasBody = c.req.raw.body !== null || declaredSize > 0;
		if (MUTATING_METHODS.has(c.req.method) && hasBody) {
			if (await requestBodyIsTooLarge(c)) {
				return c.json({ error: "Request body is too large." }, 413);
			}

			const isCustomerLogout =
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
