import { isValidIanaTimezone } from "./organization.js";

export {
	chunkScheduleAssignmentRows,
	parseCsvRfc4180,
	parseScheduleAssignmentCsv,
	SCHEDULE_ASSIGNMENT_CSV_HEADERS,
	SCHEDULE_IMPORT_MAX_CHUNK_BYTES,
	SCHEDULE_IMPORT_MAX_ROWS_PER_CHUNK,
	SCHEDULE_ROSTER_CSV_HEADERS,
	serializeEligibleRosterCsv,
} from "./scheduling-csv.js";

export const SCHEDULE_VERSION_STATUSES = [
	"draft",
	"published",
	"superseded",
] as const;

export type ScheduleVersionStatus = (typeof SCHEDULE_VERSION_STATUSES)[number];

export type ScheduleAvailabilityStatus = "Saved" | "Missing" | "Not applicable";

export interface EligibleRosterRow {
	registrationId: string;
	divisionName: string;
	className: string;
	classTypeName: string;
	ageBand: string;
	durationMinutes: number;
	studentName: string;
	teacherName: string;
	accompanistName: string;
	studentAvailabilityStatus: Exclude<
		ScheduleAvailabilityStatus,
		"Not applicable"
	>;
	studentAvailability: string;
	accompanistAvailabilityStatus: ScheduleAvailabilityStatus;
	accompanistAvailability: string;
}

export interface ScheduleAssignmentInputRow {
	rowNumber: number;
	registrationId: string;
	sectionStart: string;
	room: string;
}

export type ScheduleValidationIssueCode =
	| "csv_parse_error"
	| "missing_column"
	| "missing_registration_id"
	| "missing_section_start"
	| "missing_room"
	| "unknown_registration"
	| "duplicate_registration"
	| "ensemble_excluded"
	| "ineligible_registration"
	| "invalid_section_start"
	| "outside_festival_dates"
	| "invalid_room";

export interface ScheduleValidationIssue {
	rowNumber: number;
	registrationId: string | null;
	field: "csv" | "registrationId" | "sectionStart" | "room";
	code: ScheduleValidationIssueCode;
	message: string;
}

export interface ScheduleVersionSummary {
	id: string;
	organizationId: string;
	festivalId: string;
	versionNumber: number;
	status: ScheduleVersionStatus;
	sourceFilename: string | null;
	assignmentCount: number;
	stagedRowCount: number;
	createdByUid: string;
	publishedByUid: string | null;
	createdAt: string;
	updatedAt: string;
	publishedAt: string | null;
	supersededAt: string | null;
}

export interface ScheduleDryRunResult {
	versionId: string;
	versionNumber: number;
	valid: boolean;
	totalRows: number;
	validRowCount: number;
	issues: ScheduleValidationIssue[];
}

export interface ScheduleVersionsResponse {
	festivalId: string;
	festivalShortName: string;
	timezone: string;
	activePublishedVersionId: string | null;
	versions: ScheduleVersionSummary[];
}

export function isEnsembleClassSubtype(
	subtype:
		| {
				collaborative?: boolean | null;
				normalizedName?: string | null;
				displayName?: string | null;
		  }
		| null
		| undefined,
): boolean {
	if (!subtype) return false;
	if (subtype.collaborative === true) return true;
	const normalized = subtype.normalizedName?.trim().toLowerCase();
	if (normalized === "ensemble") return true;
	const display = subtype.displayName?.trim().toLowerCase();
	return display === "ensemble";
}

export function formatConfiguredAgeBand(
	minimumAge: number | null | undefined,
	maximumAge: number | null | undefined,
): string {
	const hasMin = typeof minimumAge === "number" && Number.isFinite(minimumAge);
	const hasMax = typeof maximumAge === "number" && Number.isFinite(maximumAge);
	if (hasMin && hasMax) return `${minimumAge}-${maximumAge}`;
	if (hasMin) return `${minimumAge}+`;
	if (hasMax) return `Up to ${maximumAge}`;
	return "All ages";
}

function formatHourRanges(hours: readonly number[]): string {
	const sorted = [...new Set(hours.filter((h) => Number.isInteger(h)))].sort(
		(a, b) => a - b,
	);
	if (sorted.length === 0) return "none";
	const ranges: string[] = [];
	let start = sorted[0];
	let end = sorted[0];
	for (let i = 1; i < sorted.length; i++) {
		const hour = sorted[i];
		if (hour === end + 1) {
			end = hour;
		} else {
			ranges.push(`${start}:00-${end + 1}:00`);
			start = hour;
			end = hour;
		}
	}
	ranges.push(`${start}:00-${end + 1}:00`);
	return ranges.join(", ");
}

export function formatSavedAvailabilitySummary(
	days: ReadonlyArray<{
		festivalDate: string;
		availableHours: readonly number[];
	}>,
): string {
	if (days.length === 0) return "";
	const ordered = [...days].sort((a, b) =>
		a.festivalDate.localeCompare(b.festivalDate),
	);
	return ordered
		.map(
			(day) => `${day.festivalDate}: ${formatHourRanges(day.availableHours)}`,
		)
		.join("; ");
}

const FESTIVAL_LOCAL_DATETIME_PATTERN =
	/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

function isValidCalendarDate(
	year: number,
	month: number,
	day: number,
): boolean {
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;
	const utc = new Date(Date.UTC(year, month - 1, day));
	return (
		!Number.isNaN(utc.getTime()) &&
		utc.getUTCFullYear() === year &&
		utc.getUTCMonth() === month - 1 &&
		utc.getUTCDate() === day
	);
}

function getWallClockAsUtcMs(dtf: Intl.DateTimeFormat, date: Date): number {
	const parts = dtf.formatToParts(date);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parts.find((p) => p.type === type)?.value);
	return Date.UTC(
		part("year"),
		part("month") - 1,
		part("day"),
		part("hour"),
		part("minute"),
		0,
		0,
	);
}

export function parseFestivalLocalDateTime(
	value: string,
	timezone: string,
): { normalizedLocal: string; calendarDate: string; utcDate: Date } | null {
	const trimmed = value.trim();
	if (!trimmed || !isValidIanaTimezone(timezone)) return null;
	const match = FESTIVAL_LOCAL_DATETIME_PATTERN.exec(trimmed);
	if (!match) return null;

	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const hour = Number(match[4]);
	const minute = Number(match[5]);
	if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59) {
		return null;
	}

	const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
	const dtf = new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	});

	let guessMs = targetUtcMs;
	for (let i = 0; i < 4; i++) {
		const diff = getWallClockAsUtcMs(dtf, new Date(guessMs)) - targetUtcMs;
		if (diff === 0) break;
		guessMs -= diff;
	}
	const utcDate = new Date(guessMs);
	if (getWallClockAsUtcMs(dtf, utcDate) !== targetUtcMs) return null;

	const calendarDate = `${match[1]}-${match[2]}-${match[3]}`;
	return {
		normalizedLocal: `${calendarDate} ${match[4]}:${match[5]}`,
		calendarDate,
		utcDate,
	};
}

export function formatPublishedSectionStart(
	sectionStartLocal: string,
	timezone: string,
): string {
	const parsed = parseFestivalLocalDateTime(sectionStartLocal, timezone);
	if (!parsed) return sectionStartLocal.trim();
	return new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		month: "short",
		day: "numeric",
		year: "numeric",
		hour: "numeric",
		minute: "2-digit",
		hour12: true,
	})
		.format(parsed.utcDate)
		.replace(/[\u00a0\u202f]/g, " ");
}
