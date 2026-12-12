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
const ApiError = (await dom(
	"lib/api/client.ts",
	"ApiError",
)) as unknown as new (
	message: string,
	status: number,
) => Error;

afterEach(resetHarness);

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

describe("room assignments page wiring", () => {
	it("applies a refreshed capacity to the grid and net-minutes summary", async () => {
		const page = await Bun.file(
			new URL("../src/pages/FestivalRoomAssignmentsPage.tsx", import.meta.url),
		).text();

		expect(page).toContain(
			"onRefresh={(latest) => mutateCapacitySummary(latest)}",
		);
		expect(page).toContain("capacity={capacityData()}");
	});
});
