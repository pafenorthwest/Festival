import { describe, expect, it } from "bun:test";
import type {
	SchedulingCapacityClassRule,
	SchedulingCapacityConfig,
} from "@festival/common";
import { createComponent, createSignal } from "solid-js";
import {
	allEls,
	type DNode,
	dom,
	mountInBoundary,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const DatesEditor = await dom(
	"pages/SchedulingCapacityDatesEditor.tsx",
	"SchedulingCapacityDatesEditor",
);
const ClassEditor = await dom(
	"pages/SchedulingCapacityClassEditor.tsx",
	"SchedulingCapacityClassEditor",
);

function field(root: DNode, name: string, tag = "input"): DNode {
	const label = allEls(root).find(
		(el) => el.tag === "label" && textOf(el).includes(name),
	);
	const input = label && allEls(label).find((el) => el.tag === tag);
	if (!input) throw new Error(`Missing field ${name}`);
	return input;
}

function event(el: DNode, handler: string, currentTarget: object) {
	(el.props[handler] as (event: unknown) => void)({ currentTarget });
}

describe("scheduling capacity date editor", () => {
	it("keeps a stale Wednesday visible and allows a range correction or an explicit reset", () => {
		type Settings = Pick<
			SchedulingCapacityConfig,
			"festivalDates" | "wednesdayDeadline"
		>;
		const [settings, setSettings] = createSignal<Settings>({
			festivalDates: { startDate: "2027-04-13", endDate: "2027-04-14" },
			wednesdayDeadline: "2027-04-21",
		});
		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(DatesEditor, {
				get settings() {
					return settings();
				},
				scheduleDates: ["2027-04-13", "2027-04-14", "2027-04-21"],
				onChange: setSettings,
			}),
		);
		try {
			const deadline = field(root, "Wednesday deadline", "select");
			const end = field(root, "Scheduling end date");
			const start = field(root, "Scheduling start date");
			expect(deadline.props.value).toBe("2027-04-21");
			expect(textOf(deadline)).toContain("2027-04-21 (unavailable)");
			expect(deadline.props["aria-invalid"]).toBe(true);

			event(end, "onInput", { value: "2027-04-21" });
			expect(deadline.props["aria-invalid"]).toBe(false);
			expect(textOf(deadline)).not.toContain("unavailable");
			event(end, "onInput", { value: "" });
			expect(settings().wednesdayDeadline).toBe("2027-04-21");
			event(end, "onInput", { value: "2027-04-13" });
			event(start, "onInput", { value: "2027-04-14" });
			expect(settings().wednesdayDeadline).toBe("2027-04-21");
			event(end, "onInput", { value: "2027-04-21" });
			expect(deadline.props.value).toBe("2027-04-21");
			expect(deadline.props["aria-invalid"]).toBe(false);
			event(deadline, "onChange", { value: "" });
			expect(settings().wednesdayDeadline).toBeUndefined();
			expect(boundaryErrors).toEqual([]);
		} finally {
			dispose();
		}
	});
});

describe("scheduling capacity section limit editor", () => {
	it("leaves cleared numeric fields empty without corrupting the rule or opposite bounds", () => {
		const [rule, setRule] = createSignal<SchedulingCapacityClassRule>({
			classId: "solo",
			code: "PS.6-7",
			playingMinutes: 5,
			oralMinutes: 6,
			sectionLimits: { min: 3, max: 5 },
			requiredPianoType: null,
			minimumPianoCount: 0,
			otherEquipment: "",
			allowTueWedSplit: false,
		});
		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(ClassEditor, {
				get rule() {
					return rule();
				},
				wednesdayDeadlineDate: null,
				onChange: setRule,
			}),
		);
		try {
			const min = field(root, "Minimum entries per section");
			const max = field(root, "Maximum entries per section");
			const override = field(root, "Override default section limits");
			const oral = field(root, "Oral adjudication minutes per entry");
			min.props.value = "";
			event(min, "onInput", { valueAsNumber: NaN });
			expect(rule().sectionLimits).toEqual({ min: 3, max: 5 });
			expect(max.props.min).toBe(3);
			expect(min.props.required).toBe(true);
			event(oral, "onInput", { valueAsNumber: 7 });
			expect(min.props.value).toBe("");
			event(override, "onChange", { checked: false });
			expect(rule().sectionLimits).toBeUndefined();
			expect(min.props.readOnly).toBe(true);
			event(override, "onChange", { checked: true });
			expect(rule().sectionLimits).toEqual({ min: 3, max: 5 });
			expect(min.props.readOnly).toBe(false);
			max.props.value = "";
			event(max, "onInput", { valueAsNumber: NaN });
			expect(rule().sectionLimits).toEqual({ min: 3, max: 5 });
			expect(min.props.max).toBe(5);
			event(min, "onInput", { valueAsNumber: 4 });
			expect(max.props.value).toBe("");
			event(max, "onInput", { valueAsNumber: 6 });
			expect(rule().sectionLimits).toEqual({ min: 4, max: 6 });
			expect(min.props.max).toBe(6);
			expect(max.props.min).toBe(4);
			expect(boundaryErrors).toEqual([]);
		} finally {
			dispose();
		}
	});
});
