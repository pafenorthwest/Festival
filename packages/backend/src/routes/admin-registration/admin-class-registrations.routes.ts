import type {
	AdminClassRegistrationCounts,
	AdminClassRegistrationEntryDto,
	AdminClassRegistrationsResponse,
	AdminOpenOfferContactDto,
	ClassRegistrationState,
	RepertoirePiece,
} from "@festival/common";
import { sql } from "bun";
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

type AdminEnv = { Variables: Partial<ApiVariables> };

export interface AdminClassRegistrationsRoutesOptions {
	organizationService: OrganizationService;
	authVerifier: AuthVerifier;
}

const ROUTE_PATH =
	"/organizations/:slug/festivals/:festivalShortName/classes/:classId/registrations";

export const ADMIN_CLASS_REGISTRATIONS_ROUTE_SECURITY = [
	defineRouteSecurity({
		method: "GET",
		path: ROUTE_PATH,
		authenticationClass: "admin",
		csrfRequired: false,
		browserAllowed: true,
	}),
] as const satisfies readonly CoLocatedRouteSecurity[];

interface AdminClassRegistrationRow {
	id: string;
	state: string;
	festival_class_id: string;
	child_id: string;
	child_name: string;
	parent_customer_id: string;
	parent_name: string | null;
	parent_email: string | null;
	parent_phone: string | null;
	queued_at: string | Date | null;
	offered_at: string | Date | null;
	registered_at: string | Date | null;
	withdrawn_at: string | Date | null;
	created_at: string | Date;
	has_blocking_checkout: boolean;
	teacher_name: string | null;
	accompanist_name: string | null;
	repertoire_json: unknown;
}

function toIsoOrNull(value: string | Date | null): string | null {
	if (value === null || value === undefined) return null;
	return value instanceof Date ? value.toISOString() : String(value);
}

function formatRepertoireSummary(raw: unknown): string | null {
	if (raw === null || raw === undefined) return null;
	let parsed: unknown = raw;
	if (typeof raw === "string") {
		try {
			parsed = JSON.parse(raw);
		} catch {
			return null;
		}
	}
	if (!Array.isArray(parsed) || parsed.length === 0) return null;
	const labels = (parsed as Partial<RepertoirePiece>[])
		.map((piece) => {
			const title = typeof piece.title === "string" ? piece.title.trim() : "";
			if (!title) return null;
			const composer =
				typeof piece.composer === "string" ? piece.composer.trim() : "";
			return composer ? `${title} (${composer})` : title;
		})
		.filter((label): label is string => label !== null);
	return labels.length > 0 ? labels.join("; ") : null;
}

function mapRegistrationRow(
	row: AdminClassRegistrationRow,
): AdminClassRegistrationEntryDto {
	return {
		id: row.id,
		state: row.state as ClassRegistrationState,
		festivalClassId: row.festival_class_id,
		childId: row.child_id,
		childName: row.child_name,
		parentCustomerId: row.parent_customer_id,
		parentName: row.parent_name?.trim() || row.parent_email || "Parent",
		parentEmail: row.parent_email,
		parentPhone: row.parent_phone,
		queuedAt: toIsoOrNull(row.queued_at),
		offeredAt: toIsoOrNull(row.offered_at),
		registeredAt: toIsoOrNull(row.registered_at),
		withdrawnAt: toIsoOrNull(row.withdrawn_at),
		hasBlockingCheckout: Boolean(row.has_blocking_checkout),
		teacherName: row.teacher_name?.trim() || null,
		accompanistName: row.accompanist_name?.trim() || null,
		repertoireSummary: formatRepertoireSummary(row.repertoire_json),
	};
}

