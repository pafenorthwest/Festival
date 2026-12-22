import type { AdminRegistrationMetricsResponse } from "@festival/common";
import { Hono } from "hono";
import {
	type ApiVariables,
	getRequiredTenant,
	requireAuth,
	requireTenant,
	requireTenantRole,
	toJsonError,
} from "../auth/tenant-context.js";
import type { AuthVerifier } from "../auth/types.js";
import type { AdminRegistrationMetricsReader } from "../checkout/postgres-registration-metrics-reader.js";
import { AppError } from "../errors/app-error.js";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import {
	type CoLocatedRouteSecurity,
	defineRouteSecurity,
} from "./shared/route-security-metadata.js";

export const ADMIN_REGISTRATION_METRICS_ROUTE_SECURITY = [
	defineRouteSecurity({
		method: "GET",
		path: "/organizations/:slug/admin/registration-metrics",
		authenticationClass: "admin",
		csrfRequired: false,
		browserAllowed: true,
	}),
] as const satisfies readonly CoLocatedRouteSecurity[];

export interface AdminRegistrationMetricsOptions {
	authVerifier: AuthVerifier;
	repository: OrganizationRepository;
	registrationMetricsReader?: AdminRegistrationMetricsReader;
}

export function buildAdminRegistrationMetricsRoutes(
	options: AdminRegistrationMetricsOptions,
) {
	const auth = [
		requireAuth(options.authVerifier),
		requireTenant(options.repository),
		requireTenantRole(["Admin"]),
	] as const;

	return new Hono<{ Variables: Partial<ApiVariables> }>().get(
		"/organizations/:slug/admin/registration-metrics",
		...auth,
		async (c) => {
			try {
				c.header("Cache-Control", "no-store");
				const tenant = getRequiredTenant(c);
				if (!options.registrationMetricsReader) {
					throw new AppError("Registration metrics are unavailable.", 503);
				}
				const metrics =
					await options.registrationMetricsReader.getRegistrationMetrics(
						tenant.organization.id,
					);
				return c.json<AdminRegistrationMetricsResponse>(metrics);
			} catch (error) {
				return toJsonError(c, error);
			}
		},
	);
}

export type AdminRegistrationMetricsRoutesType = ReturnType<
	typeof buildAdminRegistrationMetricsRoutes
>;
