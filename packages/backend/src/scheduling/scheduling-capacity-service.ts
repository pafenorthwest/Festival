import {
	evaluateSchedulingCapacity,
	type FestivalRecord,
	resolveSchedulingReservations,
	type SchedulingCapacityConfig,
	type SchedulingCapacityHours,
	type SchedulingCapacityInput,
	type SchedulingCapacityInterval,
	type SchedulingCapacityResponse,
	type SchedulingCapacityRoomDay,
	schedulingAdjudicatorWindowFindings,
	schedulingCapacityDateIssues,
	schedulingCapacityHoursIssue,
} from "@festival/common";
import type { ClassRegistrationService } from "../domains/class-registration/index.js";
import { AppError } from "../errors/app-error.js";
import type { DailyRoomAssignmentService } from "./daily-room-assignment-service.js";
import {
	type SaveSchedulingCapacityConfig,
	type SchedulingCapacityConfigRepository,
	staleSchedulingCapacityRevision,
} from "./scheduling-capacity-config-repository.js";

type CapacityResources = Omit<SchedulingCapacityInput, "config">;
type CapacityProposal = Omit<SaveSchedulingCapacityConfig, "actorUid">;
export type SchedulingCapacityRegistrationReader = Pick<
	ClassRegistrationService,
	"countRegisteredByClass"
>;

function getConfigScope({ schedule, classes }: CapacityResources) {
	return {
		classIds: new Set(classes.map(({ id }) => id)),
		dates: new Set(schedule.dates),
		roomIds: new Set(schedule.rooms.map(({ id }) => id)),
	};
}

function removeOutdatedConfig(
	config: SchedulingCapacityConfig,
	resources: CapacityResources,
): SchedulingCapacityConfig {
	const { classIds, dates, roomIds } = getConfigScope(resources);
	return {
		...config,
		classRules: config.classRules.filter(({ classId }) =>
			classIds.has(classId),
		),
		roomDays: config.roomDays
			.filter(({ date, roomId }) => dates.has(date) && roomIds.has(roomId))
			.map((roomDay) => ({
				...roomDay,
				verifications: roomDay.verifications.filter(({ classId }) =>
					classIds.has(classId),
				),
			})),
	};
}

function validateConfig(
	config: SchedulingCapacityConfig,
	resources: CapacityResources,
) {
	const { classIds, dates, roomIds } = getConfigScope(resources);
	const [dateIssue] = schedulingCapacityDateIssues(
		resources.schedule.dates,
		config,
	);
	if (dateIssue) throw new AppError(dateIssue.message, 400);
	if (config.classRules.some(({ classId }) => !classIds.has(classId))) {
		throw new AppError("Select classes from this festival.", 400);
	}
	for (const { date, roomId, verifications } of config.roomDays) {
		if (!dates.has(date) || !roomIds.has(roomId)) {
			throw new AppError("Select rooms and dates from this festival.", 400);
		}
		if (verifications.some(({ classId }) => !classIds.has(classId))) {
			throw new AppError(
				"Verify equipment for classes from this festival.",
				400,
			);
		}
	}
}

function intervalKey({ startTime, endTime }: SchedulingCapacityInterval) {
	return [startTime, endTime];
}

function hoursKey(hours: SchedulingCapacityHours): string {
	const windows = hours.reservationWindows;
	return JSON.stringify([
		hours.startTime,
		hours.endTime,
		hours.dayType,
		hours.lunch ? intervalKey(hours.lunch) : null,
		hours.breaks.map(intervalKey).sort(),
		windows
			? [
					windows.lunch && intervalKey(windows.lunch),
					windows.breaks.map(intervalKey),
				]
			: null,
	]);
}

function roomDayKey({ date, roomId }: { date: string; roomId: string }) {
	return JSON.stringify([date, roomId]);
}

function validateChangedHours(
	config: SchedulingCapacityConfig,
	previous: SchedulingCapacityConfig,
	resources: CapacityResources,
) {
	// The full configuration contains unchanged room-days from earlier revisions.
	// Validate the hours being changed so legacy rows do not block unrelated edits.
	if (
		config.defaultHours &&
		(!previous.defaultHours ||
			hoursKey(config.defaultHours) !== hoursKey(previous.defaultHours))
	) {
		const issue = schedulingCapacityHoursIssue(config.defaultHours);
		if (issue)
			throw new AppError(`Festival default hours. ${issue.message}`, 400);
	}
	const oldRows = new Map(
		previous.roomDays.map((row) => [roomDayKey(row), row]),
	);
	for (const row of config.roomDays) {
		const old = oldRows.get(roomDayKey(row));
		const changedOverride =
			!row.useDefaultHours &&
			(!old || old.useDefaultHours || hoursKey(old) !== hoursKey(row));
		const changedRoomDay =
			changedOverride ||
			!old ||
			Boolean(old.useDefaultHours) !== Boolean(row.useDefaultHours) ||
			JSON.stringify(old.blockedIntervals.map(intervalKey).sort()) !==
				JSON.stringify(row.blockedIntervals.map(intervalKey).sort());
		if (!changedRoomDay) continue;
		const issue = changedOverride ? schedulingCapacityHoursIssue(row) : null;
		const effectiveHours = row.useDefaultHours ? config.defaultHours : row;
		// Default-only edits still surface inherited conflicts in the preview.
		// Direct room-day edits must leave its flexible reservations feasible.
		const reservationConflict =
			effectiveHours?.reservationWindows &&
			!resolveSchedulingReservations(effectiveHours, row.blockedIntervals);
		if (issue || reservationConflict) {
			const room = resources.schedule.rooms.find(({ id }) => id === row.roomId);
			throw new AppError(
				`${room?.name ?? row.roomId} on ${row.date}. ${issue?.message ?? "Lunch and breaks must fit around unavailable times."}`,
				400,
			);
		}
	}
}

