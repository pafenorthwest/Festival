import {
	effectiveSchedulingDates,
	isWednesdayDate,
	type SchedulingCapacityConfig,
} from "@festival/common";
import { For } from "solid-js";
import { Button } from "../components/Button.js";

type DateSettings = Pick<
	SchedulingCapacityConfig,
	"festivalDates" | "wednesdayDeadline"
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

	function changeRange(festivalDates: DateSettings["festivalDates"]) {
		const wednesdayDeadline = props.settings.wednesdayDeadline;
		const withinRange =
			!festivalDates ||
			(wednesdayDeadline &&
				festivalDates.startDate <= wednesdayDeadline &&
				wednesdayDeadline <= festivalDates.endDate);
		props.onChange({
			festivalDates,
			wednesdayDeadline: withinRange ? wednesdayDeadline : undefined,
		});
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
					<For each={wednesdays()}>
						{(date) => <option value={date}>{date}</option>}
					</For>
				</select>
			</label>
		</>
	);
}
