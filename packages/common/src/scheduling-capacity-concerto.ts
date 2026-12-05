import type { CapacityResource } from "./scheduling-capacity-resources.js";
import {
	DEFAULT_BETWEEN_CLASS_GAP_MINUTES,
	type schedulingSectionLimits,
	schedulingSectionPartition,
} from "./scheduling-defaults.js";

const FORM_SECONDS = DEFAULT_BETWEEN_CLASS_GAP_MINUTES * 60;

export interface EligibleResource {
	resource: CapacityResource;
	minutes: number;
	maxEntries: number;
}

interface SectionTiming {
	entrySeconds: number;
	limits: ReturnType<typeof schedulingSectionLimits>;
}

function previousDate(isoDate: string): string {
	const date = new Date(`${isoDate}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() - 1);
	return date.toISOString().slice(0, 10);
}

function splitDayEntryCounts(
	{ resource, minutes, maxEntries }: EligibleResource,
	{ entrySeconds, limits }: SectionTiming,
	confirmedCount: number,
	needsFinalForm: boolean,
): Set<number> {
	const entryLimit = Math.min(maxEntries, confirmedCount - limits.min);
	const budgetSeconds = minutes * 60;
	const partitions: { entries: number; seconds: number }[] = [
		{ entries: 0, seconds: 0 },
	];
	for (let entries = limits.min; entries <= entryLimit; entries++) {
		const { minSections, feasible } = schedulingSectionPartition(
			entries,
			limits,
		);
		const seconds = entries * entrySeconds + (minSections - 1) * FORM_SECONDS;
		if (seconds > budgetSeconds) break;
		if (feasible) partitions.push({ entries, seconds });
	}

	// For each entry count, keep the least time used with and without the
	// trailing interval reserved. A reserved break cannot serve as that interval.
	let withTrailing = new Map([[0, 0]]);
	let withoutTrailing = new Map<number, number>();
	for (const minutes of resource.availableIntervalMinutes) {
		const intervalSeconds = minutes * 60;
		const nextWith = new Map(withTrailing);
		const nextWithout = new Map(withoutTrailing);
		for (const [index, priorCounts] of [
			withTrailing,
			withoutTrailing,
		].entries()) {
			const leadingSeconds = index === 0 ? 0 : FORM_SECONDS;
			for (const [priorEntries, priorSeconds] of priorCounts) {
				for (const { entries, seconds } of partitions) {
					const totalEntries = priorEntries + entries;
					const intervalUsed = leadingSeconds + seconds;
					const totalSeconds = priorSeconds + intervalUsed;
					if (
						totalEntries > entryLimit ||
						intervalUsed > intervalSeconds ||
						totalSeconds > budgetSeconds
					)
						break;

					if (entries === 0) {
						if (totalSeconds < (nextWith.get(totalEntries) ?? Infinity))
							nextWith.set(totalEntries, totalSeconds);
						continue;
					}
					if (totalSeconds < (nextWithout.get(totalEntries) ?? Infinity))
						nextWithout.set(totalEntries, totalSeconds);
					const withForm = totalSeconds + FORM_SECONDS;
					if (
						intervalUsed + FORM_SECONDS <= intervalSeconds &&
						withForm <= budgetSeconds &&
						withForm < (nextWith.get(totalEntries) ?? Infinity)
					) {
						nextWith.set(totalEntries, withForm);
					}
				}
			}
		}
		withTrailing = nextWith;
		withoutTrailing = nextWithout;
	}
	return new Set(
		needsFinalForm
			? withTrailing.keys()
			: [...withTrailing.keys(), ...withoutTrailing.keys()],
	);
}

export function checkConcertoCapacity(
	eligible: EligibleResource[],
	splitWednesday: string | null,
	demandSeconds: number,
	confirmedCount: number,
	timing: SectionTiming,
) {
	const singleDay = eligible.reduce(
		(max, { minutes }) => Math.max(max, minutes),
		0,
	);
	// Count partial days toward shared capacity only when they could be used in a split.
	const sharedResources = new Set(
		eligible.filter(
			({ minutes, maxEntries }) =>
				minutes * 60 >= demandSeconds && maxEntries >= confirmedCount,
		),
	);
	let splitDays = 0;
	let canFitSplit = false;
	if (splitWednesday) {
		const tuesday = previousDate(splitWednesday);
		const tuesdayByJudge = new Map(
			eligible
				.filter(({ resource }) => resource.review.date === tuesday)
				.map((item) => [item.resource.adjudicatorId, item]),
		);
		for (const wednesday of eligible) {
			if (wednesday.resource.review.date !== splitWednesday) continue;
			const before = tuesdayByJudge.get(wednesday.resource.adjudicatorId);
			if (!before) continue;
			const combinedMinutes = before.minutes + wednesday.minutes;
			splitDays = Math.max(splitDays, combinedMinutes);
			const minEntries = timing.limits.min;
			if (before.maxEntries + wednesday.maxEntries < confirmedCount) continue;
			const tuesdayCounts = splitDayEntryCounts(
				before,
				timing,
				confirmedCount,
				false,
			);
			const wednesdayCounts = splitDayEntryCounts(
				wednesday,
				timing,
				confirmedCount,
				true,
			);
			if (
				[...tuesdayCounts].some(
					(entries) =>
						entries >= minEntries &&
						wednesdayCounts.has(confirmedCount - entries),
				)
			) {
				sharedResources.add(before);
				sharedResources.add(wednesday);
				canFitSplit = true;
			}
		}
	}
	return {
		singleDay,
		splitDays,
		sharedResources: [...sharedResources],
		canFitSplit,
		canFitDemand: sharedResources.size > 0,
	};
}
