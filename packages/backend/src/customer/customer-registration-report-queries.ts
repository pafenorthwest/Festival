import type { ClassRegistrationState } from "@festival/common";
import { sql } from "bun";
import { postgresSchemaName } from "../infra/s09-infra.js";

export interface CustomerReportRoleFlags {
	hasParentData: boolean;
	hasTeacherRole: boolean;
	hasAccompanistRole: boolean;
}

export interface RawRegistrationReportRow {
	registration_id: string;
	festival_id: string;
	festival_short_name: string;
	festival_name: string;
	division_id: string | null;
	division_name: string | null;
	class_id: string;
	class_name: string;
	student_name: string;
	state: Exclude<ClassRegistrationState, "discarded">;
	accompanist_name: string | null;
	teacher_name: string | null;
	repertoire_json: unknown;
	queued_at: string | Date | null;
	offered_at: string | Date | null;
	registered_at: string | Date | null;
	withdrawn_at: string | Date | null;
	organization_timezone: string | null;
	published_section_start_local: string | null;
	published_room_name: string | null;
}

interface RoleFlagsSqlRow {
	has_parent_data: boolean;
	has_teacher_role: boolean;
	has_accompanist_role: boolean;
}

export async function queryCustomerReportRoleFlagsSql(
	schemaName: string,
	organizationId: string,
	customerId: string,
): Promise<CustomerReportRoleFlags> {
	const schema = postgresSchemaName(schemaName);
	const rows = (await sql.unsafe(
		`SELECT
			(
				EXISTS (
					SELECT 1
					FROM ${schema}.festival_children ch
					WHERE ch.organization_id = $1
					  AND ch.parent_customer_id = $2
				)
				OR EXISTS (
					SELECT 1
					FROM ${schema}.class_registrations r
					WHERE r.organization_id = $1
					  AND r.parent_customer_id = $2
					  AND r.state <> 'discarded'
				)
			) AS has_parent_data,
			(
				EXISTS (
					SELECT 1
					FROM ${schema}.membership_entitlements me
					WHERE me.organization_id = $1
					  AND me.customer_id = $2
					  AND me.entitlement_class = 'teacher_membership'
					  AND me.revoked_at IS NULL
				)
				OR EXISTS (
					SELECT 1
					FROM ${schema}.teacher_profiles tp
					WHERE tp.organization_id = $1
					  AND tp.customer_id = $2
					  AND tp.approval_status <> 'rejected'
				)
			) AS has_teacher_role,
			(
				EXISTS (
					SELECT 1
					FROM ${schema}.membership_entitlements me
					WHERE me.organization_id = $1
					  AND me.customer_id = $2
					  AND me.entitlement_class = 'accompanist_membership'
					  AND me.revoked_at IS NULL
				)
				OR EXISTS (
					SELECT 1
					FROM ${schema}.accompanist_profiles ap
					WHERE ap.organization_id = $1
					  AND ap.customer_id = $2
					  AND ap.approval_status <> 'rejected'
				)
			) AS has_accompanist_role`,
		[organizationId, customerId],
	)) as RoleFlagsSqlRow[];
	const row = rows[0];
	return {
		hasParentData: Boolean(row?.has_parent_data),
		hasTeacherRole: Boolean(row?.has_teacher_role),
		hasAccompanistRole: Boolean(row?.has_accompanist_role),
	};
}

