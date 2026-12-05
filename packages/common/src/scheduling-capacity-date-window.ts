import type { SchedulingCapacityClassRule } from "./scheduling-capacity-types.js";
import { isWednesdayDeadlineCode } from "./scheduling-defaults.js";

export function resolveSchedulingClassDateWindow(
	rule: Pick<
		SchedulingCapacityClassRule,
		"code" | "earliestFinishDate" | "latestFinishDate"
	>,
	festivalWednesday: string | null,
) {
	const usesWednesdayDefault =
		rule.latestFinishDate === undefined && isWednesdayDeadlineCode(rule.code);
	const earliestFinishDate = rule.earliestFinishDate ?? null;
	const latestFinishDate = usesWednesdayDefault
		? festivalWednesday
		: (rule.latestFinishDate ?? null);
	return {
		earliestFinishDate,
		latestFinishDate,
		usesWednesdayDefault,
		missingWednesday: usesWednesdayDefault && festivalWednesday === null,
		inverted: Boolean(
			earliestFinishDate &&
				latestFinishDate &&
				earliestFinishDate > latestFinishDate,
		),
	};
}
