import { randomUUID } from "node:crypto";
import {
	type AdminBlockingDraftDto,
	AppError,
	type FestivalClassCapacityAuditRecord,
	type FestivalClassConfiguration,
	type RegistrationCatalogValue,
} from "@festival/common";
import { sql } from "bun";
import {
	type FestivalClassCapacityAuditRow,
	type FestivalClassConfigurationRow,
	mapFestivalClassCapacityAudit,
	mapFestivalClassConfiguration,
	mapRegistrationCatalogValue,
	type RegistrationCatalogKind,
	type RegistrationCatalogRow,
} from "./catalog-mappers.js";
import {
	type SqlRunner,
	validateSubtypeDependencyInDb,
} from "./registration-catalog-helpers.js";

export async function queryRegistrationCatalogValues(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	kind: RegistrationCatalogKind,
	activeOnly: boolean,
): Promise<RegistrationCatalogValue[]> {
	const rows = (await runner.unsafe(
		`SELECT id, organization_id, kind, display_name, is_active, display_order,
				required_subtype_id, collaborative, created_at, updated_at
		 FROM ${schema}.registration_catalog_values
		 WHERE organization_id = $1 AND kind = $2 AND ($3::boolean = FALSE OR is_active)
		 ORDER BY display_order ASC, id ASC`,
		[organizationId, kind, activeOnly],
	)) as RegistrationCatalogRow[];
	return rows.map(mapRegistrationCatalogValue);
}

export async function queryFestivalClassSubtypes(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
	activeOnly: boolean,
): Promise<RegistrationCatalogValue[]> {
	const rows = (await runner.unsafe(
		`SELECT v.id, v.organization_id, v.kind, v.display_name, v.is_active, v.display_order,
				v.required_subtype_id, v.collaborative, v.created_at, v.updated_at
		 FROM ${schema}.registration_catalog_values v
		 INNER JOIN ${schema}.festival_class_subtypes scoped
		   ON scoped.class_subtype_id = v.id
		  AND scoped.organization_id = $1
		  AND scoped.festival_id = $2
		 WHERE v.organization_id = $1
		   AND v.kind = 'class_subtype'
		   AND ($3::boolean = FALSE OR v.is_active)
		 ORDER BY v.display_order ASC, v.id ASC`,
		[organizationId, festivalId, activeOnly],
	)) as RegistrationCatalogRow[];
	return rows.map(mapRegistrationCatalogValue);
}

export async function insertRegistrationCatalogValue(
	runner: SqlRunner,
	schema: string,
	input: {
		organizationId: string;
		kind: RegistrationCatalogKind;
		displayName: string;
		normalizedName: string;
		requiredSubtypeId?: string | null;
		collaborative?: boolean;
	},
): Promise<RegistrationCatalogValue> {
	if (input.collaborative === true && input.kind !== "class_subtype") {
		throw new AppError("Only class subtypes can be marked collaborative.", 400);
	}
	if (input.requiredSubtypeId) {
		await validateSubtypeDependencyInDb(runner, schema, {
			organizationId: input.organizationId,
			kind: input.kind,
			requiredSubtypeId: input.requiredSubtypeId,
		});
	}
	const rows = (await runner.unsafe(
		`INSERT INTO ${schema}.registration_catalog_values
		   (id, organization_id, kind, display_name, normalized_name, display_order, required_subtype_id, collaborative)
		 SELECT $1, $2, $3, $4, $5, COUNT(*)::integer, $6, $7
		 FROM ${schema}.registration_catalog_values
		 WHERE organization_id = $2 AND kind = $3
		 RETURNING id, organization_id, kind, display_name, is_active, display_order,
				required_subtype_id, collaborative, created_at, updated_at`,
		[
			randomUUID(),
			input.organizationId,
			input.kind,
			input.displayName,
			input.normalizedName,
			input.requiredSubtypeId ?? null,
			input.collaborative ?? false,
		],
	)) as RegistrationCatalogRow[];
	if (!rows[0]) throw new Error("Unable to create registration catalog value.");
	return mapRegistrationCatalogValue(rows[0]);
}

export async function patchRegistrationCatalogValue(
	runner: SqlRunner,
	schema: string,
	input: {
		organizationId: string;
		kind: RegistrationCatalogKind;
		id: string;
		displayName?: string;
		normalizedName?: string;
		isActive?: boolean;
		requiredSubtypeId?: string | null;
		collaborative?: boolean;
	},
): Promise<RegistrationCatalogValue | null> {
	if (input.collaborative === true && input.kind !== "class_subtype") {
		throw new AppError("Only class subtypes can be marked collaborative.", 400);
	}
	if (input.requiredSubtypeId) {
		await validateSubtypeDependencyInDb(runner, schema, {
			organizationId: input.organizationId,
			kind: input.kind,
			id: input.id,
			requiredSubtypeId: input.requiredSubtypeId,
		});
	}
	const rows = (await runner.unsafe(
		`UPDATE ${schema}.registration_catalog_values
		 SET
			display_name = COALESCE($4, display_name),
			normalized_name = COALESCE($5, normalized_name),
			is_active = COALESCE($6, is_active),
			required_subtype_id = CASE WHEN $7::boolean THEN $8 ELSE required_subtype_id END,
			collaborative = COALESCE($9, collaborative),
			updated_at = NOW()
		 WHERE organization_id = $1 AND kind = $2 AND id = $3
		 RETURNING id, organization_id, kind, display_name, is_active, display_order,
				required_subtype_id, collaborative, created_at, updated_at`,
		[
			input.organizationId,
			input.kind,
			input.id,
			input.displayName ?? null,
			input.normalizedName ?? null,
			input.isActive ?? null,
			input.requiredSubtypeId !== undefined,
			input.requiredSubtypeId ?? null,
			input.collaborative ?? null,
		],
	)) as RegistrationCatalogRow[];
	return rows[0] ? mapRegistrationCatalogValue(rows[0]) : null;
}