export async function queryParentRegistrationReportSql(
	schemaName: string,
	organizationId: string,
	customerId: string,
	festivalId?: string,
): Promise<RawRegistrationReportRow[]> {
	const schema = postgresSchemaName(schemaName);
	return (await sql.unsafe(
		`SELECT
			r.id AS registration_id,
			r.festival_id,
			f.short_name AS festival_short_name,
			f.name AS festival_name,
			fc.division_id,
			d.display_name AS division_name,
			r.festival_class_id AS class_id,
			fc.display_name AS class_name,
			ch.display_name AS student_name,
			r.state,
			COALESCE(
				NULLIF(BTRIM(ap.display_name), ''),
				NULLIF(BTRIM(ac.name), ''),
				NULLIF(BTRIM(m.registration_snapshot->'accompanist'->>'name'), '')
			) AS accompanist_name,
			COALESCE(
				NULLIF(BTRIM(tp.display_name), ''),
				NULLIF(BTRIM(tc.name), ''),
				NULLIF(BTRIM(m.registration_snapshot->'teacher'->>'name'), '')
			) AS teacher_name,
			m.repertoire_json,
			r.queued_at,
			r.offered_at,
			r.registered_at,
			r.withdrawn_at,
			o.timezone AS organization_timezone,
			sa.section_start_local AS published_section_start_local,
			rm.name AS published_room_name
		FROM ${schema}.class_registrations r
		INNER JOIN ${schema}.organizations o
			ON o.id = r.organization_id
		INNER JOIN ${schema}.festival_children ch
			ON ch.id = r.child_id
			AND ch.organization_id = r.organization_id
			AND ch.parent_customer_id = $2
		INNER JOIN ${schema}.festivals f
			ON f.id = r.festival_id
			AND f.organization_id = r.organization_id
		INNER JOIN ${schema}.festival_class_configurations fc
			ON fc.id = r.festival_class_id
			AND fc.organization_id = r.organization_id
			AND fc.festival_id = r.festival_id
		LEFT JOIN ${schema}.organization_divisions d
			ON d.id = fc.division_id
			AND d.organization_id = r.organization_id
		LEFT JOIN LATERAL (
			SELECT
				rm.organization_id,
				rm.teacher_membership_id,
				rm.accompanist_membership_id,
				rm.repertoire_json,
				rm.registration_snapshot
			FROM ${schema}.registration_metadata rm
			WHERE rm.organization_id = r.organization_id
			  AND rm.festival_id = r.festival_id
			  AND (
				rm.class_registration_id = r.id
				OR (
					rm.class_registration_id IS NULL
					AND r.checkout_intent_line_id IS NOT NULL
					AND rm.checkout_intent_line_id = r.checkout_intent_line_id
				)
			  )
			ORDER BY (rm.class_registration_id IS NOT NULL) DESC, rm.created_at DESC, rm.id DESC
			LIMIT 1
		) m ON TRUE
		LEFT JOIN ${schema}.membership_entitlements tme
			ON tme.id = m.teacher_membership_id
			AND tme.organization_id = m.organization_id
			AND tme.entitlement_class = 'teacher_membership'
		LEFT JOIN ${schema}.teacher_profiles tp
			ON tp.organization_id = r.organization_id
			AND tp.customer_id = tme.customer_id
		LEFT JOIN ${schema}.festival_customers tc
			ON tc.organization_id = r.organization_id
			AND tc.id = tme.customer_id
		LEFT JOIN ${schema}.membership_entitlements ame
			ON ame.id = m.accompanist_membership_id
			AND ame.organization_id = m.organization_id
			AND ame.entitlement_class = 'accompanist_membership'
		LEFT JOIN ${schema}.accompanist_profiles ap
			ON ap.organization_id = r.organization_id
			AND ap.customer_id = ame.customer_id
		LEFT JOIN ${schema}.festival_customers ac
			ON ac.organization_id = r.organization_id
			AND ac.id = ame.customer_id
		LEFT JOIN ${schema}.schedule_versions sv
			ON sv.organization_id = r.organization_id
			AND sv.festival_id = r.festival_id
			AND sv.status = 'published'
		LEFT JOIN ${schema}.schedule_assignments sa
			ON sa.schedule_version_id = sv.id
			AND sa.class_registration_id = r.id
			AND r.state = 'registered'
		LEFT JOIN ${schema}.rooms rm
			ON rm.id = sa.room_id
			AND rm.organization_id = sa.organization_id
			AND rm.festival_id = sa.festival_id
		WHERE r.organization_id = $1
		  AND r.parent_customer_id = $2
		  AND r.state <> 'discarded'
		  AND ($3::text IS NULL OR r.festival_id = $3)
		ORDER BY f.name ASC, d.display_name ASC NULLS LAST, fc.display_name ASC, ch.display_name ASC, r.id ASC`,
		[organizationId, customerId, festivalId ?? null],
	)) as RawRegistrationReportRow[];
}

