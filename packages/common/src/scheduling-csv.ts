import { escapeReportCsvCell } from "./registration-report.js";
import type {
	EligibleRosterRow,
	ScheduleAssignmentInputRow,
	ScheduleValidationIssue,
} from "./scheduling.js";

export const SCHEDULE_ROSTER_CSV_HEADERS = [
	"Registration ID",
	"Division",
	"Class",
	"Class Type",
	"Age Band",
	"Duration (min)",
	"Student",
	"Teacher",
	"Accompanist",
	"Student Availability Status",
	"Student Availability",
	"Accompanist Availability Status",
	"Accompanist Availability",
] as const;

export const SCHEDULE_ASSIGNMENT_CSV_HEADERS = [
	"Registration ID",
	"Section Start",
	"Room",
] as const;

export const SCHEDULE_IMPORT_MAX_CHUNK_BYTES = 48 * 1024;
export const SCHEDULE_IMPORT_MAX_ROWS_PER_CHUNK = 200;

function buildEligibleRosterCsvCells(
	row: EligibleRosterRow,
): readonly string[] {
	return [
		row.registrationId,
		row.divisionName,
		row.className,
		row.classTypeName,
		row.ageBand,
		String(row.durationMinutes),
		row.studentName,
		row.teacherName,
		row.accompanistName,
		row.studentAvailabilityStatus,
		row.studentAvailability,
		row.accompanistAvailabilityStatus,
		row.accompanistAvailability,
	];
}

export function serializeEligibleRosterCsv(
	rows: readonly EligibleRosterRow[],
): string {
	const headerLine = SCHEDULE_ROSTER_CSV_HEADERS.map((cell) =>
		escapeReportCsvCell(cell),
	).join(",");
	const dataLines = rows.map((row) =>
		buildEligibleRosterCsvCells(row)
			.map((cell) => escapeReportCsvCell(cell))
			.join(","),
	);
	return `${[headerLine, ...dataLines].join("\r\n")}\r\n`;
}

interface CsvParserState {
	rows: string[][];
	row: string[];
	field: string;
	inQuotes: boolean;
	justClosedQuote: boolean;
}

function stepQuotedChar(
	text: string,
	index: number,
	state: CsvParserState,
): number {
	const ch = text[index];
	if (ch === '"') {
		if (text[index + 1] === '"') {
			state.field += '"';
			return index + 2;
		}
		state.inQuotes = false;
		state.justClosedQuote = true;
		return index + 1;
	}
	state.field += ch;
	return index + 1;
}

function stepUnquotedChar(
	text: string,
	index: number,
	state: CsvParserState,
): { nextIndex: number; error: string | null } {
	const ch = text[index];
	if (ch === ",") {
		state.row.push(state.field);
		state.field = "";
		state.justClosedQuote = false;
		return { nextIndex: index + 1, error: null };
	}
	if (ch === "\r" || ch === "\n") {
		state.row.push(state.field);
		state.rows.push(state.row);
		state.row = [];
		state.field = "";
		state.justClosedQuote = false;
		const advance = ch === "\r" && text[index + 1] === "\n" ? 2 : 1;
		return { nextIndex: index + advance, error: null };
	}
	if (state.justClosedQuote) {
		return {
			nextIndex: index,
			error: "Unexpected character after closing quote in CSV.",
		};
	}
	if (ch === '"') {
		if (state.field.length === 0) {
			state.inQuotes = true;
			return { nextIndex: index + 1, error: null };
		}
		return {
			nextIndex: index,
			error: "Unexpected quote in unquoted CSV field.",
		};
	}
	state.field += ch;
	return { nextIndex: index + 1, error: null };
}

export function parseCsvRfc4180(input: string): {
	rows: string[][];
	error: string | null;
} {
	const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
	if (text.length === 0) return { rows: [], error: null };

	const state: CsvParserState = {
		rows: [],
		row: [],
		field: "",
		inQuotes: false,
		justClosedQuote: false,
	};

	let index = 0;
	while (index < text.length) {
		if (state.inQuotes) {
			index = stepQuotedChar(text, index, state);
		} else {
			const step = stepUnquotedChar(text, index, state);
			if (step.error) return { rows: [], error: step.error };
			index = step.nextIndex;
		}
	}

	if (state.inQuotes) {
		return { rows: [], error: "Unclosed quoted field in CSV." };
	}
	if (state.field.length > 0 || state.row.length > 0 || state.justClosedQuote) {
		state.row.push(state.field);
		state.rows.push(state.row);
	}
	return { rows: state.rows, error: null };
}

