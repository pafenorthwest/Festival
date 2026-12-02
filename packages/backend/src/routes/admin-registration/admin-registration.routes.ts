import {
	AdminDiscardDraftClassRegistrationBodySchema,
	OfferClassRegistrationBodySchema,
	ReverseOfferClassRegistrationBodySchema,
	WithdrawClassRegistrationBodySchema,
} from "@festival/common";
import { type Context, Hono } from "hono";
import {
	type ApiVariables,
	getRequiredIdentity,
	getRequiredTenant,
	requireAuth,
	requireTenant,
	requireTenantRole,
	toJsonError,
} from "../../auth/tenant-context.js";
import type { AuthVerifier } from "../../auth/types.js";
import type { ClassRegistrationService } from "../../domains/class-registration/index.js";
import { AppError } from "../../errors/app-error.js";
import type { RegistrationChangeRepository } from "../../registration/registration-change-repository.js";
import type { OrganizationRepository } from "../../repo/organization-repository.js";
import type { OrganizationService } from "../../services/organization-service.js";
import {
	type CoLocatedRouteSecurity,
	defineRouteSecurity,
} from "../shared/route-security-metadata.js";
import {
	jsonValidator,
	preValidationGuard,
} from "../shared/schema-validator.js";
import {
	ADMIN_REGISTRATION_CATALOG_ROUTE_SECURITY,
	buildAdminRegistrationCatalogRoutes,
} from "./admin-registration-catalog.routes.js";

type AdminEnv = { Variables: Partial<ApiVariables> };

export interface AdminRegistrationRoutesOptions {
	organizationService: OrganizationService;
	authVerifier: AuthVerifier;
	classRegistrationService?: ClassRegistrationService;
	registrationChangeRepository?: RegistrationChangeRepository;
}

const REG_BASE =
	"/organizations/:slug/festivals/:festivalShortName/registrations";

const adminActionRoute = (
	method: "GET" | "POST",
	suffix: string,
): CoLocatedRouteSecurity =>
	defineRouteSecurity({
		method,
		path: `${REG_BASE}${suffix}`,
		authenticationClass: "admin",
		csrfRequired: false,
		browserAllowed: true,
	});

export const ADMIN_REGISTRATION_ACTIONS_ROUTE_SECURITY = [
	adminActionRoute("POST", "/:id/promote"),
	adminActionRoute("POST", "/:id/reverse-offer"),
	adminActionRoute("POST", "/:id/withdraw"),
	adminActionRoute("POST", "/:id/discard"),
	adminActionRoute("GET", "/:id/transitions"),
	adminActionRoute("GET", "/:id/change-log"),
] as const satisfies readonly CoLocatedRouteSecurity[];

export const ADMIN_REGISTRATION_ROUTE_SECURITY = [
	...ADMIN_REGISTRATION_CATALOG_ROUTE_SECURITY,
	...ADMIN_REGISTRATION_ACTIONS_ROUTE_SECURITY,
] as const satisfies readonly CoLocatedRouteSecurity[];

export {
	ADMIN_REGISTRATION_CATALOG_ROUTE_SECURITY,
	buildAdminRegistrationCatalogRoutes,
};

function requireClassRegistrationService(
	service: ClassRegistrationService | undefined,
): ClassRegistrationService {
	if (!service) {
		throw new AppError("Class registration service is unavailable.", 503);
	}
	return service;
}

function requireChangeRepository(
	repo: RegistrationChangeRepository | undefined,
): RegistrationChangeRepository {
	if (!repo) {
		throw new AppError("Registration change log is unavailable.", 404);
	}
	return repo;
}