function buildOpenOfferContacts(
	entries: readonly AdminClassRegistrationEntryDto[],
): AdminOpenOfferContactDto[] {
	const byParent = new Map<string, AdminOpenOfferContactDto>();
	for (const entry of entries) {
		if (entry.state !== "available_for_registration") continue;
		const existing = byParent.get(entry.parentCustomerId);
		if (!existing) {
			byParent.set(entry.parentCustomerId, {
				parentCustomerId: entry.parentCustomerId,
				parentName: entry.parentName,
				parentEmail: entry.parentEmail,
				parentPhone: entry.parentPhone,
				offerCount: 1,
				lastOfferedAt: entry.offeredAt,
			});
			continue;
		}
		existing.offerCount += 1;
		if (
			entry.offeredAt &&
			(!existing.lastOfferedAt || entry.offeredAt > existing.lastOfferedAt)
		) {
			existing.lastOfferedAt = entry.offeredAt;
		}
	}
	return [...byParent.values()].sort((a, b) => {
		const aTime = a.lastOfferedAt ?? "";
		const bTime = b.lastOfferedAt ?? "";
		if (aTime !== bTime) return bTime.localeCompare(aTime);
		return a.parentName.localeCompare(b.parentName);
	});
}

function compareIsoAsc(a: string | null, b: string | null): number {
	if (a === b) return 0;
	if (a === null) return 1;
	if (b === null) return -1;
	return a.localeCompare(b);
}

function compareIsoDesc(a: string | null, b: string | null): number {
	if (a === b) return 0;
	if (a === null) return 1;
	if (b === null) return -1;
	return b.localeCompare(a);
}

function buildResponsePayload(
	festivalClassId: string,
	className: string,
	entries: AdminClassRegistrationEntryDto[],
): AdminClassRegistrationsResponse {
	const waitlist = entries
		.filter((e) => e.state === "waitlist")
		.sort(
			(a, b) =>
				compareIsoAsc(a.queuedAt, b.queuedAt) || a.id.localeCompare(b.id),
		);
	const available = entries
		.filter((e) => e.state === "available_for_registration")
		.sort(
			(a, b) =>
				compareIsoAsc(a.offeredAt, b.offeredAt) || a.id.localeCompare(b.id),
		);
	const registered = entries
		.filter((e) => e.state === "registered")
		.sort(
			(a, b) =>
				compareIsoAsc(a.registeredAt, b.registeredAt) ||
				a.id.localeCompare(b.id),
		);
	const withdrawnEntries = entries
		.filter((e) => e.state === "withdrawn")
		.sort(
			(a, b) =>
				compareIsoDesc(a.withdrawnAt, b.withdrawnAt) ||
				a.id.localeCompare(b.id),
		);

	const counts: AdminClassRegistrationCounts = {
		waitlist: waitlist.length,
		availableForRegistration: available.length,
		registered: registered.length,
		withdrawn: withdrawnEntries.length,
	};

	return {
		festivalClassId,
		className,
		counts,
		activeEntries: [...waitlist, ...available, ...registered],
		withdrawnEntries,
		openOfferContacts: buildOpenOfferContacts(available),
	};
}

