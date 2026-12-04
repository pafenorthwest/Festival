import { describe, expect, it } from "bun:test";
import * as commonIndex from "../src/index.js";
import {
	chunkScheduleAssignmentRows,
	type EligibleRosterRow,
	formatConfiguredAgeBand,
	formatPublishedSectionStart,
	formatSavedAvailabilitySummary,
	isEnsembleClassSubtype,
	parseCsvRfc4180,
	parseFestivalLocalDateTime,
	parseScheduleAssignmentCsv,
	SCHEDULE_ASSIGNMENT_CSV_HEADERS,
	SCHEDULE_IMPORT_MAX_CHUNK_BYTES,
	SCHEDULE_IMPORT_MAX_ROWS_PER_CHUNK,
	SCHEDULE_ROSTER_CSV_HEADERS,
	SCHEDULE_VERSION_STATUSES,
	type ScheduleAssignmentInputRow,
	serializeEligibleRosterCsv,
} from "../src/scheduling.js";

function makeRosterRow(
	overrides: Partial<EligibleRosterRow> = {},
): EligibleRosterRow {
	return {
		registrationId: "reg-101",
		divisionName: "Piano",
		className: "Junior Solo A",
		classTypeName: "Solo",
		ageBand: "8-10",
		durationMinutes: 10,
		studentName: "Ada Lovelace",
		teacherName: "Franz Liszt",
		accompanistName: "Clara Schumann",
		studentAvailabilityStatus: "Saved",
		studentAvailability: "2026-05-02: 8:00-11:00",
		accompanistAvailabilityStatus: "Saved",
		accompanistAvailability: "2026-05-02: 9:00-12:00",
		...overrides,
	};
}

