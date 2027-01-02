import type { AdminRegistrationMetricsResponse } from "@festival/common";
import { hc } from "hono/client";
import type { CommerceRoutesType } from "../../../../backend/dist/routes/api-router.js";
import {
	apiPrefix,
	createRpcFetch,
	resolveAuthToken,
	rpcCall,
} from "./client.js";

const enc = encodeURIComponent;

export async function getAdminRegistrationMetrics(
	slug: string,
	idToken?: string,
): Promise<AdminRegistrationMetricsResponse> {
	const token = await resolveAuthToken(idToken);
	const ep = hc<CommerceRoutesType>(apiPrefix(true), {
		fetch: createRpcFetch({ idToken: token }),
	}).organizations[":slug"].admin["registration-metrics"];
	const args = { param: { slug: enc(slug) } };
	return rpcCall<AdminRegistrationMetricsResponse>(
		ep.$get(args),
		ep.$path(args),
	);
}
