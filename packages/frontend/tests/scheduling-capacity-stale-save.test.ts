import { afterEach, describe, expect, it } from "bun:test";
import {
	type DailyRoomAssignmentsResponse,
	evaluateSchedulingCapacity,
	type SchedulingCapacityResponse,
} from "@festival/common";
import { createComponent, createSignal } from "solid-js";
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

const FestivalSchedulingCapacityPanel = await dom(
	"pages/FestivalSchedulingCapacityPanel.tsx",
	"FestivalSchedulingCapacityPanel",
);
const FestivalRoomAssignmentsPage = await dom(
	"pages/FestivalRoomAssignmentsPage.tsx",
	"FestivalRoomAssignmentsPage",
);
const ApiError = (await dom(
	"lib/api/client.ts",
	"ApiError",
)) as unknown as new (
	message: string,
	status: number,
) => Error;

const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
	resetHarness();
});

const hall = { id: "hall", name: "Hall", pianoConfigurations: [] };
const catalogClass = {
	id: "solo",
	displayName: "Solo",
	divisionId: "piano",
	isActive: true,
};
const hoursFrom = (startTime: string) => ({
	startTime,
	endTime: "17:00",
	dayType: "full" as const,
	lunch: { startTime: "12:00", endTime: "12:30" },
	breaks: [
		{ startTime: "10:00", endTime: "10:10" },
		{ startTime: "15:00", endTime: "15:10" },
	],
});

function capacityAt(
	revision: number,
	startTime: string,
): SchedulingCapacityResponse {
	const schedule: DailyRoomAssignmentsResponse = {
		dates: ["2027-04-13"],
		rooms: [hall],
		classes: [{ ...catalogClass, classSubtypeId: "solo" }],
		adjudicators: [],
		assignments: [],
	};
	const input = {
		schedule,
		classes: [catalogClass],
		confirmedCounts: {},
		config: {
			defaultHours: hoursFrom(startTime),
			classRules: [],
			roomDays: [],
		},
	};
	return { ...input, revision, review: evaluateSchedulingCapacity(input) };
}

const byText = (root: DNode, tag: string, text: string) =>
	allEls(root).find((el) => el.tag === tag && textOf(el).includes(text));

/** Mounts the panel, opens the default hours editor, and submits a stale save. */
async function mountAndSubmitStaleSave(
	loadCapacity: (call: number) => Promise<SchedulingCapacityResponse>,
) {
	installBrowserStubs("/org/slug/festival/f/admin/scheduling");
	let loads = 0;
	const api = {
		getCapacity: () => loadCapacity(loads++),
		saveCapacity: async () => {
			throw new ApiError("Capacity settings changed.", 409);
		},
	};
	const refreshed: SchedulingCapacityResponse[] = [];
	const [refresh, setRefresh] = createSignal(0);
	const { root, boundaryErrors } = mountInBoundary(() =>
		createComponent(FestivalSchedulingCapacityPanel, {
			api: async () => api,
			get refresh() {
				return refresh();
			},
			onRefresh: (data: SchedulingCapacityResponse) => refreshed.push(data),
		}),
	);
	await flush();

	const dialog = byText(root, "dialog", "") as DNode;
	Object.assign(dialog, {
		showModal: () => undefined,
		close: () => undefined,
	});
	(dialog as unknown as { open: boolean }).open = false;

	const edit = byText(root, "button", "Edit festival default hours") as DNode;
	(edit.props.onClick as (event: unknown) => void)({ currentTarget: edit });
	await flush();

	const form = allEls(dialog).find((el) => el.tag === "form") as DNode;
	(form.props.onSubmit as (event: unknown) => void)({
		preventDefault: () => undefined,
	});
	await flush();

	return {
		root,
		boundaryErrors,
		refreshed,
		loads: () => loads,
		requestNewerLoad: () => setRefresh((version) => version + 1),
	};
}