async function resolveFestivalForRegistration(
	c: Context<AdminEnv>,
	repository: OrganizationRepository,
) {
	const tenant = getRequiredTenant(c);
	const festivalShortName = c.req.param("festivalShortName");
	const id = c.req.param("id");
	if (!festivalShortName || !id) {
		throw new AppError(
			"Festival short name and registration ID are required.",
			400,
		);
	}
	const festival = await repository.findFestivalByShortName(
		tenant.organization.id,
		festivalShortName,
	);
	if (!festival) {
		throw new AppError("Festival not found.", 404);
	}
	return { tenant, festival, id };
}

type ResolvedAdminAction = {
	tenant: ReturnType<typeof getRequiredTenant>;
	festival: NonNullable<
		Awaited<ReturnType<OrganizationRepository["findFestivalByShortName"]>>
	>;
	id: string;
	service: ClassRegistrationService;
};

const RESOLVED_ADMIN_ACTION = new WeakMap<Request, ResolvedAdminAction>();

async function resolveScopedRegistration(input: {
	service: ClassRegistrationService;
	id: string;
	organizationId: string;
	festivalId: string;
}) {
	const registration = await input.service.findById(
		input.organizationId,
		input.id,
	);
	if (!registration || registration.festivalId !== input.festivalId) {
		throw new AppError("Registration not found.", 404);
	}
	return registration;
}

async function resolveAndCacheAdminAction(
	c: Context<AdminEnv>,
	options: AdminRegistrationRoutesOptions,
): Promise<ResolvedAdminAction> {
	const existing = RESOLVED_ADMIN_ACTION.get(c.req.raw);
	if (existing) return existing;
	const { tenant, festival, id } = await resolveFestivalForRegistration(
		c,
		options.organizationService.repository,
	);
	const service = requireClassRegistrationService(
		options.classRegistrationService,
	);
	await resolveScopedRegistration({
		service,
		id,
		organizationId: tenant.organization.id,
		festivalId: festival.id,
	});
	const resolved = { tenant, festival, id, service };
	RESOLVED_ADMIN_ACTION.set(c.req.raw, resolved);
	return resolved;
}

function normalizeOptionalReason(reason?: string | null): string | null {
	return typeof reason === "string" ? reason : null;
}

async function handleAdminPromoteRegistration(
	c: Context<AdminEnv>,
	options: AdminRegistrationRoutesOptions,
	body: { reason?: string | null },
) {
	try {
		const { tenant, id, service } = await resolveAndCacheAdminAction(
			c,
			options,
		);
		const actor = getRequiredIdentity(c);
		return c.json(
			await service.offerWaitlistRegistration({
				organizationId: tenant.organization.id,
				registrationId: id,
				actor: { actorType: "admin", actorId: actor.uid },
				reason: normalizeOptionalReason(body.reason),
			}),
		);
	} catch (error) {
		return toJsonError(c, error);
	}
}

async function handleAdminReverseOffer(
	c: Context<AdminEnv>,
	options: AdminRegistrationRoutesOptions,
	body: { reason?: string | null },
) {
	try {
		const { tenant, id, service } = await resolveAndCacheAdminAction(
			c,
			options,
		);
		const actor = getRequiredIdentity(c);
		return c.json(
			await service.reverseOffer({
				organizationId: tenant.organization.id,
				registrationId: id,
				actor: { actorType: "admin", actorId: actor.uid },
				reason: normalizeOptionalReason(body.reason),
			}),
		);
	} catch (error) {
		return toJsonError(c, error);
	}
}

async function handleAdminWithdrawRegistration(
	c: Context<AdminEnv>,
	options: AdminRegistrationRoutesOptions,
	body: { reason?: string | null },
) {
	try {
		const { tenant, id, service } = await resolveAndCacheAdminAction(
			c,
			options,
		);
		const actor = getRequiredIdentity(c);
		return c.json(
			await service.withdraw({
				organizationId: tenant.organization.id,
				registrationId: id,
				actor: { actorType: "admin", actorId: actor.uid },
				reason: normalizeOptionalReason(body.reason),
			}),
		);
	} catch (error) {
		return toJsonError(c, error);
	}
}