async function queryTeacherRegistrationReportSql(
	schema: string,
	organizationId: string,
	customerId: string,
	festivalId?: string,
): Promise<RawRegistrationReportRow[]> {
	return (await sql.unsafe(
		`SELECT
			r.id AS registration_id,
			r.festival_id,
			f.short_name AS festival_short_name,
			f.name AS festival_name,
			fc.division_id,
			d.display_name AS division_name,
			r.festival_class_id AS class_id,
			fc.display_name AS class_name,
			ch.display_name AS student_name,
			r.state,
			COALESCE(
				NULLIF(BTRIM(ap.display_name), ''),
				NULLIF(BTRIM(ac.name), ''),
				NULLIF(BTRIM(m.registration_snapshot->'accompanist'->>'name'), '')
			) AS accompanist_name,
			COALESCE(
				NULLIF(BTRIM(tp.display_name), ''),
				NULLIF(BTRIM(tc.name), ''),
				NULLIF(BTRIM(m.registration_snapshot->'teacher'->>'name'), '')
			) AS teacher_name,
			m.repertoire_json,
			r.queued_at,
			r.offered_at,
			r.registered_at,
			r.withdrawn_at,
			o.timezone AS organization_timezone,
			sa.section_start_local AS published_section_start_local,
			rm.name AS published_room_name
		FROM ${schema}.class_registrations r
		INNER JOIN ${schema}.organizations o
			ON o.id = r.organization_id
		INNER JOIN ${schema}.festival_children ch
			ON ch.id = r.child_id
			AND ch.organization_id = r.organization_id
		INNER JOIN ${schema}.festivals f
			ON f.id = r.festival_id
			AND f.organization_id = r.organization_id
		INNER JOIN ${schema}.festival_class_configurations fc
			ON fc.id = r.festival_class_id
			AND fc.organization_id = r.organization_id
			AND fc.festival_id = r.festival_id
		LEFT JOIN ${schema}.organization_divisions d
			ON d.id = fc.division_id
			AND d.organization_id = r.organization_id
		INNER JOIN LATERAL (
			SELECT
				rm.organization_id,
				rm.teacher_membership_id,
				rm.accompanist_membership_id,
				rm.repertoire_json,
				rm.registration_snapshot
			FROM ${schema}.registration_metadata rm
			WHERE rm.organization_id = r.organization_id
			  AND rm.festival_id = r.festival_id
			  AND (
				rm.class_registration_id = r.id
				OR (
					rm.class_registration_id IS NULL
					AND r.checkout_intent_line_id IS NOT NULL
					AND rm.checkout_intent_line_id = r.checkout_intent_line_id
				)
			  )
			ORDER BY (rm.class_registration_id IS NOT NULL) DESC, rm.created_at DESC, rm.id DESC
			LIMIT 1
		) m ON TRUE
		INNER JOIN ${schema}.membership_entitlements tme
			ON tme.id = m.teacher_membership_id
			AND tme.organization_id = m.organization_id
			AND tme.entitlement_class = 'teacher_membership'
			AND tme.customer_id = $2
			AND tme.revoked_at IS NULL
		LEFT JOIN ${schema}.teacher_profiles tp
			ON tp.organization_id = r.organization_id
			AND tp.customer_id = tme.customer_id
		LEFT JOIN ${schema}.festival_customers tc
			ON tc.organization_id = r.organization_id
			AND tc.id = tme.customer_id
		LEFT JOIN ${schema}.membership_entitlements ame
			ON ame.id = m.accompanist_membership_id
			AND ame.organization_id = m.organization_id
			AND ame.entitlement_class = 'accompanist_membership'
		LEFT JOIN ${schema}.accompanist_profiles ap
			ON ap.organization_id = r.organization_id
			AND ap.customer_id = ame.customer_id
		LEFT JOIN ${schema}.festival_customers ac
			ON ac.organization_id = r.organization_id
			AND ac.id = ame.customer_id
		LEFT JOIN ${schema}.schedule_versions sv
			ON sv.organization_id = r.organization_id
			AND sv.festival_id = r.festival_id
			AND sv.status = 'published'
		LEFT JOIN ${schema}.schedule_assignments sa
			ON sa.schedule_version_id = sv.id
			AND sa.class_registration_id = r.id
			AND r.state = 'registered'
		LEFT JOIN ${schema}.rooms rm
			ON rm.id = sa.room_id
			AND rm.organization_id = sa.organization_id
			AND rm.festival_id = sa.festival_id
		WHERE r.organization_id = $1
		  AND (r.state = 'registered' OR (r.state = 'withdrawn' AND r.registered_at IS NOT NULL))
		  AND ($3::text IS NULL OR r.festival_id = $3)
		ORDER BY f.name ASC, d.display_name ASC NULLS LAST, fc.display_name ASC, ch.display_name ASC, r.id ASC`,
		[organizationId, customerId, festivalId ?? null],
	)) as RawRegistrationReportRow[];
}

