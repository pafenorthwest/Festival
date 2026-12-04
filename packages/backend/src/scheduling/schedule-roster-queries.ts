import {
	type AvailabilitySubjectType,
	type ClassRegistrationState,
	type EligibleRosterRow,
	type FestivalRecord,
	formatConfiguredAgeBand,
	isEnsembleClassSubtype,
} from "@festival/common";
import { sql } from "bun";
import { parseAvailabilityHours } from "../customer/customer-availability-repository.js";
import { postgresSchemaName } from "../infra/s09-infra.js";
import type { SqlRunner } from "./schedule-repository.js";
import {
	type AvailabilityDay,
	availabilitySubjectKey,
	compareRosterRows,
	normalizeRosterText,
	resolveAccompanistAvailability,
	resolveStudentAvailability,
	type ScheduleValidationContext,
} from "./schedule-roster-in-memory.js";
import type { ScheduleRegistrationSnapshot } from "./schedule-validation.js";

export {
	loadEligibleRosterRowsInMemory,
	loadValidationContextInMemory,
	type ScheduleRosterDeps,
	type ScheduleValidationContext,
} from "./schedule-roster-in-memory.js";

interface RawEligibleRosterSqlRow {
	registration_id: string;
	child_id: string;
	division_name: string | null;
	class_name: string;
	class_type_name: string | null;
	class_type_normalized: string | null;
	class_type_collaborative: boolean | null;
	minimum_age: number | string;
	maximum_age: number | string;
	performance_minutes: number | string;
	student_name: string;
	teacher_name: string | null;
	accompanist_name: string | null;
	accompanist_customer_id: string | null;
}

interface RawAvailabilitySqlRow {
	organization_id: string;
	festival_id: string;
	customer_id: string;
	subject_type: AvailabilitySubjectType;
	subject_id: string;
	festival_date: string;
	available_hours: unknown;
}

interface RawValidationRegSqlRow {
	id: string;
	state: ClassRegistrationState;
	subtype_collaborative: boolean | null;
	subtype_normalized_name: string | null;
	subtype_display_name: string | null;
}

async function queryAvailabilityBySubjectPostgres(
	schema: string,
	organizationId: string,
	festivalId: string,
): Promise<Map<string, AvailabilityDay[]>> {
	const rows = (await sql.unsafe(
		`SELECT
			organization_id, festival_id, customer_id, subject_type, subject_id,
			festival_date::text AS festival_date, available_hours
		FROM ${schema}.customer_festival_availability
		WHERE organization_id = $1 AND festival_id = $2
		ORDER BY subject_type ASC, subject_id ASC, festival_date ASC`,
		[organizationId, festivalId],
	)) as RawAvailabilitySqlRow[];

	const map = new Map<string, AvailabilityDay[]>();
	for (const row of rows) {
		const hours = parseAvailabilityHours(row.available_hours, {
			organizationId: row.organization_id,
			festivalId: row.festival_id,
			customerId: row.customer_id,
			subjectType: row.subject_type,
			subjectId: row.subject_id,
			festivalDate: row.festival_date,
			rawPayload: row.available_hours,
		});
		const key = availabilitySubjectKey(row.subject_type, row.subject_id);
		const list = map.get(key) ?? [];
		list.push({ festivalDate: row.festival_date, availableHours: hours });
		map.set(key, list);
	}
	return map;
}