async function handleAdminDiscardDraft(
	c: Context<AdminEnv>,
	options: AdminRegistrationRoutesOptions,
	body: { reason: string },
) {
	try {
		const { tenant, id, service } = await resolveAndCacheAdminAction(
			c,
			options,
		);
		const actor = getRequiredIdentity(c);
		return c.json(
			await service.discardDraft({
				organizationId: tenant.organization.id,
				registrationId: id,
				actor: { actorType: "admin", actorId: actor.uid },
				reason: body.reason,
			}),
		);
	} catch (error) {
		return toJsonError(c, error);
	}
}

async function handleAdminListTransitions(
	c: Context<AdminEnv>,
	options: AdminRegistrationRoutesOptions,
) {
	try {
		const { tenant, id, service } = await resolveAndCacheAdminAction(
			c,
			options,
		);
		const transitions = await service.listTransitions(
			tenant.organization.id,
			id,
		);
		return c.json({ transitions });
	} catch (error) {
		return toJsonError(c, error);
	}
}

async function handleAdminGetChangeLog(
	c: Context<AdminEnv>,
	options: AdminRegistrationRoutesOptions,
) {
	try {
		const { tenant, id } = await resolveFestivalForRegistration(
			c,
			options.organizationService.repository,
		);
		const repo = requireChangeRepository(options.registrationChangeRepository);
		const changeLogs = await repo.listChangeLogsForEntitlement(
			tenant.organization.id,
			id,
		);
		return c.json({ changeLogs });
	} catch (error) {
		return toJsonError(c, error);
	}
}

export function buildAdminRegistrationActionsRoutes(
	options: AdminRegistrationRoutesOptions,
) {
	const auth = requireAuth(options.authVerifier);
	const tenant = requireTenant(options.organizationService.repository);
	const admin = requireTenantRole(["Admin"]);
	const guardAction = preValidationGuard<AdminEnv>(async (c) => {
		await resolveAndCacheAdminAction(c, options);
	});

	return new Hono<AdminEnv>()
		.post(
			`${REG_BASE}/:id/promote`,
			auth,
			tenant,
			admin,
			guardAction,
			jsonValidator(OfferClassRegistrationBodySchema, {
				allowEmptyJsonObject: true,
			}),
			(c) => handleAdminPromoteRegistration(c, options, c.req.valid("json")),
		)
		.post(
			`${REG_BASE}/:id/reverse-offer`,
			auth,
			tenant,
			admin,
			guardAction,
			jsonValidator(ReverseOfferClassRegistrationBodySchema, {
				allowEmptyJsonObject: true,
			}),
			(c) => handleAdminReverseOffer(c, options, c.req.valid("json")),
		)
		.post(
			`${REG_BASE}/:id/withdraw`,
			auth,
			tenant,
			admin,
			guardAction,
			jsonValidator(WithdrawClassRegistrationBodySchema, {
				allowEmptyJsonObject: true,
			}),
			(c) => handleAdminWithdrawRegistration(c, options, c.req.valid("json")),
		)
		.post(
			`${REG_BASE}/:id/discard`,
			auth,
			tenant,
			admin,
			guardAction,
			jsonValidator(AdminDiscardDraftClassRegistrationBodySchema),
			(c) => handleAdminDiscardDraft(c, options, c.req.valid("json")),
		)
		.get(`${REG_BASE}/:id/transitions`, auth, tenant, admin, (c) =>
			handleAdminListTransitions(c, options),
		)
		.get(`${REG_BASE}/:id/change-log`, auth, tenant, admin, (c) =>
			handleAdminGetChangeLog(c, options),
		);
}

export function buildAdminRegistrationRoutes(
	options: AdminRegistrationRoutesOptions,
) {
	return new Hono<AdminEnv>()
		.route("/", buildAdminRegistrationCatalogRoutes(options))
		.route("/", buildAdminRegistrationActionsRoutes(options));
}
