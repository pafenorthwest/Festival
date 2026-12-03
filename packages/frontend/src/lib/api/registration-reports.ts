import type * as C from "@festival/common";
import { hc } from "hono/client";
import type { RegistrationRoutesType } from "../../../../backend/dist/routes/api-router.js";
import { ApiError, apiPrefix, createRpcFetch, rpcCall } from "./client.js";

export type {
	RegistrationReportResponse,
	RegistrationReportRole,
	RegistrationReportRow,
} from "@festival/common";

export interface RegistrationReportQueryOptions {
	role?: C.RegistrationReportRole;
	festivalShortName?: string;
}

const enc = encodeURIComponent;

function customerRegistrationClient(signal?: AbortSignal) {
	return hc<RegistrationRoutesType>(apiPrefix(false), {
		fetch: createRpcFetch(signal ? { signal } : undefined),
	}).organizations[":slug"].customer;
}

function buildReportQuery(
	options?: RegistrationReportQueryOptions,
): Record<string, string> {
	const query: Record<string, string> = {};
	if (options?.role) query.role = options.role;
	if (options?.festivalShortName) query.festival = options.festivalShortName;
	return query;
}

function parseContentDispositionFilename(
	header: string | null,
	fallback: string,
): string {
	if (!header) return fallback;
	const quoted = header.match(/filename="([^"]+)"/i);
	if (quoted?.[1]) return quoted[1];
	const unquoted = header.match(/filename=([^;\s]+)/i);
	return unquoted?.[1] ?? fallback;
}

export async function getCustomerRegistrationReport(
	slug: string,
	options?: RegistrationReportQueryOptions,
	init?: RequestInit,
): Promise<C.RegistrationReportResponse> {
	const endpoint = customerRegistrationClient(init?.signal ?? undefined)[
		"registration-reports"
	];
	const query = buildReportQuery(options);
	const param = { slug: enc(slug) };
	const args = Object.keys(query).length ? { param, query } : { param };
	const response = await rpcCall<{ report: C.RegistrationReportResponse }>(
		endpoint.$get(args as never),
		endpoint.$path(args as never),
	);
	return response.report;
}

export async function downloadCustomerRegistrationReportCsv(
	slug: string,
	options?: RegistrationReportQueryOptions,
	init?: RequestInit,
): Promise<{ csvText: string; filename: string }> {
	const params = new URLSearchParams(buildReportQuery(options));
	const qs = params.toString();
	const path = `${apiPrefix(false)}/organizations/${enc(slug)}/customer/registration-reports/export.csv${qs ? `?${qs}` : ""}`;
	const fetchFn = createRpcFetch(
		init?.signal ? { signal: init.signal } : undefined,
	);
	const response = await fetchFn(path, { ...init, method: "GET" });
	if (!response.ok) {
		let message = `Request failed for ${path}`;
		let code: string | undefined;
		try {
			const payload = (await response.json()) as {
				error?: string;
				code?: string;
			};
			if (payload.error) message = payload.error;
			if (payload.code) code = payload.code;
		} catch {
			// Ignore non-JSON error body
		}
		throw new ApiError(message, response.status, code);
	}
	const fallback = `my-registrations-${options?.role ?? "parent"}-${options?.festivalShortName ?? "all"}.csv`;
	const filename = parseContentDispositionFilename(
		response.headers.get("Content-Disposition"),
		fallback,
	);
	return { csvText: await response.text(), filename };
}
