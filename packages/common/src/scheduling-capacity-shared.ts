interface CapacityClaim {
	seconds: number;
	roomSeconds: ReadonlyMap<string, number>;
}

export interface RoomDayCapacityClaim extends CapacityClaim {
	wholeRoomDay: boolean;
}

export interface ContiguousCapacityClaim {
	minimumSections: number;
	minimumSectionSeconds: number;
	roomKeys: ReadonlySet<string>;
}

interface Edge {
	to: number;
	remaining: number;
	reverse: Edge;
}

const MAX_CONTIGUOUS_THRESHOLDS = 64;
const MAX_CONTIGUOUS_FLOW_WORK = 1_000_000;
const MAX_WHOLE_GROUP_WORK = 250_000;
const MAX_WHOLE_GROUP_SEARCH_DEPTH = 128;

// Time is divisible for this upper-bound check. No entries or time slots are assigned.
export function hasEnoughSharedCapacity(
	claims: CapacityClaim[],
	resources: ReadonlyMap<string, number>,
): boolean {
	return checkCapacityFlow(claims, resources) === true;
}

interface WorkBudget {
	remaining: number;
}

function spendWork(budget: WorkBudget, amount = 1): boolean {
	budget.remaining -= amount;
	return budget.remaining >= 0;
}

function checkCapacityFlow(
	claims: CapacityClaim[],
	resources: ReadonlyMap<string, number>,
	budget?: WorkBudget,
): boolean | null {
	if (budget && !spendWork(budget, claims.length + resources.size)) return null;
	const graph: Edge[][] = [[], []];
	const source = 0;
	const sink = 1;
	function connect(from: number, to: number, seconds: number) {
		const reverse = { to: from, remaining: 0 } as Edge;
		const forward = { to, remaining: seconds, reverse };
		reverse.reverse = forward;
		graph[from].push(forward);
		graph[to].push(reverse);
	}
	const roomNodes = new Map<string, number>();
	for (const [key, seconds] of resources) {
		roomNodes.set(key, graph.length);
		graph.push([]);
		connect(graph.length - 1, sink, seconds);
	}
	let remaining = 0;
	for (const claim of claims) {
		if (budget && !spendWork(budget, claim.roomSeconds.size)) return null;
		const node = graph.length;
		graph.push([]);
		connect(source, node, claim.seconds);
		remaining += claim.seconds;
		for (const [key, seconds] of claim.roomSeconds) {
			const roomNode = roomNodes.get(key);
			if (roomNode !== undefined) connect(node, roomNode, seconds);
		}
	}

	while (remaining > 0) {
		const parents = new Map<number, Edge>();
		const queue = [source];
		for (
			let index = 0;
			index < queue.length && !parents.has(sink);
			index += 1
		) {
			for (const edge of graph[queue[index]]) {
				if (budget && !spendWork(budget)) return null;
				if (edge.remaining <= 0 || edge.to === source || parents.has(edge.to))
					continue;
				parents.set(edge.to, edge);
				queue.push(edge.to);
			}
		}
		if (!parents.has(sink)) return false;

		const path: Edge[] = [];
		let edge = parents.get(sink);
		while (edge) {
			path.push(edge);
			edge = parents.get(edge.reverse.to);
		}
		const seconds = path.reduce(
			(capacity, item) => Math.min(capacity, item.remaining),
			remaining,
		);
		for (const item of path) {
			item.remaining -= seconds;
			item.reverse.remaining += seconds;
		}
		remaining -= seconds;
	}
	return true;
}