export async function patchRegistrationCatalogValueWithDraftGuard(
	schema: string,
	input: {
		organizationId: string;
		kind: RegistrationCatalogKind;
		id: string;
		displayName?: string;
		normalizedName?: string;
		isActive?: boolean;
		requiredSubtypeId?: string | null;
		collaborative?: boolean;
	},
): Promise<RegistrationCatalogValue | null> {
	return sql.begin(async (tx) => {
		const lockedRows = (await tx.unsafe(
			`SELECT id, collaborative
			 FROM ${schema}.registration_catalog_values
			 WHERE organization_id = $1 AND kind = 'class_subtype' AND id = $2
			 FOR UPDATE`,
			[input.organizationId, input.id],
		)) as Array<{ id: string; collaborative: boolean }>;
		const locked = lockedRows[0];
		if (!locked) return null;
		if (locked.collaborative) {
			const draftRows = (await tx.unsafe(
				`SELECT EXISTS (
					SELECT 1
					FROM ${schema}.class_registrations r
					INNER JOIN ${schema}.festival_class_configurations c
					  ON c.id = r.festival_class_id
					 AND c.organization_id = r.organization_id
					WHERE r.organization_id = $1
					  AND c.class_subtype_id = $2
					  AND r.state = 'draft'
				) AS has_drafts`,
				[input.organizationId, input.id],
			)) as Array<{ has_drafts: boolean }>;
			if (draftRows[0]?.has_drafts) {
				throw new AppError(
					"Cannot disable Collaborative while active Draft registrations exist for classes using this subtype.",
					409,
				);
			}
		}
		return patchRegistrationCatalogValue(tx, schema, input);
	});
}

export async function queryFestivalClassesByIds(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
	classIds: string[],
): Promise<FestivalClassConfiguration[]> {
	if (classIds.length === 0) return [];
	const rows = (await runner.unsafe(
		`SELECT id, organization_id, festival_id, display_name, class_subtype_id, division_id,
				minimum_age, maximum_age, price, maximum_performance_pieces,
				performance_minutes, capacity, is_active, shopify_product_gid, shopify_variant_gid,
				created_at, updated_at
		 FROM ${schema}.festival_class_configurations
		 WHERE organization_id = $1 AND festival_id = $2 AND id = ANY($3::text[])
		 ORDER BY display_name ASC, id ASC`,
		[organizationId, festivalId, sql.array([...classIds], "text")],
	)) as FestivalClassConfigurationRow[];
	return rows.map(mapFestivalClassConfiguration);
}

export async function queryFestivalClassById(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalIdOrClassId: string,
	maybeClassId?: string,
): Promise<FestivalClassConfiguration | null> {
	if (maybeClassId !== undefined) {
		const rows = (await runner.unsafe(
			`SELECT id, organization_id, festival_id, display_name, class_subtype_id, division_id,
					minimum_age, maximum_age, price, maximum_performance_pieces,
					performance_minutes, capacity, is_active, shopify_product_gid, shopify_variant_gid,
					created_at, updated_at
			 FROM ${schema}.festival_class_configurations
			 WHERE organization_id = $1 AND festival_id = $2 AND id = $3
			 LIMIT 1`,
			[organizationId, festivalIdOrClassId, maybeClassId],
		)) as FestivalClassConfigurationRow[];
		return rows[0] ? mapFestivalClassConfiguration(rows[0]) : null;
	}
	const rows = (await runner.unsafe(
		`SELECT id, organization_id, festival_id, display_name, class_subtype_id, division_id,
				minimum_age, maximum_age, price, maximum_performance_pieces,
				performance_minutes, capacity, is_active, shopify_product_gid, shopify_variant_gid,
				created_at, updated_at
		 FROM ${schema}.festival_class_configurations
		 WHERE organization_id = $1 AND id = $2
		 LIMIT 1`,
		[organizationId, festivalIdOrClassId],
	)) as FestivalClassConfigurationRow[];
	return rows[0] ? mapFestivalClassConfiguration(rows[0]) : null;
}

