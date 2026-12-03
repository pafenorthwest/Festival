import { describe, expect, it } from "bun:test";
import * as commonIndex from "../src/index.js";
import {
	ACCOMPANIST_NOT_ASSIGNED,
	buildRegistrationReportCsvCells,
	escapeReportCsvCell,
	formatRegistrationReportStatus,
	formatReportAccompanist,
	isRegistrationReportRole,
	neutralizeSpreadsheetFormula,
	REGISTRATION_REPORT_CSV_HEADERS,
	REGISTRATION_REPORT_ROLES,
	type RegistrationReportRow,
	SCHEDULE_NOT_YET_AVAILABLE,
	serializeRegistrationReportCsv,
} from "../src/registration-report.js";

function makeRow(
	overrides: Partial<RegistrationReportRow> = {},
): RegistrationReportRow {
	return {
		registrationId: "reg-1",
		festivalId: "fest-1",
		festivalShortName: "2026-spring",
		festivalName: "Spring Festival 2026",
		divisionId: "div-1",
		divisionName: "Piano",
		classId: "class-1",
		className: "Junior Solo A",
		studentName: "Ada Lovelace",
		state: "registered",
		statusLabel: formatRegistrationReportStatus("registered"),
		accompanistName: "Clara Schumann",
		teacherName: "Franz Liszt",
		classTime: SCHEDULE_NOT_YET_AVAILABLE,
		room: SCHEDULE_NOT_YET_AVAILABLE,
		isCollaborativeDraft: false,
		repertoireSummary: ["Sonata No. 1"],
		queuedAt: "2026-01-01T00:00:00.000Z",
		offeredAt: "2026-01-02T00:00:00.000Z",
		registeredAt: "2026-01-03T00:00:00.000Z",
		withdrawnAt: null,
		...overrides,
	};
}

describe("registration report shared helpers", () => {
	it("exports constants, guards, and helpers from barrel index", () => {
		expect(REGISTRATION_REPORT_ROLES).toEqual([
			"parent",
			"teacher",
			"accompanist",
		]);
		expect(isRegistrationReportRole("parent")).toBe(true);
		expect(isRegistrationReportRole("teacher")).toBe(true);
		expect(isRegistrationReportRole("accompanist")).toBe(true);
		expect(isRegistrationReportRole("admin")).toBe(false);
		expect(isRegistrationReportRole(null)).toBe(false);
		expect(commonIndex.serializeRegistrationReportCsv).toBe(
			serializeRegistrationReportCsv,
		);
		expect(commonIndex.REGISTRATION_REPORT_CSV_HEADERS).toEqual(
			REGISTRATION_REPORT_CSV_HEADERS,
		);
	});

	it("formats all non-discarded registration states", () => {
		expect(formatRegistrationReportStatus("draft")).toBe("Collaborative Draft");
		expect(formatRegistrationReportStatus("waitlist")).toBe("Waitlist");
		expect(formatRegistrationReportStatus("available_for_registration")).toBe(
			"Available for Registration",
		);
		expect(formatRegistrationReportStatus("registered")).toBe("Registered");
		expect(formatRegistrationReportStatus("withdrawn")).toBe("Withdrawn");
	});

	it("formats accompanist names with fallback", () => {
		expect(formatReportAccompanist(null)).toBe(ACCOMPANIST_NOT_ASSIGNED);
		expect(formatReportAccompanist(undefined)).toBe(ACCOMPANIST_NOT_ASSIGNED);
		expect(formatReportAccompanist("")).toBe(ACCOMPANIST_NOT_ASSIGNED);
		expect(formatReportAccompanist("   ")).toBe(ACCOMPANIST_NOT_ASSIGNED);
		expect(formatReportAccompanist("  Clara Schumann  ")).toBe(
			"Clara Schumann",
		);
	});

	it("neutralizes spreadsheet formula injection triggers", () => {
		expect(neutralizeSpreadsheetFormula("=1+1")).toBe("'=1+1");
		expect(neutralizeSpreadsheetFormula("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
		expect(neutralizeSpreadsheetFormula("-10")).toBe("'-10");
		expect(neutralizeSpreadsheetFormula("@SUM(A1)")).toBe("'@SUM(A1)");
		expect(neutralizeSpreadsheetFormula("\tcmd")).toBe("'\tcmd");
		expect(neutralizeSpreadsheetFormula("\rcmd")).toBe("'\rcmd");
		expect(neutralizeSpreadsheetFormula("  =1+1")).toBe("'  =1+1");
		expect(neutralizeSpreadsheetFormula("\n=1+1")).toBe("'\n=1+1");
		expect(neutralizeSpreadsheetFormula("Ada Lovelace")).toBe("Ada Lovelace");
		expect(neutralizeSpreadsheetFormula("")).toBe("");
	});

	it("escapes CSV cells per RFC 4180 and neutralizes formulas", () => {
		expect(escapeReportCsvCell("Plain")).toBe("Plain");
		expect(escapeReportCsvCell("Smith, Jane")).toBe('"Smith, Jane"');
		expect(escapeReportCsvCell('Said "hi"')).toBe('"Said ""hi"""');
		expect(escapeReportCsvCell("Line1\nLine2")).toBe('"Line1\nLine2"');
		expect(escapeReportCsvCell("  padded  ")).toBe('"  padded  "');
		expect(escapeReportCsvCell('=HYPERLINK("http://evil.com","click")')).toBe(
			`"'=HYPERLINK(""http://evil.com"",""click"")"`,
		);
		expect(escapeReportCsvCell("\rcmd")).toBe(`"'\rcmd"`);
	});

	it("serializes header and rows with CRLF endings and fallbacks", () => {
		const row = makeRow({
			studentName: "Smith, Ada",
			accompanistName: null,
			classTime: SCHEDULE_NOT_YET_AVAILABLE,
			room: SCHEDULE_NOT_YET_AVAILABLE,
		});

		expect(buildRegistrationReportCsvCells(row)).toEqual([
			"Smith, Ada",
			"Piano",
			"Junior Solo A",
			"Registered",
			ACCOMPANIST_NOT_ASSIGNED,
			SCHEDULE_NOT_YET_AVAILABLE,
			SCHEDULE_NOT_YET_AVAILABLE,
		]);

		const csv = serializeRegistrationReportCsv([row]);
		expect(csv).toBe(
			"Student,Division,Class,Status,Accompanist,Class time,Room\r\n" +
				'"Smith, Ada",Piano,Junior Solo A,Registered,Not assigned,Not yet available,Not yet available\r\n',
		);

		expect(serializeRegistrationReportCsv([])).toBe(
			"Student,Division,Class,Status,Accompanist,Class time,Room\r\n",
		);
	});
});
