export type MinuteInterval = [start: number, end: number];

// The interval union from #469, preserving boundaries to check contiguous time.
export function mergeIntervals(
	intervals: MinuteInterval[],
	mergeAdjacent = true,
): MinuteInterval[] {
	const merged: MinuteInterval[] = [];
	for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0])) {
		const previous = merged.at(-1);
		if (
			previous &&
			(mergeAdjacent ? start <= previous[1] : start < previous[1])
		)
			previous[1] = Math.max(previous[1], end);
		else merged.push([start, end]);
	}
	return merged;
}

export function openIntervals(
	[open, close]: MinuteInterval,
	unavailable: MinuteInterval[],
): MinuteInterval[] {
	const available: MinuteInterval[] = [];
	let start = open;
	for (const [blockStart, blockEnd] of mergeIntervals(unavailable)) {
		if (blockStart > start) available.push([start, blockStart]);
		start = blockEnd;
	}
	if (close > start) available.push([start, close]);
	return available;
}

export interface ClassTimeSegment {
	classIds: ReadonlySet<string>;
	seconds: number;
}

// Split time wherever the eligible classes change, pooling identical class sets.
export function classTimeSegments(
	minutesByClass: ReadonlyMap<string, MinuteInterval[]>,
): ClassTimeSegment[] {
	const edges = [...new Set([...minutesByClass.values()].flat(2))].sort(
		(a, b) => a - b,
	);
	const segments = new Map<string, ClassTimeSegment>();
	for (let index = 1; index < edges.length; index += 1) {
		const [start, end] = [edges[index - 1], edges[index]];
		const classIds = [...minutesByClass]
			.filter(([, intervals]) =>
				intervals.some(([open, close]) => open <= start && end <= close),
			)
			.map(([classId]) => classId);
		if (classIds.length === 0) continue;
		const key = JSON.stringify(classIds);
		const seconds = (segments.get(key)?.seconds ?? 0) + (end - start) * 60;
		segments.set(key, { classIds: new Set(classIds), seconds });
	}
	return [...segments.values()];
}
