import type { RegistrarLookupResponse } from "@festival/common";
import { type Context, Hono } from "hono";
import {
	type ApiVariables,
	getRequiredTenant,
	requireAuth,
	requireTenant,
	requireTenantRole,
	toJsonError,
} from "../../auth/tenant-context.js";
import type { AuthVerifier } from "../../auth/types.js";
import { AppError } from "../../errors/app-error.js";
import { postgresSchemaName } from "../../infra/s09-infra.js";
import type { OrganizationService } from "../../services/organization-service.js";
import {
	type CoLocatedRouteSecurity,
	defineRouteSecurity,
} from "../shared/route-security-metadata.js";
import { queryRegistrarLookupEntries } from "./registrar-lookup-queries.js";

type RegistrarEnv = { Variables: Partial<ApiVariables> };

export interface RegistrarLookupRoutesOptions {
	organizationService: OrganizationService;
	authVerifier: AuthVerifier;
}

const ROUTE_PATH =
	"/organizations/:slug/festivals/:festivalShortName/registrar/lookup";

export const REGISTRAR_LOOKUP_ROUTE_SECURITY = [
	defineRouteSecurity({
		method: "GET",
		path: ROUTE_PATH,
		authenticationClass: "tenant",
		csrfRequired: false,
		browserAllowed: true,
	}),
] as const satisfies readonly CoLocatedRouteSecurity[];

async function handleRegistrarLookup(
	c: Context<RegistrarEnv>,
	options: RegistrarLookupRoutesOptions,
) {
	try {
		const tenant = getRequiredTenant(c);
		const festivalShortName = c.req.param("festivalShortName");
		if (!festivalShortName) {
			throw new AppError("Festival short name is required.", 400);
		}
		const query = (c.req.query("q") ?? "").trim();
		if (query.length < 2) {
			throw new AppError("Search query must be at least 2 characters.", 400);
		}
		const repo = options.organizationService.repository;
		const festival = await repo.findFestivalByShortName(
			tenant.organization.id,
			festivalShortName,
		);
		if (!festival) {
			throw new AppError("Festival not found.", 404);
		}
		const rawSchema = (repo as { schema?: unknown }).schema;
		if (typeof rawSchema !== "string") {
			const empty: RegistrarLookupResponse = {
				query,
				festivalShortName: festival.shortName,
				entries: [],
			};
			return c.json(empty);
		}
		await repo.ensureReady();
		const entries = await queryRegistrarLookupEntries(
			postgresSchemaName(rawSchema),
			tenant.organization.id,
			festival.id,
			query,
		);
		const response: RegistrarLookupResponse = {
			query,
			festivalShortName: festival.shortName,
			entries,
		};
		return c.json(response);
	} catch (error) {
		return toJsonError(c, error);
	}
}

export function buildRegistrarLookupRoutes(
	options: RegistrarLookupRoutesOptions,
) {
	const auth = requireAuth(options.authVerifier);
	const tenant = requireTenant(options.organizationService.repository);
	const registrarOrAdmin = requireTenantRole(["Admin", "Registrar"]);

	return new Hono<RegistrarEnv>().get(
		ROUTE_PATH,
		auth,
		tenant,
		registrarOrAdmin,
		(c) => handleRegistrarLookup(c, options),
	);
}
