import { afterEach, describe, expect, it } from "bun:test";
import {
	type DailyRoomAssignmentsResponse,
	evaluateSchedulingCapacity,
	type SchedulingCapacityConfig,
	type SchedulingCapacityResponse,
} from "@festival/common";
import { createComponent } from "solid-js";
import {
	allEls,
	type DNode,
	dom,
	flush,
	installBrowserStubs,
	mountInBoundary,
	resetHarness,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const FestivalRoomAssignmentsPage = await dom(
	"pages/FestivalRoomAssignmentsPage.tsx",
	"FestivalRoomAssignmentsPage",
);
const originalFetch = globalThis.fetch;
const originalAnimationFrame = globalThis.requestAnimationFrame;
afterEach(() => {
	globalThis.fetch = originalFetch;
	globalThis.requestAnimationFrame = originalAnimationFrame;
	resetHarness();
});

const firstDay = "2027-04-13";
const nextDay = "2027-04-14";
const schedule: DailyRoomAssignmentsResponse = {
	dates: [firstDay, nextDay],
	rooms: [{ id: "hall", name: "Hall", pianoConfigurations: [] }],
	classes: [
		{
			id: "solo",
			displayName: "Solo",
			divisionId: "piano",
			classSubtypeId: "solo",
		},
	],
	adjudicators: [{ id: "judge", name: "Judge", qualifiedClassIds: ["solo"] }],
	assignments: [firstDay, nextDay].map((date) => ({
		date,
		roomId: "hall",
		adjudicatorId: "judge",
		classIds: ["solo"],
	})),
};
const narrowedConfig: SchedulingCapacityConfig = {
	festivalDates: { startDate: nextDay, endDate: nextDay },
	classRules: [],
	roomDays: [],
};
const allDatesConfig: SchedulingCapacityConfig = {
	classRules: [],
	roomDays: [],
};

function capacityAt(
	revision: number,
	config = narrowedConfig,
): SchedulingCapacityResponse {
	const input = {
		schedule,
		classes: [{ ...schedule.classes[0], isActive: true }],
		confirmedCounts: {},
		config,
	};
	return { ...input, revision, review: evaluateSchedulingCapacity(input) };
}

function findButton(root: DNode, label: string) {
	return allEls(root).find(
		(el) =>
			el.tag === "button" &&
			(el.props["aria-label"] === label || textOf(el) === label),
	);
}

function click(root: DNode, label: string) {
	const button = findButton(root, label);
	if (!button) throw new Error(`Missing button: ${label}`);
	Object.assign(button, { isConnected: true, focus: () => undefined });
	(button.props.onClick as (event: unknown) => void)({ currentTarget: button });
}

function coverage(root: DNode) {
	return allEls(root)
		.find((el) => el.props["aria-label"] === "Scheduling summary")
		?.kids.filter((el) => el.tag === "div")
		.map((card) =>
			textOf(allEls(card).find((el) => el.tag === "strong") as DNode),
		);
}

function grid(root: DNode) {
	return allEls(root).find(
		(el) => el.props["aria-label"] === "Daily room assignments",
	);
}

function expectDates(root: DNode, dates: string[]) {
	const table = grid(root);
	if (!table) throw new Error("Missing daily room assignment grid");
	expect(
		allEls(table)
			.filter((el) => el.tag === "th" && el.props.scope === "col")
			.map(textOf),
	).toEqual(["Room", ...dates]);
}

function prepareDialogs(root: DNode) {
	for (const dialog of allEls(root).filter((el) => el.tag === "dialog")) {
		Object.assign(dialog, {
			open: false,
			showModal: () => Object.assign(dialog, { open: true }),
			close: () => Object.assign(dialog, { open: false }),
		});
	}
	globalThis.requestAnimationFrame = (callback) => {
		callback(0);
		return 0;
	};
}

async function submit(dialog: DNode) {
	const form = allEls(dialog).find((el) => el.tag === "form") as DNode;
	(form.props.onSubmit as (event: unknown) => void)({
		preventDefault: () => undefined,
	});
	await flush();
}

async function mountPage(
	loadCapacity: (
		call: number,
	) => Promise<SchedulingCapacityResponse | undefined>,
) {
	installBrowserStubs("/org/slug/festival/f/admin/room-assignments");
	let reads = 0;
	let savedCapacity: SchedulingCapacityResponse | undefined;
	const writes: { url: string; method: string | undefined }[] = [];
	globalThis.fetch = (async (input, init) => {
		const url = String(input);
		if (
			url.endsWith("/capacity/preview") ||
			(url.endsWith("/capacity") && init?.method === "PUT")
		) {
			writes.push({ url, method: init?.method });
			const { config, expectedRevision } = JSON.parse(String(init?.body));
			const result = capacityAt(
				expectedRevision + (init?.method === "PUT" ? 1 : 0),
				config,
			);
			if (init?.method === "PUT") savedCapacity = result;
			return Response.json(result);
		}
		if (url.endsWith("/capacity")) {
			const result = savedCapacity ?? (await loadCapacity(reads++));
			return result
				? Response.json(result)
				: Response.json({ error: "Capacity unavailable" }, { status: 500 });
		}
		if (url.endsWith("/adjudicators/judge") && init?.method === "PUT") {
			return Response.json(schedule.adjudicators[0]);
		}
		if (init?.method === "PUT" || init?.method === "DELETE") {
			writes.push({ url, method: init?.method });
			return Response.json(
				{ error: "Unexpected assignment mutation" },
				{ status: 500 },
			);
		}
		return Response.json(schedule);
	}) as typeof fetch;
	const mounted = mountInBoundary(() =>
		createComponent(FestivalRoomAssignmentsPage, {
			app: {
				isAdminMember: () => true,
				firebaseUser: () => ({ getIdToken: async () => "token" }),
			},
			slug: "slug",
			festivalSlug: "f",
		}),
	);
	await flush();
	prepareDialogs(mounted.root);
	return { ...mounted, writes };
}

function assignmentDialog(root: DNode) {
	return allEls(root).find(
		(el) => el.props["aria-labelledby"] === "room-assignment-title",
	) as DNode;
}

async function refreshAfterRosterEdit(root: DNode) {
	click(root, "Edit adjudicator Judge");
	await submit(assignmentDialog(root));
	await flush();
}

describe("room assignment capacity date scope", () => {
	it("does not expose unrestricted assignment dates before capacity first loads", async () => {
		const pending = Promise.withResolvers<
			SchedulingCapacityResponse | undefined
		>();
		const { root, boundaryErrors, dispose } = await mountPage(async (call) =>
			call < 2 ? pending.promise : capacityAt(1),
		);
		try {
			expect(grid(root)).toBeUndefined();
			expect(findButton(root, "Edit adjudicator Judge")).toBeDefined();
			expect(coverage(root)?.[0]).toBe("—");
			expect(coverage(root)?.[2]).toBe("—");
			pending.resolve(undefined);
			await flush();
			expect(grid(root)).toBeUndefined();
			expect(coverage(root)?.[0]).toBe("Unavailable");
			expect(coverage(root)?.[2]).toBe("Unavailable");
			click(root, "Retry minutes");
			await flush();
			expectDates(root, [nextDay]);
			expect(coverage(root)?.[2]).toBe("1 / 1 (100%)");
			expect(boundaryErrors).toEqual([]);
		} finally {
			dispose();
		}
	});

	it("preserves a saved date range and coverage when a capacity refresh fails, then applies the recovered range", async () => {
		const { root, boundaryErrors, dispose } = await mountPage(async (call) => {
			if (call < 2) return capacityAt(1);
			if (call < 4) return undefined;
			return capacityAt(2, allDatesConfig);
		});
		try {
			expectDates(root, [nextDay]);
			expect(coverage(root)?.[0]).toBe("1");
			expect(coverage(root)?.[2]).toBe("1 / 1 (100%)");
			await refreshAfterRosterEdit(root);
			expectDates(root, [nextDay]);
			expect(
				findButton(root, `Edit Hall on ${firstDay}: Judge`),
			).toBeUndefined();
			expect(coverage(root)).toEqual(["1", "Unavailable", "1 / 1 (100%)"]);
			click(root, "Retry minutes");
			await flush();
			expectDates(root, [firstDay, nextDay]);
			expect(coverage(root)?.[2]).toBe("2 / 2 (100%)");
			expect(boundaryErrors).toEqual([]);
		} finally {
			dispose();
		}
	});

	it("uses the saved capacity date range even when the summary request failed", async () => {
		const { root, writes, boundaryErrors, dispose } = await mountPage(
			async (call) => (call === 0 ? undefined : capacityAt(1)),
		);
		try {
			click(root, "Edit scheduling dates and gaps");
			const dialog = allEls(root).find(
				(el) =>
					el.props["aria-labelledby"] === "scheduling-capacity-editor-title",
			) as DNode;
			click(dialog, "Use all festival dates");
			await submit(dialog);
			expect(textOf(dialog)).toContain("Capacity preview");
			await submit(dialog);
			expect(writes.map(({ method }) => method)).toEqual(["POST", "PUT"]);
			expectDates(root, [firstDay, nextDay]);
			expect(coverage(root)?.[2]).toBe("2 / 2 (100%)");
			expect(boundaryErrors).toEqual([]);
		} finally {
			dispose();
		}
	});

	it("does not let an older pending summary response widen the newly saved date range", async () => {
		const pending = Promise.withResolvers<SchedulingCapacityResponse>();
		const { root, writes, boundaryErrors, dispose } = await mountPage(
			async (call) =>
				call === 0 ? pending.promise : capacityAt(1, allDatesConfig),
		);
		try {
			click(root, "Edit scheduling dates and gaps");
			const dialog = allEls(root).find(
				(el) =>
					el.props["aria-labelledby"] === "scheduling-capacity-editor-title",
			) as DNode;
			const label = allEls(dialog).find(
				(el) =>
					el.tag === "label" && textOf(el).includes("Scheduling start date"),
			) as DNode;
			const startDate = allEls(label).find((el) => el.tag === "input") as DNode;
			(startDate.props.onInput as (event: unknown) => void)({
				currentTarget: { value: nextDay },
			});
			await submit(dialog);
			await submit(dialog);
			expect(writes.map(({ method }) => method)).toEqual(["POST", "PUT"]);
			expectDates(root, [nextDay]);
			pending.resolve(capacityAt(1, allDatesConfig));
			await flush();
			expectDates(root, [nextDay]);
			expect(coverage(root)?.[2]).toBe("1 / 1 (100%)");
			expect(boundaryErrors).toEqual([]);
		} finally {
			dispose();
		}
	});

	it("blocks a draft whose date becomes excluded while capacity is reloading", async () => {
		const pending = Promise.withResolvers<SchedulingCapacityResponse>();
		const { root, writes, boundaryErrors, dispose } = await mountPage(
			async (call) => {
				if (call < 2) return capacityAt(1, allDatesConfig);
				if (call < 4) return undefined;
				return pending.promise;
			},
		);
		try {
			await refreshAfterRosterEdit(root);
			click(root, "Retry minutes");
			await flush();
			click(root, `Edit Hall on ${firstDay}: Judge`);
			const dialog = assignmentDialog(root);
			pending.resolve(capacityAt(2));
			await flush();
			expectDates(root, [nextDay]);
			expect(textOf(dialog)).toContain(
				"This date is outside the current scheduling dates.",
			);
			expect(findButton(dialog, "Save assignment")?.props.disabled).toBe(true);
			expect(findButton(dialog, "Clear assignment")?.props.disabled).toBe(true);
			await submit(dialog);
			click(dialog, "Clear assignment");
			await flush();
			expect(writes).toEqual([]);
			expect(boundaryErrors).toEqual([]);
		} finally {
			dispose();
		}
	});
});
