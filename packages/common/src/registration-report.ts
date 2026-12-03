import type { ClassRegistrationState } from "./class-registration-lifecycle.js";

export const REGISTRATION_REPORT_ROLES = [
	"parent",
	"teacher",
	"accompanist",
] as const;

export type RegistrationReportRole = (typeof REGISTRATION_REPORT_ROLES)[number];

export function isRegistrationReportRole(
	value: unknown,
): value is RegistrationReportRole {
	return (
		typeof value === "string" &&
		REGISTRATION_REPORT_ROLES.includes(value as RegistrationReportRole)
	);
}

export const SCHEDULE_NOT_YET_AVAILABLE = "Not yet available";
export const ACCOMPANIST_NOT_ASSIGNED = "Not assigned";

export const REGISTRATION_REPORT_CSV_HEADERS = [
	"Student",
	"Division",
	"Class",
	"Status",
	"Accompanist",
	"Class time",
	"Room",
] as const;

export interface RegistrationReportRow {
	registrationId: string;
	festivalId: string;
	festivalShortName: string;
	festivalName: string;
	divisionId: string | null;
	divisionName: string;
	classId: string;
	className: string;
	studentName: string;
	state: Exclude<ClassRegistrationState, "discarded">;
	statusLabel: string;
	accompanistName: string | null;
	teacherName: string | null;
	classTime: string;
	room: string;
	isCollaborativeDraft: boolean;
	repertoireSummary: string[];
	queuedAt: string | null;
	offeredAt: string | null;
	registeredAt: string | null;
	withdrawnAt: string | null;
}

export interface RegistrationReportResponse {
	role: RegistrationReportRole;
	availableRoles: RegistrationReportRole[];
	festivalShortName: string | null;
	rows: RegistrationReportRow[];
}

const REGISTRATION_REPORT_STATUS_LABELS: Record<
	Exclude<ClassRegistrationState, "discarded">,
	string
> = {
	draft: "Collaborative Draft",
	waitlist: "Waitlist",
	available_for_registration: "Available for Registration",
	registered: "Registered",
	withdrawn: "Withdrawn",
};

export function formatRegistrationReportStatus(
	state: Exclude<ClassRegistrationState, "discarded">,
): string {
	return REGISTRATION_REPORT_STATUS_LABELS[state];
}

export function formatReportAccompanist(
	accompanistName: string | null | undefined,
): string {
	const trimmed = accompanistName?.trim();
	return trimmed && trimmed.length > 0 ? trimmed : ACCOMPANIST_NOT_ASSIGNED;
}

const FORMULA_TRIGGER_PATTERN = /^(?:[=+\-@\t\r]|\s+[=+\-@])/;

export function neutralizeSpreadsheetFormula(value: string): string {
	if (value.length === 0) return value;
	return FORMULA_TRIGGER_PATTERN.test(value) ? `'${value}` : value;
}

export function escapeReportCsvCell(value: string): string {
	const safe = neutralizeSpreadsheetFormula(value);
	if (safe.length === 0) return "";
	const needsQuoting =
		safe.includes('"') ||
		safe.includes(",") ||
		safe.includes("\n") ||
		safe.includes("\r") ||
		safe.trim() !== safe;
	return needsQuoting ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function buildRegistrationReportCsvCells(
	row: RegistrationReportRow,
): readonly string[] {
	return [
		row.studentName,
		row.divisionName,
		row.className,
		row.statusLabel,
		formatReportAccompanist(row.accompanistName),
		row.classTime,
		row.room,
	];
}

export function serializeRegistrationReportCsv(
	rows: readonly RegistrationReportRow[],
): string {
	const headerLine = REGISTRATION_REPORT_CSV_HEADERS.map((cell) =>
		escapeReportCsvCell(cell),
	).join(",");
	const dataLines = rows.map((row) =>
		buildRegistrationReportCsvCells(row)
			.map((cell) => escapeReportCsvCell(cell))
			.join(","),
	);
	return `${[headerLine, ...dataLines].join("\r\n")}\r\n`;
}