// The room-day settings that decide its windows: own hours (or inheritance) and
// explicit windows. A missing room-day inherits hours and has no windows.
function windowSettingsKey(row?: SchedulingCapacityRoomDay): string {
	return JSON.stringify([
		row && !row.useDefaultHours ? hoursKey(row) : null,
		row?.adjudicatorWindows
			?.map(({ adjudicatorId, startTime, endTime, classIds }) =>
				JSON.stringify([
					adjudicatorId,
					startTime,
					endTime,
					[...classIds].sort(),
				]),
			)
			.sort() ?? null,
	]);
}

function validateChangedAdjudicatorWindows(
	proposed: SchedulingCapacityInput,
	previous: SchedulingCapacityConfig,
) {
	// Default hours, daily assignments and qualifications can move untouched
	// windows into conflict. The report flags those so staff can repair them.
	const keys = (config: SchedulingCapacityConfig) =>
		new Map(
			config.roomDays.map((row) => [roomDayKey(row), windowSettingsKey(row)]),
		);
	const before = keys(previous);
	const after = keys(proposed.config);
	const missing = windowSettingsKey();
	const edited = (roomDay: { date: string; roomId: string }) => {
		const key = roomDayKey(roomDay);
		return (before.get(key) ?? missing) !== (after.get(key) ?? missing);
	};
	const finding = schedulingAdjudicatorWindowFindings(proposed).find(
		({ windows }) => windows.some(edited),
	);
	if (finding) throw new AppError(finding.issue.message, 400);
}

export class SchedulingCapacityService {
	constructor(
		private readonly dailyRooms: DailyRoomAssignmentService,
		private readonly registrations: SchedulingCapacityRegistrationReader,
		private readonly configRepository: SchedulingCapacityConfigRepository,
	) {}

	async getCapacity(
		organizationId: string,
		shortName: string,
	): Promise<SchedulingCapacityResponse> {
		const festival = await this.dailyRooms.requireFestival(
			organizationId,
			shortName,
		);
		const [resources, { revision, config }] = await Promise.all([
			this.loadResources(festival),
			this.configRepository.currentConfig({
				organizationId,
				festivalId: festival.id,
			}),
		]);
		const input = {
			...resources,
			config: removeOutdatedConfig(config, resources),
		};
		return { ...input, revision, review: evaluateSchedulingCapacity(input) };
	}

	async saveCapacity(
		organizationId: string,
		shortName: string,
		input: SaveSchedulingCapacityConfig,
	): Promise<SchedulingCapacityResponse> {
		const { scope, response } = await this.prepareCapacity(
			organizationId,
			shortName,
			input,
		);
		const saved = await this.configRepository.saveConfig(scope, input);
		return { ...response, ...saved };
	}

	async previewCapacity(
		organizationId: string,
		shortName: string,
		input: CapacityProposal,
	): Promise<SchedulingCapacityResponse> {
		const { response } = await this.prepareCapacity(
			organizationId,
			shortName,
			input,
		);
		return response;
	}

	private async prepareCapacity(
		organizationId: string,
		shortName: string,
		input: CapacityProposal,
	) {
		const festival = await this.dailyRooms.requireFestival(
			organizationId,
			shortName,
		);
		const scope = { organizationId, festivalId: festival.id };
		const [resources, current] = await Promise.all([
			this.loadResources(festival),
			this.configRepository.currentConfig(scope),
		]);
		if (current.revision !== input.expectedRevision)
			throw staleSchedulingCapacityRevision();
		validateConfig(input.config, resources);
		validateChangedHours(input.config, current.config, resources);
		const proposed = {
			...resources,
			config: input.config,
		};
		validateChangedAdjudicatorWindows(proposed, current.config);
		return {
			scope,
			response: {
				...proposed,
				revision: current.revision,
				review: evaluateSchedulingCapacity(proposed),
			},
		};
	}

	private async loadResources(
		festival: FestivalRecord,
	): Promise<CapacityResources> {
		const [{ schedule, classes }, confirmedCounts] = await Promise.all([
			this.dailyRooms.getScheduleWithCatalog(festival, true),
			this.registrations.countRegisteredByClass(
				festival.organizationId,
				festival.id,
			),
		]);
		return { schedule, classes, confirmedCounts };
	}
}
