import { afterEach, describe, expect, it } from "bun:test";
import {
	type DailyRoomAssignmentsResponse,
	evaluateSchedulingCapacity,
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

async function submitDefaultHours(root: DNode) {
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
	await flush();
}

describe("scheduling capacity stale save", () => {
	it("hands the latest capacity to the page when a save is rejected as stale", async () => {
		installBrowserStubs("/org/slug/festival/f/admin/scheduling");
		const stale = capacityAt(1, "08:30");
		const latest = capacityAt(2, "09:00");
		let loads = 0;
		const api = {
			getCapacity: async () => (loads++ === 0 ? stale : latest),
			saveCapacity: async () => {
				throw new ApiError("Capacity settings changed.", 409);
			},
		};
		const refreshed: SchedulingCapacityResponse[] = [];
		const { root, boundaryErrors } = mountInBoundary(() =>
			createComponent(FestivalSchedulingCapacityPanel, {
				api: async () => api,
				refresh: 0,
				onRefresh: (data: SchedulingCapacityResponse) => refreshed.push(data),
			}),
		);
		await flush();

		await submitDefaultHours(root);

		expect(boundaryErrors).toEqual([]);
		expect(textOf(root)).toContain("Capacity settings changed");
		expect(loads).toBe(2);
		expect(refreshed).toHaveLength(1);
		expect(refreshed[0]?.revision).toBe(2);
		expect(refreshed[0]?.config.defaultHours?.startTime).toBe("09:00");
	});

	it("hands the latest capacity to the page after retrying a failed conflict refresh", async () => {
		installBrowserStubs("/org/slug/festival/f/admin/scheduling");
		const stale = capacityAt(1, "08:30");
		const latest = capacityAt(2, "09:00");
		let loads = 0;
		const api = {
			getCapacity: async () => {
				loads++;
				if (loads === 1) return stale;
				if (loads === 2) throw new Error("Temporary load failure");
				return latest;
			},
			saveCapacity: async () => {
				throw new ApiError("Capacity settings changed.", 409);
			},
		};
		const refreshed: SchedulingCapacityResponse[] = [];
		const { root, boundaryErrors } = mountInBoundary(() =>
			createComponent(FestivalSchedulingCapacityPanel, {
				api: async () => api,
				refresh: 0,
				onRefresh: (data: SchedulingCapacityResponse) => refreshed.push(data),
			}),
		);
		await flush();
		await submitDefaultHours(root);

		expect(textOf(root)).toContain("Could not load scheduling capacity.");
		expect(refreshed).toEqual([]);

		const retry = byText(root, "button", "Retry") as DNode;
		(retry.props.onClick as () => void)();
		await flush();

		expect(boundaryErrors).toEqual([]);
		expect(loads).toBe(3);
		expect(textOf(root)).not.toContain("Could not load scheduling capacity.");
		expect(refreshed).toEqual([latest]);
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
