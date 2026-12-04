import {
	AppendScheduleDraftRowsInputSchema,
	CreateScheduleDraftInputSchema,
	PublishScheduleDraftInputSchema,
	type ScheduleAssignmentInputRow,
} from "@festival/common";
import type { Context } from "hono";
import { Hono } from "hono";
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
import type { ScheduleService } from "../../scheduling/schedule-service.js";
import type { OrganizationService } from "../../services/organization-service.js";
import {
	type CoLocatedRouteSecurity,
	defineRouteSecurity,
} from "../shared/route-security-metadata.js";
import { jsonValidator } from "../shared/schema-validator.js";
import { withAdminOrgJson } from "./admin-festival-catalog.routes.js";

const SCHEDULING_BASE =
	"/organizations/:slug/admin/festivals/:festivalShortName/scheduling";

const adminRoute = (method: CoLocatedRouteSecurity["method"], path: string) =>
	defineRouteSecurity({
		method,
		path,
		authenticationClass: "admin",
		csrfRequired: false,
		browserAllowed: true,
	});

export const ADMIN_FESTIVAL_SCHEDULING_ROUTE_SECURITY = [
	adminRoute("GET", `${SCHEDULING_BASE}/roster.csv`),
	adminRoute("GET", `${SCHEDULING_BASE}/versions`),
	adminRoute("POST", `${SCHEDULING_BASE}/drafts`),
	adminRoute("POST", `${SCHEDULING_BASE}/drafts/:versionId/rows`),
	adminRoute("POST", `${SCHEDULING_BASE}/drafts/:versionId/validate`),
	adminRoute("POST", `${SCHEDULING_BASE}/drafts/:versionId/publish`),
] as const satisfies readonly CoLocatedRouteSecurity[];

export interface AdminFestivalSchedulingRoutesOptions {
	organizationService: OrganizationService;
	authVerifier: AuthVerifier;
	scheduleService?: ScheduleService;
}

type ApiContext = Context<{ Variables: Partial<ApiVariables> }>;

function requireScheduleService(
	service: ScheduleService | undefined,
): ScheduleService {
	if (!service) {
		throw new AppError("Scheduling service is unavailable.", 503);
	}
	return service;
}

async function handleExportRosterCsv(
	c: ApiContext,
	scheduleService: ScheduleService | undefined,
) {
	try {
		const service = requireScheduleService(scheduleService);
		const tenant = getRequiredTenant(c);
		const result = await service.exportEligibleRosterCsv(
			tenant.organization.id,
			c.req.param("festivalShortName") ?? "",
		);
		return new Response(result.csv, {
			status: 200,
			headers: {
				"Content-Type": "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="${result.filename}"`,
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "no-store",
			},
		});
	} catch (error) {
		return toJsonError(c, error);
	}
}

function handleListVersions(
	c: ApiContext,
	scheduleService: ScheduleService | undefined,
) {
	return withAdminOrgJson(c, () => {
		const service = requireScheduleService(scheduleService);
		const tenant = getRequiredTenant(c);
		return service.listVersions(
			tenant.organization.id,
			c.req.param("festivalShortName") ?? "",
		);
	});
}

function handleCreateDraft(
	c: ApiContext,
	scheduleService: ScheduleService | undefined,
	payload: {
		sourceFilename?: string | null;
		idempotencyKey?: string | null;
		rows?: readonly ScheduleAssignmentInputRow[];
	},
) {
	return withAdminOrgJson(
		c,
		() => {
			const service = requireScheduleService(scheduleService);
			const tenant = getRequiredTenant(c);
			return service.createDraft(
				tenant.organization.id,
				c.req.param("festivalShortName") ?? "",
				tenant.identity.uid,
				payload,
			);
		},
		201,
	);
}

function handleAppendDraftRows(
	c: ApiContext,
	scheduleService: ScheduleService | undefined,
	payload: { rows: readonly ScheduleAssignmentInputRow[] },
) {
	return withAdminOrgJson(c, () => {
		const service = requireScheduleService(scheduleService);
		const tenant = getRequiredTenant(c);
		return service.appendDraftRows(
			tenant.organization.id,
			c.req.param("festivalShortName") ?? "",
			c.req.param("versionId") ?? "",
			payload.rows,
		);
	});
}

function handleValidateDraft(
	c: ApiContext,
	scheduleService: ScheduleService | undefined,
) {
	return withAdminOrgJson(c, () => {
		const service = requireScheduleService(scheduleService);
		const tenant = getRequiredTenant(c);
		return service.validateDraft(
			tenant.organization.id,
			c.req.param("festivalShortName") ?? "",
			c.req.param("versionId") ?? "",
		);
	});
}

function handlePublishDraft(
	c: ApiContext,
	scheduleService: ScheduleService | undefined,
	payload: { idempotencyKey?: string | null },
) {
	return withAdminOrgJson(c, () => {
		const service = requireScheduleService(scheduleService);
		const tenant = getRequiredTenant(c);
		return service.publishDraft(
			tenant.organization.id,
			c.req.param("festivalShortName") ?? "",
			c.req.param("versionId") ?? "",
			tenant.identity.uid,
			payload.idempotencyKey,
		);
	});
}

export function createAdminFestivalSchedulingRoutes(
	options: AdminFestivalSchedulingRoutesOptions,
) {
	const { organizationService, authVerifier, scheduleService } = options;
	const auth = requireAuth(authVerifier);
	const tenant = requireTenant(organizationService.repository);
	const admin = requireTenantRole(["Admin"]);
	const allowEmpty = { allowEmptyJsonObject: true } as const;

	return new Hono<{ Variables: Partial<ApiVariables> }>()
		.get(`${SCHEDULING_BASE}/roster.csv`, auth, tenant, admin, (c) =>
			handleExportRosterCsv(c, scheduleService),
		)
		.get(`${SCHEDULING_BASE}/versions`, auth, tenant, admin, (c) =>
			handleListVersions(c, scheduleService),
		)
		.post(
			`${SCHEDULING_BASE}/drafts`,
			auth,
			tenant,
			admin,
			jsonValidator(CreateScheduleDraftInputSchema, allowEmpty),
			(c) => handleCreateDraft(c, scheduleService, c.req.valid("json")),
		)
		.post(
			`${SCHEDULING_BASE}/drafts/:versionId/rows`,
			auth,
			tenant,
			admin,
			jsonValidator(AppendScheduleDraftRowsInputSchema),
			(c) => handleAppendDraftRows(c, scheduleService, c.req.valid("json")),
		)
		.post(
			`${SCHEDULING_BASE}/drafts/:versionId/validate`,
			auth,
			tenant,
			admin,
			(c) => handleValidateDraft(c, scheduleService),
		)
		.post(
			`${SCHEDULING_BASE}/drafts/:versionId/publish`,
			auth,
			tenant,
			admin,
			jsonValidator(PublishScheduleDraftInputSchema, allowEmpty),
			(c) => handlePublishDraft(c, scheduleService, c.req.valid("json")),
		);
}
