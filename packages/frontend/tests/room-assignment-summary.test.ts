import { describe, expect, it } from "bun:test";
import type {
	DailyRoomAssignmentsResponse,
	SchedulingCapacityResponse,
} from "@festival/common";
import {
	evaluateSchedulingCapacity,
	schedulingEquipmentFingerprint,
} from "@festival/common";
import {
	formatMinutes,
	summarizeAdjudicationMinutes,
	summarizeAssignmentCoverage,
	withEffectiveSchedulingDates,
} from "../src/pages/room-assignment-summary.js";

const hall = { id: "hall", name: "Hall", pianoConfigurations: [] };
const studio = { id: "studio", name: "Studio", pianoConfigurations: [] };
const catalogClass = {
	id: "solo",
	displayName: "Solo",
	divisionId: "piano",
	isActive: true,
};
const rule = {
	classId: "solo",
	code: "PS.16-17",
	playingMinutes: 10,
	oralMinutes: 5,
	requiredPianoType: null,
	minimumPianoCount: 0,
	otherEquipment: "",
	allowTueWedSplit: false,
};
const hours = {
	startTime: "08:30",
	endTime: "17:00",
	dayType: "full" as const,
	lunch: { startTime: "12:00", endTime: "12:30" },
	breaks: [
		{ startTime: "10:00", endTime: "10:10" },
		{ startTime: "15:00", endTime: "15:10" },
	],
};
const assignment = (date: string, roomId: string, adjudicatorId = "judge") => ({
	date,
	roomId,
	adjudicatorId,
	classIds: ["solo"],
});

function capacity(
	config: SchedulingCapacityResponse["config"],
	assignments = [assignment("2027-04-13", "hall")],
	rooms = [hall],
): SchedulingCapacityResponse {
	const schedule: DailyRoomAssignmentsResponse = {
		dates: ["2027-04-13", "2027-04-14"],
		rooms,
		classes: [{ ...catalogClass, classSubtypeId: "solo" }],
		adjudicators: [{ id: "judge", name: "Judge", qualifiedClassIds: ["solo"] }],
		assignments,
	};
	const input = {
		schedule,
		classes: [catalogClass],
		confirmedCounts: {},
		config,
	};
	return { ...input, revision: 1, review: evaluateSchedulingCapacity(input) };
}

const verified = (room = hall) => ({
	classId: "solo",
	fingerprint: schedulingEquipmentFingerprint(room, catalogClass, rule),
});

describe("room assignment summary", () => {
	it("counts unique valid staffed room-days, including default hours", () => {
		const summary = summarizeAdjudicationMinutes(
			capacity({
				defaultHours: hours,
				classRules: [rule],
				roomDays: [],
			}),
		);
		expect(summary).toMatchObject({
			staffedRoomDays: 1,
			countedRoomDays: 1,
			netMinutes: 440,
			incompleteRoomDays: 0,
		});
	});

	it("excludes missing hours and flags counted room-days with unverified equipment", () => {
		expect(
			summarizeAdjudicationMinutes(
				capacity({ classRules: [rule], roomDays: [] }),
			),
		).toMatchObject({
			countedRoomDays: 0,
			netMinutes: 0,
			incompleteRoomDays: 1,
		});

		const unverified = summarizeAdjudicationMinutes(
			capacity({ defaultHours: hours, classRules: [rule], roomDays: [] }),
		);
		expect(unverified.equipmentUnverifiedRoomDays).toBe(1);
		const confirmed = summarizeAdjudicationMinutes(
			capacity({
				defaultHours: hours,
				classRules: [rule],
				roomDays: [
					{
						date: "2027-04-13",
						roomId: "hall",
						...hours,
						useDefaultHours: true,
						blockedIntervals: [{ startTime: "13:00", endTime: "14:00" }],
						verifications: [verified()],
					},
				],
			}),
		);
		expect(confirmed).toMatchObject({
			netMinutes: 400,
			equipmentUnverifiedRoomDays: 0,
		});
	});

	it("keeps unassigned rooms out of minutes and counts duplicate assignments once for coverage", () => {
		const data = capacity(
			{ defaultHours: hours, classRules: [rule], roomDays: [] },
			[assignment("2027-04-13", "hall"), assignment("2027-04-13", "hall")],
			[hall, studio],
		);
		expect(summarizeAdjudicationMinutes(data).netMinutes).toBe(440);
		expect(summarizeAssignmentCoverage(data.schedule)).toEqual({
			totalRoomDays: 4,
			assignedRoomDays: 1,
		});
		expect(formatMinutes(1_234)).toBe("1,234 min");
	});

	it("uses only effective scheduling dates for coverage without changing source assignments", () => {
		const data = capacity(
			{
				festivalDates: { startDate: "2027-04-14", endDate: "2027-04-14" },
				classRules: [rule],
				roomDays: [],
			},
			[assignment("2027-04-13", "hall"), assignment("2027-04-14", "hall")],
		);
		const effective = withEffectiveSchedulingDates(data.schedule, data.config);
		expect(effective.dates).toEqual(["2027-04-14"]);
		expect(summarizeAssignmentCoverage(effective)).toEqual({
			totalRoomDays: 1,
			assignedRoomDays: 1,
		});
		expect(data.schedule.dates).toEqual(["2027-04-13", "2027-04-14"]);
		expect(effective.assignments).toEqual(data.schedule.assignments);
	});

	it("ignores assignments that exist only on excluded dates", () => {
		const data = capacity(
			{
				festivalDates: { startDate: "2027-04-14", endDate: "2027-04-14" },
				classRules: [rule],
				roomDays: [],
			},
			[assignment("2027-04-13", "hall")],
		);
		const effective = withEffectiveSchedulingDates(data.schedule, data.config);
		expect(summarizeAssignmentCoverage(effective)).toEqual({
			totalRoomDays: 1,
			assignedRoomDays: 0,
		});
	});

	it("counts zero room-days when the configured date range has no schedule dates", () => {
		const data = capacity({
			festivalDates: { startDate: "2027-04-15", endDate: "2027-04-16" },
			classRules: [rule],
			roomDays: [],
		});
		const effective = withEffectiveSchedulingDates(data.schedule, data.config);
		expect(effective.dates).toEqual([]);
		expect(summarizeAssignmentCoverage(effective)).toEqual({
			totalRoomDays: 0,
			assignedRoomDays: 0,
		});
	});

	it("uses the whole schedule for coverage when festivalDates is omitted", () => {
		const data = capacity({ classRules: [rule], roomDays: [] }, [
			assignment("2027-04-13", "hall"),
			assignment("2027-04-14", "hall"),
		]);
		const effective = withEffectiveSchedulingDates(data.schedule, data.config);
		expect(effective.dates).toEqual(data.schedule.dates);
		expect(summarizeAssignmentCoverage(effective)).toEqual({
			totalRoomDays: 2,
			assignedRoomDays: 2,
		});
	});
});
