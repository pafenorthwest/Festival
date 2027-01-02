import {
	ADJUDICATOR_DAY_BUDGET_MINUTES,
	effectiveSchedulingDates,
	effectiveSchedulingGaps,
	isWednesdayDate,
	PERFORMER_TRANSITION_SECONDS,
	type SchedulingCapacityConfig,
} from "@festival/common";
import { For, Show } from "solid-js";
import { Button } from "../components/Button.js";
import { SchedulingCapacityNumberField } from "./SchedulingCapacityNumberField.js";

type DateSettings = Pick<
	SchedulingCapacityConfig,
	| "festivalDates"
	| "wednesdayDeadline"
	| "accompanistGapMinutes"
	| "transitionFormGapMinutes"
>;

export function SchedulingCapacityDatesEditor(props: {
	settings: DateSettings;
	scheduleDates: string[];
	onChange: (settings: DateSettings) => void;
}) {
	const firstDate = () => props.scheduleDates[0] ?? "";
	const lastDate = () => props.scheduleDates.at(-1) ?? "";
	const range = () =>
		props.settings.festivalDates ?? {
			startDate: firstDate(),
			endDate: lastDate(),
		};
	const wednesdays = () =>
		effectiveSchedulingDates(props.scheduleDates, {
			classRules: [],
			roomDays: [],
			...props.settings,
		}).filter(isWednesdayDate);
	const gaps = () => effectiveSchedulingGaps(props.settings);
	const staleDeadline = () => {
		const deadline = props.settings.wednesdayDeadline;
		return deadline && !wednesdays().includes(deadline) ? deadline : undefined;
	};
	const deadlineOptions = () => {
		const stale = staleDeadline();
		return stale ? [...wednesdays(), stale].sort() : wednesdays();
	};

	function changeRange(festivalDates: DateSettings["festivalDates"]) {
		props.onChange({ ...props.settings, festivalDates });
	}

	return (
		<>
			<p>
				Choose scheduling dates within the festival's {firstDate()} through{" "}
				{lastDate()} date range.
			</p>
			<div class="scheduling-capacity-fields">
				<label class="field">
					<span>Scheduling start date</span>
					<input
						type="date"
						required
						min={firstDate()}
						max={range().endDate}
						value={range().startDate}
						onInput={(event) =>
							changeRange({ ...range(), startDate: event.currentTarget.value })
						}
					/>
				</label>
				<label class="field">
					<span>Scheduling end date</span>
					<input
						type="date"
						required
						min={range().startDate}
						max={lastDate()}
						value={range().endDate}
						onInput={(event) =>
							changeRange({ ...range(), endDate: event.currentTarget.value })
						}
					/>
				</label>
			</div>
			<div>
				<Button
					type="button"
					variant="secondary"
					disabled={!props.settings.festivalDates}
					onClick={() => changeRange(undefined)}
				>
					Use all festival dates
				</Button>
			</div>
			<label class="field">
				<span>Wednesday deadline</span>
				<select
					value={props.settings.wednesdayDeadline ?? ""}
					aria-invalid={Boolean(staleDeadline())}
					onChange={(event) =>
						props.onChange({
							...props.settings,
							wednesdayDeadline: event.currentTarget.value || undefined,
						})
					}
				>
					<option value="">
						First Wednesday in scheduling dates{" "}
						{wednesdays()[0] ? `(${wednesdays()[0]})` : "(none)"}
					</option>
					<For each={deadlineOptions()}>
						{(date) => (
							<option value={date}>
								{date}
								{date === staleDeadline() ? " (unavailable)" : ""}
							</option>
						)}
					</For>
				</select>
			</label>
			<Show when={staleDeadline()}>
				<p role="alert">
					Choose a Wednesday within the scheduling dates, or use the first
					Wednesday default.
				</p>
			</Show>
			<h4>Generation gaps</h4>
			<div class="scheduling-capacity-fields">
				<SchedulingCapacityNumberField
					label="Accompanist gap (minutes)"
					min={1}
					value={gaps().accompanistGapMinutes}
					onChange={(accompanistGapMinutes) =>
						props.onChange({ ...props.settings, accompanistGapMinutes })
					}
				/>
				<SchedulingCapacityNumberField
					label="Transition and staff form gap (minutes)"
					min={1}
					value={gaps().transitionFormGapMinutes}
					onChange={(transitionFormGapMinutes) =>
						props.onChange({ ...props.settings, transitionFormGapMinutes })
					}
				/>
			</div>
			<p>
				Fixed scheduling policies: {PERFORMER_TRANSITION_SECONDS} seconds per
				performer transition and a maximum {ADJUDICATOR_DAY_BUDGET_MINUTES}{" "}
				minutes per adjudicator per day.
			</p>
		</>
	);
}
