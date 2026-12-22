import type {
	SchedulingCapacityClassRule,
	SchedulingCapacityConfig,
	SchedulingCapacityIssue,
} from "./scheduling-capacity-types.js";
import {
	isWednesdayDate,
	schedulingSectionLimits,
} from "./scheduling-defaults.js";

export function effectiveSchedulingSectionLimits(
	rule: Pick<SchedulingCapacityClassRule, "playingMinutes" | "sectionLimits">,
): { min: number; max: number; source: "default" | "override" } {
	return rule.sectionLimits
		? { ...rule.sectionLimits, source: "override" }
		: { ...schedulingSectionLimits(rule.playingMinutes), source: "default" };
}

export function effectiveSchedulingDates(
	scheduleDates: string[],
	config: SchedulingCapacityConfig,
): string[] {
	const range = config.festivalDates;
	return range
		? scheduleDates.filter(
				(date) => range.startDate <= date && date <= range.endDate,
			)
		: scheduleDates;
}

export function schedulingCapacityDateIssues(
	scheduleDates: string[],
	config: SchedulingCapacityConfig,
): SchedulingCapacityIssue[] {
	const issues: SchedulingCapacityIssue[] = [];
	const range = config.festivalDates;
	if (
		range &&
		(range.startDate > range.endDate ||
			!scheduleDates.includes(range.startDate) ||
			!scheduleDates.includes(range.endDate))
	) {
		issues.push({
			code: "invalid-festival-dates",
			message: "Select a scheduling date range within the festival dates.",
		});
	}
	const deadline = config.wednesdayDeadline;
	if (
		deadline &&
		(!isWednesdayDate(deadline) ||
			!effectiveSchedulingDates(scheduleDates, config).includes(deadline))
	) {
		issues.push({
			code: "invalid-wednesday-deadline",
			message: "Select a Wednesday deadline within the scheduling dates.",
		});
	}
	return issues;
}

export function effectiveSchedulingWednesday(
	scheduleDates: string[],
	config: SchedulingCapacityConfig,
): string | null {
	const dateRange = effectiveSchedulingDates(scheduleDates, config);
	const wednesdayDeadline = config.wednesdayDeadline;
	if (wednesdayDeadline) {
		return dateRange.includes(wednesdayDeadline) &&
			isWednesdayDate(wednesdayDeadline)
			? wednesdayDeadline
			: null;
	}
	return [...dateRange].sort().find(isWednesdayDate) ?? null;
}