export async function loadEligibleRosterRowsPostgres(
	schemaName: string,
	organizationId: string,
	festivalId: string,
): Promise<EligibleRosterRow[]> {
	const schema = postgresSchemaName(schemaName);
	const [rawRows, availabilityBySubject] = await Promise.all([
		sql.unsafe(
			`SELECT
				r.id AS registration_id, r.child_id,
				d.display_name AS division_name, fc.display_name AS class_name,
				rcv.display_name AS class_type_name,
				rcv.normalized_name AS class_type_normalized,
				rcv.collaborative AS class_type_collaborative,
				fc.minimum_age, fc.maximum_age, fc.performance_minutes,
				ch.display_name AS student_name,
				COALESCE(
					NULLIF(BTRIM(tp.display_name), ''),
					NULLIF(BTRIM(tc.name), ''),
					NULLIF(BTRIM(m.registration_snapshot->'teacher'->>'name'), '')
				) AS teacher_name,
				COALESCE(
					NULLIF(BTRIM(ap.display_name), ''),
					NULLIF(BTRIM(ac.name), ''),
					NULLIF(BTRIM(m.registration_snapshot->'accompanist'->>'name'), '')
				) AS accompanist_name,
				ame.customer_id AS accompanist_customer_id
			FROM ${schema}.class_registrations r
			INNER JOIN ${schema}.festival_children ch
				ON ch.id = r.child_id AND ch.organization_id = r.organization_id
			INNER JOIN ${schema}.festival_class_configurations fc
				ON fc.id = r.festival_class_id
				AND fc.organization_id = r.organization_id
				AND fc.festival_id = r.festival_id
			LEFT JOIN ${schema}.registration_catalog_values rcv
				ON rcv.id = fc.class_subtype_id AND rcv.organization_id = r.organization_id
			LEFT JOIN ${schema}.organization_divisions d
				ON d.id = fc.division_id AND d.organization_id = r.organization_id
			LEFT JOIN LATERAL (
				SELECT rm.organization_id, rm.teacher_membership_id, rm.accompanist_membership_id, rm.registration_snapshot
				FROM ${schema}.registration_metadata rm
				WHERE rm.organization_id = r.organization_id AND rm.festival_id = r.festival_id
				  AND (
					rm.class_registration_id = r.id
					OR (rm.class_registration_id IS NULL AND r.checkout_intent_line_id IS NOT NULL AND rm.checkout_intent_line_id = r.checkout_intent_line_id)
				  )
				ORDER BY (rm.class_registration_id IS NOT NULL) DESC, rm.created_at DESC, rm.id DESC
				LIMIT 1
			) m ON TRUE
			LEFT JOIN ${schema}.membership_entitlements tme
				ON tme.id = m.teacher_membership_id AND tme.organization_id = m.organization_id AND tme.entitlement_class = 'teacher_membership'
			LEFT JOIN ${schema}.teacher_profiles tp
				ON tp.organization_id = r.organization_id AND tp.customer_id = tme.customer_id
			LEFT JOIN ${schema}.festival_customers tc
				ON tc.organization_id = r.organization_id AND tc.id = tme.customer_id
			LEFT JOIN ${schema}.membership_entitlements ame
				ON ame.id = m.accompanist_membership_id AND ame.organization_id = m.organization_id AND ame.entitlement_class = 'accompanist_membership'
			LEFT JOIN ${schema}.accompanist_profiles ap
				ON ap.organization_id = r.organization_id AND ap.customer_id = ame.customer_id
			LEFT JOIN ${schema}.festival_customers ac
				ON ac.organization_id = r.organization_id AND ac.id = ame.customer_id
			WHERE r.organization_id = $1 AND r.festival_id = $2 AND r.state = 'registered'
			ORDER BY d.display_name ASC NULLS LAST, fc.display_name ASC, ch.display_name ASC, r.id ASC`,
			[organizationId, festivalId],
		) as Promise<RawEligibleRosterSqlRow[]>,
		queryAvailabilityBySubjectPostgres(schema, organizationId, festivalId),
	]);

	const results: EligibleRosterRow[] = [];
	for (const row of rawRows) {
		if (
			isEnsembleClassSubtype({
				collaborative: row.class_type_collaborative,
				normalizedName: row.class_type_normalized,
				displayName: row.class_type_name,
			})
		) {
			continue;
		}
		const accompanistName = normalizeRosterText(row.accompanist_name);
		const studentAvail = resolveStudentAvailability(
			availabilityBySubject,
			row.child_id,
		);
		const accAvail = resolveAccompanistAvailability(
			availabilityBySubject,
			accompanistName,
			row.accompanist_customer_id,
		);
		results.push({
			registrationId: row.registration_id,
			divisionName: normalizeRosterText(row.division_name),
			className: normalizeRosterText(row.class_name),
			classTypeName: normalizeRosterText(row.class_type_name),
			ageBand: formatConfiguredAgeBand(
				Number(row.minimum_age),
				Number(row.maximum_age),
			),
			durationMinutes: Number(row.performance_minutes),
			studentName: normalizeRosterText(row.student_name),
			teacherName: normalizeRosterText(row.teacher_name),
			accompanistName,
			studentAvailabilityStatus: studentAvail.status,
			studentAvailability: studentAvail.summary,
			accompanistAvailabilityStatus: accAvail.status,
			accompanistAvailability: accAvail.summary,
		});
	}
	return results.sort(compareRosterRows);
}

export async function loadValidationContextPostgres(
	schemaName: string,
	organizationId: string,
	festival: FestivalRecord,
	timezone: string,
	runner?: SqlRunner,
): Promise<ScheduleValidationContext> {
	const schema = postgresSchemaName(schemaName);
	const db: SqlRunner = runner ?? sql;
	// Execute sequentially because `runner` may be a single-connection `sql.begin` transaction handle.
	const regRows = (await db.unsafe(
		`SELECT
			r.id, r.state,
			rcv.collaborative AS subtype_collaborative,
			rcv.normalized_name AS subtype_normalized_name,
			rcv.display_name AS subtype_display_name
		FROM ${schema}.class_registrations r
		LEFT JOIN ${schema}.festival_class_configurations fc
			ON fc.id = r.festival_class_id
			AND fc.organization_id = r.organization_id
			AND fc.festival_id = r.festival_id
		LEFT JOIN ${schema}.registration_catalog_values rcv
			ON rcv.id = fc.class_subtype_id AND rcv.organization_id = r.organization_id
		WHERE r.organization_id = $1 AND r.festival_id = $2`,
		[organizationId, festival.id],
	)) as RawValidationRegSqlRow[];
	const roomRows = (await db.unsafe(
		`SELECT id, name FROM ${schema}.rooms
		WHERE organization_id = $1 AND festival_id = $2
		ORDER BY created_at ASC, id ASC`,
		[organizationId, festival.id],
	)) as Array<{ id: string; name: string }>;

	const registrationsById = new Map<string, ScheduleRegistrationSnapshot>();
	for (const row of regRows) {
		registrationsById.set(row.id, {
			id: row.id,
			state: row.state,
			subtype:
				row.subtype_display_name !== null || row.subtype_collaborative !== null
					? {
							collaborative: Boolean(row.subtype_collaborative),
							normalizedName: row.subtype_normalized_name,
							displayName: row.subtype_display_name ?? "",
						}
					: null,
		});
	}
	return {
		registrationsById,
		rooms: roomRows,
		festivalStartDate: festival.startDate,
		festivalEndDate: festival.endDate,
		timezone,
	};
}