describe("scheduling shared helpers", () => {
	it("exports constants and functions from barrel index", () => {
		expect(SCHEDULE_VERSION_STATUSES).toEqual([
			"draft",
			"published",
			"superseded",
		]);
		expect(SCHEDULE_ROSTER_CSV_HEADERS).toHaveLength(13);
		expect(SCHEDULE_ASSIGNMENT_CSV_HEADERS).toEqual([
			"Registration ID",
			"Section Start",
			"Room",
		]);
		expect(SCHEDULE_IMPORT_MAX_CHUNK_BYTES).toBe(48 * 1024);
		expect(SCHEDULE_IMPORT_MAX_ROWS_PER_CHUNK).toBe(200);
		expect(commonIndex.parseCsvRfc4180).toBe(parseCsvRfc4180);
		expect(commonIndex.serializeEligibleRosterCsv).toBe(
			serializeEligibleRosterCsv,
		);
		expect(commonIndex.chunkScheduleAssignmentRows).toBe(
			chunkScheduleAssignmentRows,
		);
	});

	it("identifies ensemble class subtypes", () => {
		expect(isEnsembleClassSubtype({ collaborative: true })).toBe(true);
		expect(isEnsembleClassSubtype({ normalizedName: "ensemble" })).toBe(true);
		expect(isEnsembleClassSubtype({ normalizedName: "  ENSEMBLE " })).toBe(
			true,
		);
		expect(isEnsembleClassSubtype({ displayName: "Ensemble" })).toBe(true);
		expect(
			isEnsembleClassSubtype({
				collaborative: false,
				normalizedName: "solo",
				displayName: "Solo",
			}),
		).toBe(false);
		expect(
			isEnsembleClassSubtype({
				collaborative: false,
				normalizedName: "concerto",
				displayName: "Concerto",
			}),
		).toBe(false);
		expect(isEnsembleClassSubtype(null)).toBe(false);
		expect(isEnsembleClassSubtype(undefined)).toBe(false);
	});

	it("formats configured age bands", () => {
		expect(formatConfiguredAgeBand(8, 10)).toBe("8-10");
		expect(formatConfiguredAgeBand(12, null)).toBe("12+");
		expect(formatConfiguredAgeBand(undefined, 10)).toBe("Up to 10");
		expect(formatConfiguredAgeBand(null, undefined)).toBe("All ages");
	});

	it("formats saved availability summaries with contiguous ranges", () => {
		expect(formatSavedAvailabilitySummary([])).toBe("");
		expect(
			formatSavedAvailabilitySummary([
				{ festivalDate: "2026-05-03", availableHours: [] },
				{
					festivalDate: "2026-05-02",
					availableHours: [14, 8, 9, 10, 15, 16, 9],
				},
			]),
		).toBe("2026-05-02: 8:00-11:00, 14:00-17:00; 2026-05-03: none");
	});

	it("serializes eligible roster CSV with CRLF and formula neutralization", () => {
		const csv = serializeEligibleRosterCsv([
			makeRosterRow({
				studentName: '=HYPERLINK("http://evil.example","click")',
				teacherName: "Smith, Jane",
				className: 'Sonata "A"',
			}),
		]);
		const lines = csv.split("\r\n");
		expect(lines).toHaveLength(3);
		expect(lines[0]).toBe(SCHEDULE_ROSTER_CSV_HEADERS.join(","));
		expect(lines[1]).toContain(
			`"'=HYPERLINK(""http://evil.example"",""click"")"`,
		);
		expect(lines[1]).toContain('"Smith, Jane"');
		expect(lines[1]).toContain('"Sonata ""A"""');
		expect(lines[2]).toBe("");
	});

	it("parses RFC 4180 CSV with BOM, quotes, embedded commas/newlines, and line endings", () => {
		const raw =
			'\uFEFF"Registration ID","Section Start","Room"\r\n' +
			'reg-1,"2026-05-02 09:30","Recital Hall, ""North"""\r\n' +
			'reg-2,"2026-05-02 10:00","Line 1\nLine 2"\n' +
			"reg-3,2026-05-02 11:00,Studio B\r";

		const parsed = parseCsvRfc4180(raw);
		expect(parsed.error).toBeNull();
		expect(parsed.rows).toEqual([
			["Registration ID", "Section Start", "Room"],
			["reg-1", "2026-05-02 09:30", 'Recital Hall, "North"'],
			["reg-2", "2026-05-02 10:00", "Line 1\nLine 2"],
			["reg-3", "2026-05-02 11:00", "Studio B"],
		]);
	});

	it("reports RFC 4180 CSV parse errors for malformed quotes", () => {
		expect(parseCsvRfc4180('a,"unclosed\nb,c').error).toContain("Unclosed");
		expect(parseCsvRfc4180('a,"ok"extra,c').error).toContain(
			"after closing quote",
		);
		expect(parseCsvRfc4180('a,bad"quote,c').error).toContain("unquoted");
	});

	it("parses schedule assignment CSV aliases, skips blank lines, and preserves row numbers", () => {
		const csv =
			"  REGISTRATION_ID , section_start_local , Room_Name \r\n" +
			"reg-1,2026-05-02 09:30,Hall A\r\n" +
			" , , \r\n" +
			"reg-2,2026-05-02T10:15,Hall B\r\n";

		const result = parseScheduleAssignmentCsv(csv);
		expect(result.issues).toEqual([]);
		expect(result.rows).toEqual([
			{
				rowNumber: 2,
				registrationId: "reg-1",
				sectionStart: "2026-05-02 09:30",
				room: "Hall A",
			},
			{
				rowNumber: 4,
				registrationId: "reg-2",
				sectionStart: "2026-05-02T10:15",
				room: "Hall B",
			},
		]);
	});

	it("reports missing required headers and parse errors in assignment CSV", () => {
		const missing = parseScheduleAssignmentCsv("Registration ID,Room\nreg-1,A");
		expect(missing.rows).toEqual([]);
		expect(missing.issues).toEqual([
			{
				rowNumber: 1,
				registrationId: null,
				field: "sectionStart",
				code: "missing_column",
				message: 'Missing required column: "Section Start".',
			},
		]);

		const broken = parseScheduleAssignmentCsv(
			'Registration ID,Section Start,Room\n"reg-1',
		);
		expect(broken.rows).toEqual([]);
		expect(broken.issues[0]?.code).toBe("csv_parse_error");
		expect(broken.issues[0]?.field).toBe("csv");
	});

	it("parses festival local datetimes and rejects invalid dates and DST gaps", () => {
		const validSpace = parseFestivalLocalDateTime(
			"2026-05-02 09:30",
			"America/Los_Angeles",
		);
		expect(validSpace).not.toBeNull();
		expect(validSpace?.normalizedLocal).toBe("2026-05-02 09:30");
		expect(validSpace?.calendarDate).toBe("2026-05-02");
		expect(validSpace?.utcDate.toISOString()).toBe("2026-05-02T16:30:00.000Z");

		const validT = parseFestivalLocalDateTime(
			"2026-05-02T14:05",
			"America/Los_Angeles",
		);
		expect(validT?.normalizedLocal).toBe("2026-05-02 14:05");
		expect(validT?.utcDate.toISOString()).toBe("2026-05-02T21:05:00.000Z");

		// Invalid calendar dates and times
		expect(
			parseFestivalLocalDateTime("2026-02-30 09:00", "America/Los_Angeles"),
		).toBeNull();
		expect(
			parseFestivalLocalDateTime("2026-05-02 24:00", "America/Los_Angeles"),
		).toBeNull();
		expect(
			parseFestivalLocalDateTime("2026-05-02 09:60", "America/Los_Angeles"),
		).toBeNull();
		expect(
			parseFestivalLocalDateTime("2026-05-02 09:00", "Not/A_Timezone"),
		).toBeNull();

		// Spring-forward DST gap in America/Los_Angeles (2026-03-08 02:00 -> 03:00)
		expect(
			parseFestivalLocalDateTime("2026-03-08 02:30", "America/Los_Angeles"),
		).toBeNull();
	});

	it("formats published section start deterministically", () => {
		expect(
			formatPublishedSectionStart("2026-05-02 09:30", "America/Los_Angeles"),
		).toBe("May 2, 2026, 9:30 AM");
		expect(
			formatPublishedSectionStart("2026-05-02T14:05", "America/Los_Angeles"),
		).toBe("May 2, 2026, 2:05 PM");
		expect(
			formatPublishedSectionStart("not-a-date", "America/Los_Angeles"),
		).toBe("not-a-date");
	});

	it("chunks assignment rows within UTF-8 byte and row limits", () => {
		expect(chunkScheduleAssignmentRows([])).toEqual([]);

		const rows: ScheduleAssignmentInputRow[] = Array.from(
			{ length: 12 },
			(_, idx) => ({
				rowNumber: idx + 2,
				registrationId: `reg-${idx + 1}`,
				sectionStart: "2026-05-02 09:30",
				room: `Recital Hall Café ${idx + 1}`,
			}),
		);

		const maxBytes = 320;
		const chunks = chunkScheduleAssignmentRows(rows, maxBytes, 5);
		const encoder = new TextEncoder();

		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.flat()).toEqual(rows);
		for (const chunk of chunks) {
			expect(chunk.length).toBeLessThanOrEqual(5);
			const payloadBytes = encoder.encode(
				JSON.stringify({ rows: chunk }),
			).length;
			expect(payloadBytes).toBeLessThanOrEqual(maxBytes);
		}
	});
});