describe("scheduling capacity stale save", () => {
	it("hands the latest capacity to the page when a save is rejected as stale", async () => {
		const stale = capacityAt(1, "08:30");
		const latest = capacityAt(2, "09:00");
		const { root, boundaryErrors, refreshed, loads } =
			await mountAndSubmitStaleSave(async (call) =>
				call === 0 ? stale : latest,
			);
		await flush();

		expect(boundaryErrors).toEqual([]);
		expect(textOf(root)).toContain("Capacity settings changed");
		expect(loads()).toBe(2);
		expect(refreshed).toHaveLength(1);
		expect(refreshed[0]?.revision).toBe(2);
		expect(refreshed[0]?.config.defaultHours?.startTime).toBe("09:00");
	});

	it("hands the latest capacity to the page after retrying a failed conflict refresh", async () => {
		const stale = capacityAt(1, "08:30");
		const latest = capacityAt(2, "09:00");
		const { root, boundaryErrors, refreshed, loads } =
			await mountAndSubmitStaleSave(async (call) => {
				if (call === 0) return stale;
				if (call === 1) throw new Error("Temporary load failure");
				return latest;
			});
		await flush();

		expect(textOf(root)).toContain("Could not load scheduling capacity.");
		expect(refreshed).toEqual([]);

		const retry = byText(root, "button", "Retry") as DNode;
		(retry.props.onClick as () => void)();
		await flush();

		expect(boundaryErrors).toEqual([]);
		expect(loads()).toBe(3);
		expect(textOf(root)).not.toContain("Could not load scheduling capacity.");
		expect(refreshed).toEqual([latest]);
	});

	it("does not publish a conflict refresh that a newer capacity load superseded", async () => {
		const stale = capacityAt(1, "08:30");
		const afterConflict = capacityAt(2, "09:00");
		const afterAssignment = capacityAt(3, "10:00");
		let finishConflictLoad: (data: SchedulingCapacityResponse) => void = () =>
			undefined;
		const { boundaryErrors, refreshed, requestNewerLoad } =
			await mountAndSubmitStaleSave((call) => {
				if (call === 0) return Promise.resolve(stale);
				if (call === 1) {
					return new Promise((resolve) => {
						finishConflictLoad = resolve;
					});
				}
				return Promise.resolve(afterAssignment);
			});

		// While the conflict refresh is pending, an assignment save starts a
		// newer capacity load and it finishes first.
		requestNewerLoad();
		await flush();
		finishConflictLoad(afterConflict);
		await flush();

		expect(boundaryErrors).toEqual([]);
		expect(refreshed.map((data) => data.revision)).not.toContain(2);
	});
});

it.each([
	"conflict",
	"summary",
] as const)("keeps newer room hours when the %s response arrives last", async (delayedRequest) => {
	installBrowserStubs("/org/slug/festival/f/admin/room-assignments");
	const stale = capacityAt(1, "08:30");
	const afterConflict = capacityAt(2, "09:00");
	const latest = capacityAt(3, "09:30");
	const conflictResponse = Promise.withResolvers<Response>();
	const summaryResponse = Promise.withResolvers<Response>();
	let reads = 0;
	globalThis.fetch = (async (input, init) => {
		if (!String(input).endsWith("/capacity"))
			return Response.json(stale.schedule);
		if (init?.method === "PUT")
			return Response.json(
				{ error: "Capacity settings changed." },
				{ status: 409 },
			);

		reads += 1;
		if (reads === 1) return Response.json({}, { status: 500 });
		if (reads === 2) return Response.json(stale);
		if (reads === 3) return conflictResponse.promise;
		if (reads === 4 && delayedRequest === "summary")
			return summaryResponse.promise;
		return Response.json(latest);
	}) as typeof fetch;
	const { root, boundaryErrors } = mountInBoundary(() =>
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

	const [dialog] = allEls(root)
		.filter((el) => el.tag === "dialog")
		.filter(
			(el) =>
				el.props["aria-labelledby"] === "scheduling-capacity-editor-title",
		);
	Object.assign(dialog, { showModal: () => undefined, close: () => undefined });
	const edit = byText(root, "button", "Edit festival default hours") as DNode;
	(edit.props.onClick as (event: unknown) => void)({ currentTarget: edit });
	await flush();

	const form = allEls(dialog).find((el) => el.tag === "form") as DNode;
	(form.props.onSubmit as (event: unknown) => void)({
		preventDefault: () => undefined,
	});
	await flush();

	const retry = byText(root, "button", "Retry minutes") as DNode;
	(retry.props.onClick as () => void)();
	await flush();

	const grid = allEls(root).find(
		(el) => el.props["aria-label"] === "Daily room assignments",
	) as DNode;
	if (delayedRequest === "conflict") {
		expect(textOf(grid)).toContain("09:30");
		conflictResponse.resolve(Response.json(afterConflict));
	} else {
		conflictResponse.resolve(Response.json(latest));
		await flush();
		expect(textOf(grid)).toContain("09:30");
		summaryResponse.resolve(Response.json(afterConflict));
	}
	await flush();

	expect(boundaryErrors).toEqual([]);
	expect(textOf(grid)).toContain("09:30");
});