const REGISTRATION_ID_HEADERS = new Set([
	"registration id",
	"registration_id",
	"registrationid",
]);
const SECTION_START_HEADERS = new Set([
	"section start",
	"section_start",
	"sectionstart",
	"section_start_local",
]);
const ROOM_HEADERS = new Set([
	"room",
	"room_name",
	"roomname",
	"room_id",
	"roomid",
]);

function normalizeCsvHeader(header: string): string {
	return header.trim().toLowerCase().replace(/\s+/g, " ");
}

function resolveAssignmentColumns(headers: readonly string[]): {
	registrationIdIndex: number;
	sectionStartIndex: number;
	roomIndex: number;
	issues: ScheduleValidationIssue[];
} {
	const normalized = headers.map(normalizeCsvHeader);
	const registrationIdIndex = normalized.findIndex((h) =>
		REGISTRATION_ID_HEADERS.has(h),
	);
	const sectionStartIndex = normalized.findIndex((h) =>
		SECTION_START_HEADERS.has(h),
	);
	const roomIndex = normalized.findIndex((h) => ROOM_HEADERS.has(h));
	const issues: ScheduleValidationIssue[] = [];

	if (registrationIdIndex < 0) {
		issues.push({
			rowNumber: 1,
			registrationId: null,
			field: "registrationId",
			code: "missing_column",
			message: 'Missing required column: "Registration ID".',
		});
	}
	if (sectionStartIndex < 0) {
		issues.push({
			rowNumber: 1,
			registrationId: null,
			field: "sectionStart",
			code: "missing_column",
			message: 'Missing required column: "Section Start".',
		});
	}
	if (roomIndex < 0) {
		issues.push({
			rowNumber: 1,
			registrationId: null,
			field: "room",
			code: "missing_column",
			message: 'Missing required column: "Room".',
		});
	}
	return { registrationIdIndex, sectionStartIndex, roomIndex, issues };
}

export function parseScheduleAssignmentCsv(csvText: string): {
	rows: ScheduleAssignmentInputRow[];
	issues: ScheduleValidationIssue[];
} {
	const parsed = parseCsvRfc4180(csvText);
	if (parsed.error) {
		return {
			rows: [],
			issues: [
				{
					rowNumber: 1,
					registrationId: null,
					field: "csv",
					code: "csv_parse_error",
					message: parsed.error,
				},
			],
		};
	}
	if (parsed.rows.length === 0) {
		return {
			rows: [],
			issues: [
				{
					rowNumber: 1,
					registrationId: null,
					field: "csv",
					code: "missing_column",
					message: "CSV is empty and missing required headers.",
				},
			],
		};
	}

	const columns = resolveAssignmentColumns(parsed.rows[0]);
	if (columns.issues.length > 0) {
		return { rows: [], issues: columns.issues };
	}

	const rows: ScheduleAssignmentInputRow[] = [];
	for (let i = 1; i < parsed.rows.length; i++) {
		const cells = parsed.rows[i];
		if (cells.every((cell) => cell.trim().length === 0)) continue;
		rows.push({
			rowNumber: i + 1,
			registrationId: (cells[columns.registrationIdIndex] ?? "").trim(),
			sectionStart: (cells[columns.sectionStartIndex] ?? "").trim(),
			room: (cells[columns.roomIndex] ?? "").trim(),
		});
	}
	return { rows, issues: [] };
}

const CHUNK_WRAPPER_BYTES = new TextEncoder().encode('{"rows":[]}').length;

export function chunkScheduleAssignmentRows(
	rows: readonly ScheduleAssignmentInputRow[],
	maxBytes = SCHEDULE_IMPORT_MAX_CHUNK_BYTES,
	maxRows = SCHEDULE_IMPORT_MAX_ROWS_PER_CHUNK,
): ScheduleAssignmentInputRow[][] {
	if (rows.length === 0) return [];
	const encoder = new TextEncoder();
	const effectiveMaxRows = Math.max(1, Math.floor(maxRows));
	const chunks: ScheduleAssignmentInputRow[][] = [];
	let current: ScheduleAssignmentInputRow[] = [];
	let currentBytes = CHUNK_WRAPPER_BYTES;

	for (const row of rows) {
		const rowBytes = encoder.encode(JSON.stringify(row)).length;
		const separatorBytes = current.length > 0 ? 1 : 0;
		const nextBytes = currentBytes + separatorBytes + rowBytes;
		if (
			current.length > 0 &&
			(current.length >= effectiveMaxRows || nextBytes > maxBytes)
		) {
			chunks.push(current);
			current = [row];
			currentBytes = CHUNK_WRAPPER_BYTES + rowBytes;
		} else {
			current.push(row);
			currentBytes = nextBytes;
		}
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}
