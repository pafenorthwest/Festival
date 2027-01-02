import type {
	DailyRoomAssignmentsResponse,
	SchedulingCapacityCatalogClass,
	SchedulingCapacityConfig,
	SchedulingCapacityHours,
	SchedulingCapacityResponse,
} from "@festival/common";

type ClassRule = SchedulingCapacityConfig["classRules"][number];
type RoomDay = SchedulingCapacityConfig["roomDays"][number];
export type Editor =
	| {
			mode: "dates";
			base: SchedulingCapacityResponse;
			settings: Pick<
				SchedulingCapacityConfig,
				"festivalDates" | "wednesdayDeadline"
			>;
	  }
	| {
			mode: "defaults";
			base: SchedulingCapacityResponse;
			hours: SchedulingCapacityHours;
	  }
	| {
			mode: "class";
			base: SchedulingCapacityResponse;
			catalogClass: SchedulingCapacityCatalogClass;
			rule: ClassRule;
	  }
	| {
			mode: "room";
			base: SchedulingCapacityResponse;
			assignedClassIds: string[];
			room: DailyRoomAssignmentsResponse["rooms"][number];
			roomDay: RoomDay;
	  };

export const saveLabels: Record<Editor["mode"], string> = {
	dates: "Save scheduling dates",
	defaults: "Save default hours",
	class: "Save class requirements",
	room: "Save hours and equipment",
};

export const saveNotices: Record<Editor["mode"], string> = {
	dates: "Festival scheduling dates saved.",
	defaults: "Festival default hours saved.",
	class: "Class requirements saved.",
	room: "Room hours and equipment review saved.",
};

export function emptyHours(): SchedulingCapacityHours {
	return {
		startTime: "",
		endTime: "",
		dayType: "full",
		lunch: { startTime: "", endTime: "" },
		breaks: [
			{ startTime: "", endTime: "" },
			{ startTime: "", endTime: "" },
		],
	};
}

export function emptyClassRule(classId: string): ClassRule {
	return {
		classId,
		code: "",
		playingMinutes: 0,
		oralMinutes: 0,
		requiredPianoType: null,
		minimumPianoCount: 0,
		otherEquipment: "",
		allowTueWedSplit: false,
	};
}

export function defaultsDraft(editor: Editor | undefined) {
	return editor?.mode === "defaults" ? editor : undefined;
}

export function datesDraft(editor: Editor | undefined) {
	return editor?.mode === "dates" ? editor : undefined;
}

export function classDraft(editor: Editor | undefined) {
	return editor?.mode === "class" ? editor : undefined;
}

export function roomDraft(editor: Editor | undefined) {
	return editor?.mode === "room" ? editor : undefined;
}

export function useEffectiveDefaultHours(
	roomDay: RoomDay,
	defaultHours: SchedulingCapacityHours | undefined,
): RoomDay {
	return roomDay.useDefaultHours && defaultHours
		? { ...roomDay, ...defaultHours }
		: roomDay;
}

export function updatedConfig(draft: Editor): SchedulingCapacityConfig {
	const config = draft.base.config;
	if (draft.mode === "dates") {
		return { ...config, ...draft.settings };
	}
	if (draft.mode === "defaults") {
		return { ...config, defaultHours: draft.hours };
	}
	if (draft.mode === "class") {
		return {
			...config,
			classRules: [
				...config.classRules.filter(
					(item) => item.classId !== draft.rule.classId,
				),
				{ ...draft.rule, code: draft.rule.code.trim().toUpperCase() },
			],
		};
	}
	const { date, roomId } = draft.roomDay;
	return {
		...config,
		roomDays: [
			...config.roomDays.filter(
				(item) => item.date !== date || item.roomId !== roomId,
			),
			useEffectiveDefaultHours(draft.roomDay, config.defaultHours),
		],
	};
}
