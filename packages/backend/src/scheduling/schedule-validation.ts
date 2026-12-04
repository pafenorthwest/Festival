import {
	type ClassRegistrationState,
	isEnsembleClassSubtype,
	parseFestivalLocalDateTime,
	type ScheduleAssignmentInputRow,
	type ScheduleValidationIssue,
} from "@festival/common";
import type { ResolvedScheduleAssignment } from "./schedule-repository.js";

export interface ScheduleRegistrationSnapshot {
	id: string;
	state: ClassRegistrationState;
	subtype: {
		collaborative: boolean;
		normalizedName?: string | null;
		displayName: string;
	} | null;
}

export interface ValidateScheduleAssignmentRowsInput {
	rows: readonly ScheduleAssignmentInputRow[];
	registrationsById: ReadonlyMap<string, ScheduleRegistrationSnapshot>;
	rooms: readonly { id: string; name: string }[];
	festivalStartDate: string;
	festivalEndDate: string;
	timezone: string;
}

interface RoomLookups {
	byId: Map<string, { id: string; name: string }>;
	byNormalizedName: Map<string, { id: string; name: string }>;
	ambiguousNormalizedNames: Set<string>;
}

function buildRoomLookups(
	rooms: readonly { id: string; name: string }[],
): RoomLookups {
	const byId = new Map<string, { id: string; name: string }>();
	const byNormalizedName = new Map<string, { id: string; name: string }>();
	const ambiguousNormalizedNames = new Set<string>();
	for (const room of rooms) {
		byId.set(room.id, room);
		const normalized = room.name.trim().toLowerCase();
		if (!normalized) continue;
		if (ambiguousNormalizedNames.has(normalized)) continue;
		if (byNormalizedName.has(normalized)) {
			byNormalizedName.delete(normalized);
			ambiguousNormalizedNames.add(normalized);
		} else {
			byNormalizedName.set(normalized, room);
		}
	}
	return { byId, byNormalizedName, ambiguousNormalizedNames };
}

function validateRegistrationField(
	rowNumber: number,
	registrationId: string,
	seenRegistrationIds: Set<string>,
	registrationsById: ReadonlyMap<string, ScheduleRegistrationSnapshot>,
	issues: ScheduleValidationIssue[],
): boolean {
	if (!registrationId) {
		issues.push({
			rowNumber,
			registrationId: null,
			field: "registrationId",
			code: "missing_registration_id",
			message: "Registration ID is required.",
		});
		return false;
	}
	if (seenRegistrationIds.has(registrationId)) {
		issues.push({
			rowNumber,
			registrationId,
			field: "registrationId",
			code: "duplicate_registration",
			message: `Duplicate registration ID "${registrationId}".`,
		});
		return false;
	}
	seenRegistrationIds.add(registrationId);

	const reg = registrationsById.get(registrationId);
	if (!reg) {
		issues.push({
			rowNumber,
			registrationId,
			field: "registrationId",
			code: "unknown_registration",
			message: `Registration "${registrationId}" was not found for this festival.`,
		});
		return false;
	}
	if (isEnsembleClassSubtype(reg.subtype)) {
		issues.push({
			rowNumber,
			registrationId,
			field: "registrationId",
			code: "ensemble_excluded",
			message:
				"Ensemble registrations are excluded from Solo & Concerto scheduling.",
		});
		return false;
	}
	if (reg.state !== "registered") {
		issues.push({
			rowNumber,
			registrationId,
			field: "registrationId",
			code: "ineligible_registration",
			message: `Registration is ${reg.state} and not eligible for scheduling.`,
		});
		return false;
	}
	return true;
}