export async function queryActiveFestivalClassByShortName(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalShortName: string,
	classId: string,
	festivalId?: string,
): Promise<FestivalClassConfiguration | null> {
	const rows = (await runner.unsafe(
		`SELECT c.id, c.organization_id, c.festival_id, c.display_name, c.class_subtype_id, c.division_id,
				c.minimum_age, c.maximum_age, c.price, c.maximum_performance_pieces,
				c.performance_minutes, c.capacity, c.is_active, c.shopify_product_gid, c.shopify_variant_gid,
				c.created_at, c.updated_at
		 FROM ${schema}.festival_class_configurations c
		 JOIN ${schema}.festivals f
		   ON f.id = c.festival_id AND f.organization_id = c.organization_id
		 WHERE c.organization_id = $1
		   AND LOWER(f.short_name) = LOWER($2)
		   AND c.id = $3
		   AND c.is_active = TRUE
		   AND ($4::text IS NULL OR c.festival_id = $4)
		 LIMIT 1`,
		[organizationId, festivalShortName.trim(), classId, festivalId ?? null],
	)) as FestivalClassConfigurationRow[];
	return rows[0] ? mapFestivalClassConfiguration(rows[0]) : null;
}

export async function queryFestivalClassesList(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalId: string,
	activeOnly: boolean,
): Promise<FestivalClassConfiguration[]> {
	const rows = (await runner.unsafe(
		`SELECT id, organization_id, festival_id, display_name, class_subtype_id, division_id,
				minimum_age, maximum_age, price, maximum_performance_pieces,
				performance_minutes, capacity, is_active, shopify_product_gid, shopify_variant_gid,
				created_at, updated_at
		 FROM ${schema}.festival_class_configurations
		 WHERE organization_id = $1 AND festival_id = $2 AND ($3::boolean = FALSE OR is_active)
		 ORDER BY display_name ASC, id ASC`,
		[organizationId, festivalId, activeOnly],
	)) as FestivalClassConfigurationRow[];
	return rows.map(mapFestivalClassConfiguration);
}

export async function queryCapacityAuditsList(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	festivalClassId: string,
): Promise<FestivalClassCapacityAuditRecord[]> {
	const rows = (await runner.unsafe(
		`SELECT id, organization_id, festival_id, festival_class_id, actor_uid,
				action, previous_capacity, new_capacity, placed_count_at_change, availability_after_change,
				created_at
		 FROM ${schema}.festival_class_capacity_audit_logs
		 WHERE organization_id = $1 AND festival_class_id = $2
		 ORDER BY created_at DESC, id DESC`,
		[organizationId, festivalClassId],
	)) as FestivalClassCapacityAuditRow[];
	return rows.map(mapFestivalClassCapacityAudit);
}

interface BlockingDraftRow {
	id: string;
	festival_id: string;
	festival_short_name: string;
	festival_name: string;
	festival_class_id: string;
	class_name: string;
	child_id: string;
	child_name: string;
	parent_customer_id: string;
	parent_name: string | null;
	parent_email: string | null;
	has_blocking_checkout: boolean;
	created_at: string | Date;
	updated_at: string | Date;
}

function toIsoString(value: string | Date): string {
	return value instanceof Date ? value.toISOString() : String(value);
}

export async function queryBlockingDraftsForSubtype(
	runner: SqlRunner,
	schema: string,
	organizationId: string,
	subtypeId: string,
): Promise<AdminBlockingDraftDto[]> {
	const rows = (await runner.unsafe(
		`SELECT r.id,
				r.festival_id,
				f.short_name AS festival_short_name,
				f.name AS festival_name,
				r.festival_class_id,
				c.display_name AS class_name,
				r.child_id,
				ch.display_name AS child_name,
				r.parent_customer_id,
				p.name AS parent_name,
				p.email AS parent_email,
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
				r.created_at,
				r.updated_at
		 FROM ${schema}.class_registrations r
		 INNER JOIN ${schema}.festival_class_configurations c
		   ON c.id = r.festival_class_id
		  AND c.organization_id = r.organization_id
		 INNER JOIN ${schema}.festivals f
		   ON f.id = r.festival_id
		  AND f.organization_id = r.organization_id
		 INNER JOIN ${schema}.festival_children ch
		   ON ch.id = r.child_id
		  AND ch.organization_id = r.organization_id
		 INNER JOIN ${schema}.festival_customers p
		   ON p.id = r.parent_customer_id
		  AND p.organization_id = r.organization_id
		 WHERE r.organization_id = $1
		   AND c.class_subtype_id = $2
		   AND r.state = 'draft'
		 ORDER BY f.short_name ASC, c.display_name ASC, r.created_at ASC, r.id ASC`,
		[organizationId, subtypeId],
	)) as BlockingDraftRow[];
	return rows.map((row) => ({
		id: row.id,
		festivalId: row.festival_id,
		festivalShortName: row.festival_short_name,
		festivalName: row.festival_name,
		festivalClassId: row.festival_class_id,
		className: row.class_name,
		childId: row.child_id,
		childName: row.child_name,
		parentCustomerId: row.parent_customer_id,
		parentName: row.parent_name?.trim() || row.parent_email || "Parent",
		parentEmail: row.parent_email,
		hasBlockingCheckout: Boolean(row.has_blocking_checkout),
		createdAt: toIsoString(row.created_at),
		updatedAt: toIsoString(row.updated_at),
	}));
}