// Keep each unsplit group in one eligible room-day. Other claims still use
// divisible time, so a fit here establishes only the shared room-day budgets.
export function checkWholeRoomDayCapacity(
	claims: RoomDayCapacityClaim[],
	resources: ReadonlyMap<string, number>,
): "shortage" | "inconclusive" | "fit" {
	const wholeGroups = claims.filter(
		({ wholeRoomDay, seconds }) => wholeRoomDay && seconds > 0,
	);
	if (wholeGroups.length === 0) return "fit";
	const remaining = new Map(resources);
	const groups: { seconds: number; roomKeys: string[] }[] = [];
	const budget = { remaining: MAX_WHOLE_GROUP_WORK };
	for (const { seconds, roomSeconds } of wholeGroups) {
		if (!spendWork(budget, roomSeconds.size + 1)) return "inconclusive";
		const roomKeys: string[] = [];
		for (const [key, capacity] of roomSeconds) {
			if (capacity >= seconds && (remaining.get(key) ?? 0) >= seconds)
				roomKeys.push(key);
		}
		if (roomKeys.length === 0) return "shortage";
		if (roomKeys.length === 1) {
			const key = roomKeys[0];
			remaining.set(key, (remaining.get(key) ?? 0) - seconds);
		} else {
			groups.push({ seconds, roomKeys });
		}
	}
	if (groups.length > MAX_WHOLE_GROUP_SEARCH_DEPTH) return "inconclusive";
	groups.sort(
		(a, b) => a.roomKeys.length - b.roomKeys.length || b.seconds - a.seconds,
	);
	const flexible = claims.filter(
		({ wholeRoomDay, seconds }) => !wholeRoomDay && seconds > 0,
	);

	function search(index: number): "shortage" | "inconclusive" | "fit" {
		const group = groups[index];
		if (!group) {
			if (flexible.length === 0) return "fit";
			const residual = checkCapacityFlow(flexible, remaining, budget);
			if (residual === null) return "inconclusive";
			return residual ? "fit" : "shortage";
		}
		for (const key of group.roomKeys) {
			if (!spendWork(budget)) return "inconclusive";
			const available = remaining.get(key) ?? 0;
			if (available < group.seconds) continue;
			remaining.set(key, available - group.seconds);
			const result = search(index + 1);
			remaining.set(key, available);
			if (result !== "shortage") return result;
		}
		return "shortage";
	}

	return search(0);
}

// Necessary condition only: sections may share an interval, but cannot cross its
// boundaries. Ignore form time and room-day budgets to keep this an upper bound.
export function checkContiguousCapacity(
	claims: ContiguousCapacityClaim[],
	roomIntervals: ReadonlyMap<string, readonly number[]>,
): "shortage" | "inconclusive" | "no-shortage-detected" {
	const thresholds = [
		...new Set(
			claims
				.map(({ minimumSectionSeconds }) => minimumSectionSeconds)
				.filter((seconds) => seconds > 0),
		),
	].sort((a, b) => b - a);
	let inconclusive = thresholds.length > MAX_CONTIGUOUS_THRESHOLDS;
	let remainingWork = MAX_CONTIGUOUS_FLOW_WORK;
	for (const threshold of thresholds.slice(0, MAX_CONTIGUOUS_THRESHOLDS)) {
		const selected = claims.filter(
			({ minimumSectionSeconds }) => minimumSectionSeconds >= threshold,
		);
		const sections = selected.reduce(
			(total, claim) => total + claim.minimumSections,
			0,
		);
		const maxSize = remainingWork / (2 * (sections + 1));
		let size = selected.length + 2;
		if (size > maxSize) {
			inconclusive = true;
			continue;
		}
		const eligibleKeys = new Set<string>();
		for (const { roomKeys } of selected) {
			for (const key of roomKeys) {
				const count = roomIntervals.get(key)?.length ?? 0;
				size += count + 1;
				if (!eligibleKeys.has(key)) {
					eligibleKeys.add(key);
					size += count;
				}
				if (size > maxSize) break;
			}
			if (size > maxSize) break;
		}
		const work = 2 * size * (sections + 1);
		if (work > remainingWork) {
			inconclusive = true;
			continue;
		}
		remainingWork -= work;
		const intervals = new Map<string, number>();
		const roomIntervalKeys = new Map<string, string[]>();
		for (const [roomKey, lengths] of roomIntervals) {
			if (!eligibleKeys.has(roomKey)) continue;
			const keys: string[] = [];
			lengths.forEach((minutes, index) => {
				const key = JSON.stringify([roomKey, index]);
				keys.push(key);
				intervals.set(key, Math.floor((minutes * 60) / threshold));
			});
			roomIntervalKeys.set(roomKey, keys);
		}
		const sectionClaims = selected.map(
			({ minimumSections, minimumSectionSeconds, roomKeys }) => {
				const roomSeconds = new Map<string, number>();
				for (const roomKey of roomKeys) {
					const lengths = roomIntervals.get(roomKey) ?? [];
					const keys = roomIntervalKeys.get(roomKey) ?? [];
					keys.forEach((key, index) => {
						roomSeconds.set(
							key,
							Math.floor((lengths[index] * 60) / minimumSectionSeconds),
						);
					});
				}
				return { seconds: minimumSections, roomSeconds };
			},
		);
		if (!hasEnoughSharedCapacity(sectionClaims, intervals)) return "shortage";
	}
	return inconclusive ? "inconclusive" : "no-shortage-detected";
}