function validateSectionStartField(
	rowNumber: number,
	registrationId: string | null,
	sectionStart: string,
	festivalStartDate: string,
	festivalEndDate: string,
	timezone: string,
	issues: ScheduleValidationIssue[],
): { normalizedLocal: string; utcDate: Date } | null {
	if (!sectionStart) {
		issues.push({
			rowNumber,
			registrationId,
			field: "sectionStart",
			code: "missing_section_start",
			message: "Section Start is required.",
		});
		return null;
	}
	const parsed = parseFestivalLocalDateTime(sectionStart, timezone);
	if (!parsed) {
		issues.push({
			rowNumber,
			registrationId,
			field: "sectionStart",
			code: "invalid_section_start",
			message: `Invalid Section Start "${sectionStart}". Expected YYYY-MM-DD HH:MM in ${timezone}.`,
		});
		return null;
	}
	if (
		parsed.calendarDate < festivalStartDate ||
		parsed.calendarDate > festivalEndDate
	) {
		issues.push({
			rowNumber,
			registrationId,
			field: "sectionStart",
			code: "outside_festival_dates",
			message: `Section Start date ${parsed.calendarDate} is outside festival dates (${festivalStartDate} to ${festivalEndDate}).`,
		});
		return null;
	}
	return { normalizedLocal: parsed.normalizedLocal, utcDate: parsed.utcDate };
}

function validateRoomField(
	rowNumber: number,
	registrationId: string | null,
	roomRaw: string,
	roomLookups: RoomLookups,
	issues: ScheduleValidationIssue[],
): { id: string; name: string } | null {
	if (!roomRaw) {
		issues.push({
			rowNumber,
			registrationId,
			field: "room",
			code: "missing_room",
			message: "Room is required.",
		});
		return null;
	}
	const byIdMatch = roomLookups.byId.get(roomRaw);
	if (byIdMatch) return byIdMatch;

	const normalized = roomRaw.toLowerCase();
	if (roomLookups.ambiguousNormalizedNames.has(normalized)) {
		issues.push({
			rowNumber,
			registrationId,
			field: "room",
			code: "invalid_room",
			message: `Room "${roomRaw}" matches multiple configured festival rooms. Use the Room ID or disambiguate room names.`,
		});
		return null;
	}

	const matched = roomLookups.byNormalizedName.get(normalized);
	if (!matched) {
		issues.push({
			rowNumber,
			registrationId,
			field: "room",
			code: "invalid_room",
			message: `Room "${roomRaw}" does not match a configured festival room.`,
		});
		return null;
	}
	return matched;
}

export function validateScheduleAssignmentRows(
	input: ValidateScheduleAssignmentRowsInput,
): {
	issues: ScheduleValidationIssue[];
	resolved: ResolvedScheduleAssignment[];
} {
	if (input.rows.length === 0) {
		return {
			issues: [
				{
					rowNumber: 1,
					registrationId: null,
					field: "csv",
					code: "csv_parse_error",
					message: "Assignment CSV must contain at least one row.",
				},
			],
			resolved: [],
		};
	}

	const roomLookups = buildRoomLookups(input.rooms);
	const seenRegistrationIds = new Set<string>();
	const issues: ScheduleValidationIssue[] = [];
	const resolved: ResolvedScheduleAssignment[] = [];

	for (const row of input.rows) {
		const registrationId = row.registrationId.trim();
		const issueRegId = registrationId || null;
		const regOk = validateRegistrationField(
			row.rowNumber,
			registrationId,
			seenRegistrationIds,
			input.registrationsById,
			issues,
		);
		const parsedStart = validateSectionStartField(
			row.rowNumber,
			issueRegId,
			row.sectionStart.trim(),
			input.festivalStartDate,
			input.festivalEndDate,
			input.timezone,
			issues,
		);
		const matchedRoom = validateRoomField(
			row.rowNumber,
			issueRegId,
			row.room.trim(),
			roomLookups,
			issues,
		);

		if (regOk && parsedStart && matchedRoom) {
			resolved.push({
				rowNumber: row.rowNumber,
				classRegistrationId: registrationId,
				roomId: matchedRoom.id,
				sectionStartAt: parsedStart.utcDate,
				sectionStartLocal: parsedStart.normalizedLocal,
			});
		}
	}

	return { issues, resolved };
}