async function queryClassRegistrationRows(
	schema: string,
	organizationId: string,
	festivalId: string,
	classId: string,
): Promise<AdminClassRegistrationRow[]> {
	return (await sql.unsafe(
		`SELECT r.id,
				r.state,
				r.festival_class_id,
				r.child_id,
				ch.display_name AS child_name,
				r.parent_customer_id,
				p.name AS parent_name,
				p.email AS parent_email,
				p.phone AS parent_phone,
				r.queued_at,
				r.offered_at,
				r.registered_at,
				r.withdrawn_at,
				r.created_at,
				EXISTS (
					SELECT 1
					FROM ${schema}.checkout_intents ci
					WHERE ci.organization_id = r.organization_id
					  AND (
						(r.checkout_intent_id IS NOT NULL AND ci.id = r.checkout_intent_id)
						OR EXISTS (
							SELECT 1
							FROM ${schema}.checkout_intent_lines cil
							WHERE cil.checkout_intent_id = ci.id
							  AND cil.class_registration_id = r.id
						)
					  )
					  AND (
						ci.status = 'needs_review'
						OR (ci.status IN ('creating', 'ready', 'checkout_started') AND ci.expires_at > NOW())
					  )
				) AS has_blocking_checkout,
				meta.teacher_name,
				meta.accompanist_name,
				meta.repertoire_json
		 FROM ${schema}.class_registrations r
		 INNER JOIN ${schema}.festival_children ch
		   ON ch.id = r.child_id
		  AND ch.organization_id = r.organization_id
		 INNER JOIN ${schema}.festival_customers p
		   ON p.id = r.parent_customer_id
		  AND p.organization_id = r.organization_id
		 LEFT JOIN LATERAL (
			SELECT COALESCE(tc.name, tc.email) AS teacher_name,
				   COALESCE(ac.name, ac.email) AS accompanist_name,
				   m.repertoire_json
			FROM ${schema}.registration_metadata m
			LEFT JOIN ${schema}.membership_entitlements tm
			  ON tm.id = m.teacher_membership_id
			 AND tm.organization_id = m.organization_id
			LEFT JOIN ${schema}.festival_customers tc
			  ON tc.id = tm.customer_id
			 AND tc.organization_id = tm.organization_id
			LEFT JOIN ${schema}.membership_entitlements am
			  ON am.id = m.accompanist_membership_id
			 AND am.organization_id = m.organization_id
			LEFT JOIN ${schema}.festival_customers ac
			  ON ac.id = am.customer_id
			 AND ac.organization_id = am.organization_id
			WHERE m.organization_id = r.organization_id
			  AND m.class_registration_id = r.id
			ORDER BY m.created_at DESC
			LIMIT 1
		 ) meta ON TRUE
		 WHERE r.organization_id = $1
		   AND r.festival_id = $2
		   AND r.festival_class_id = $3
		   AND r.state IN ('waitlist', 'available_for_registration', 'registered', 'withdrawn')`,
		[organizationId, festivalId, classId],
	)) as AdminClassRegistrationRow[];
}

async function handleGetAdminClassRegistrations(
	c: Context<AdminEnv>,
	options: AdminClassRegistrationsRoutesOptions,
) {
	try {
		const tenant = getRequiredTenant(c);
		const festivalShortName = c.req.param("festivalShortName");
		const classId = c.req.param("classId");
		if (!festivalShortName || !classId) {
			throw new AppError("Festival short name and class ID are required.", 400);
		}
		const repo = options.organizationService.repository;
		const festival = await repo.findFestivalByShortName(
			tenant.organization.id,
			festivalShortName,
		);
		if (!festival) {
			throw new AppError("Festival not found.", 404);
		}
		const festivalClass = await repo.findFestivalClassConfigurationById(
			tenant.organization.id,
			festival.id,
			classId,
		);
		if (!festivalClass) {
			throw new AppError("Festival class not found.", 404);
		}
		const rawSchema = (repo as { schema?: unknown }).schema;
		if (typeof rawSchema !== "string") {
			return c.json(
				buildResponsePayload(festivalClass.id, festivalClass.displayName, []),
			);
		}
		await repo.ensureReady();
		const rows = await queryClassRegistrationRows(
			postgresSchemaName(rawSchema),
			tenant.organization.id,
			festival.id,
			festivalClass.id,
		);
		return c.json(
			buildResponsePayload(
				festivalClass.id,
				festivalClass.displayName,
				rows.map(mapRegistrationRow),
			),
		);
	} catch (error) {
		return toJsonError(c, error);
	}
}

export function buildAdminClassRegistrationsRoutes(
	options: AdminClassRegistrationsRoutesOptions,
) {
	const auth = requireAuth(options.authVerifier);
	const tenant = requireTenant(options.organizationService.repository);
	const admin = requireTenantRole(["Admin"]);

	return new Hono<AdminEnv>().get(ROUTE_PATH, auth, tenant, admin, (c) =>
		handleGetAdminClassRegistrations(c, options),
	);
}