async function queryAccompanistRegistrationReportSql(
	schema: string,
	organizationId: string,
	customerId: string,
	festivalId?: string,
): Promise<RawRegistrationReportRow[]> {
	return (await sql.unsafe(
		`SELECT
			r.id AS registration_id,
			r.festival_id,
			f.short_name AS festival_short_name,
			f.name AS festival_name,
			fc.division_id,
			d.display_name AS division_name,
			r.festival_class_id AS class_id,
			fc.display_name AS class_name,
			ch.display_name AS student_name,
			r.state,
			COALESCE(
				NULLIF(BTRIM(ap.display_name), ''),
				NULLIF(BTRIM(ac.name), ''),
				NULLIF(BTRIM(m.registration_snapshot->'accompanist'->>'name'), '')
			) AS accompanist_name,
			COALESCE(
				NULLIF(BTRIM(tp.display_name), ''),
				NULLIF(BTRIM(tc.name), ''),
				NULLIF(BTRIM(m.registration_snapshot->'teacher'->>'name'), '')
			) AS teacher_name,
			m.repertoire_json,
			r.queued_at,
			r.offered_at,
			r.registered_at,
			r.withdrawn_at,
			o.timezone AS organization_timezone,
			sa.section_start_local AS published_section_start_local,
			rm.name AS published_room_name
		FROM ${schema}.class_registrations r
		INNER JOIN ${schema}.organizations o
			ON o.id = r.organization_id
		INNER JOIN ${schema}.festival_children ch
			ON ch.id = r.child_id
			AND ch.organization_id = r.organization_id
		INNER JOIN ${schema}.festivals f
			ON f.id = r.festival_id
			AND f.organization_id = r.organization_id
		INNER JOIN ${schema}.festival_class_configurations fc
			ON fc.id = r.festival_class_id
			AND fc.organization_id = r.organization_id
			AND fc.festival_id = r.festival_id
		LEFT JOIN ${schema}.organization_divisions d
			ON d.id = fc.division_id
			AND d.organization_id = r.organization_id
		INNER JOIN LATERAL (
			SELECT
				rm.organization_id,
				rm.teacher_membership_id,
				rm.accompanist_membership_id,
				rm.repertoire_json,
				rm.registration_snapshot
			FROM ${schema}.registration_metadata rm
			WHERE rm.organization_id = r.organization_id
			  AND rm.festival_id = r.festival_id
			  AND (
				rm.class_registration_id = r.id
				OR (
					rm.class_registration_id IS NULL
					AND r.checkout_intent_line_id IS NOT NULL
					AND rm.checkout_intent_line_id = r.checkout_intent_line_id
				)
			  )
			ORDER BY (rm.class_registration_id IS NOT NULL) DESC, rm.created_at DESC, rm.id DESC
			LIMIT 1
		) m ON TRUE
		INNER JOIN ${schema}.membership_entitlements ame
			ON ame.id = m.accompanist_membership_id
			AND ame.organization_id = m.organization_id
			AND ame.entitlement_class = 'accompanist_membership'
			AND ame.customer_id = $2
			AND ame.revoked_at IS NULL
		LEFT JOIN ${schema}.accompanist_profiles ap
			ON ap.organization_id = r.organization_id
			AND ap.customer_id = ame.customer_id
		LEFT JOIN ${schema}.festival_customers ac
			ON ac.organization_id = r.organization_id
			AND ac.id = ame.customer_id
		LEFT JOIN ${schema}.membership_entitlements tme
			ON tme.id = m.teacher_membership_id
			AND tme.organization_id = m.organization_id
			AND tme.entitlement_class = 'teacher_membership'
		LEFT JOIN ${schema}.teacher_profiles tp
			ON tp.organization_id = r.organization_id
			AND tp.customer_id = tme.customer_id
		LEFT JOIN ${schema}.festival_customers tc
			ON tc.organization_id = r.organization_id
			AND tc.id = tme.customer_id
		LEFT JOIN ${schema}.schedule_versions sv
			ON sv.organization_id = r.organization_id
			AND sv.festival_id = r.festival_id
			AND sv.status = 'published'
		LEFT JOIN ${schema}.schedule_assignments sa
			ON sa.schedule_version_id = sv.id
			AND sa.class_registration_id = r.id
			AND r.state = 'registered'
		LEFT JOIN ${schema}.rooms rm
			ON rm.id = sa.room_id
			AND rm.organization_id = sa.organization_id
			AND rm.festival_id = sa.festival_id
		WHERE r.organization_id = $1
		  AND (r.state = 'registered' OR (r.state = 'withdrawn' AND r.registered_at IS NOT NULL))
		  AND ($3::text IS NULL OR r.festival_id = $3)
		ORDER BY f.name ASC, d.display_name ASC NULLS LAST, fc.display_name ASC, ch.display_name ASC, r.id ASC`,
		[organizationId, customerId, festivalId ?? null],
	)) as RawRegistrationReportRow[];
}

export async function queryProfessionalRegistrationReportSql(
	schemaName: string,
	organizationId: string,
	customerId: string,
	role: "teacher" | "accompanist",
	festivalId?: string,
): Promise<RawRegistrationReportRow[]> {
	const schema = postgresSchemaName(schemaName);
	return role === "teacher"
		? queryTeacherRegistrationReportSql(
				schema,
				organizationId,
				customerId,
				festivalId,
			)
		: queryAccompanistRegistrationReportSql(
				schema,
				organizationId,
				customerId,
				festivalId,
			);
}
