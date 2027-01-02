import type {
	DailyRoomAssignmentsResponse,
	SchedulingCapacityResponse,
} from "@festival/common";
import { createMemo, Show } from "solid-js";
import { Button } from "../components/Button.js";
import {
	formatMinutes,
	summarizeAdjudicationMinutes,
	summarizeAssignmentCoverage,
} from "./room-assignment-summary.js";

export function RoomAssignmentSummaryCards(props: {
	schedule: DailyRoomAssignmentsResponse | undefined;
	capacity: SchedulingCapacityResponse | undefined;
	loading: boolean;
	failed: boolean;
	onRetry: () => void;
}) {
	const coverage = createMemo(() => {
		const schedule = props.schedule;
		return schedule ? summarizeAssignmentCoverage(schedule) : undefined;
	});
	const unknownCoverage = () => (props.failed ? "Unavailable" : "—");
	const coverageLabel = () => {
		const summary = coverage();
		if (!summary) return unknownCoverage();
		const { totalRoomDays, assignedRoomDays } = summary;
		if (!totalRoomDays) return "—";
		return `${assignedRoomDays} / ${totalRoomDays} (${Math.round((assignedRoomDays / totalRoomDays) * 100)}%)`;
	};
	const minutes = createMemo(() => {
		const data = props.capacity;
		return data ? summarizeAdjudicationMinutes(data) : undefined;
	});
	const minutesLabel = () => {
		const summary = minutes();
		if (!summary) return props.failed ? "Unavailable" : "—";
		if (summary.staffedRoomDays === 0) return "0 min";
		if (summary.countedRoomDays === 0) return "Unavailable";
		const label = formatMinutes(summary.netMinutes);
		return summary.incompleteRoomDays + summary.equipmentUnverifiedRoomDays > 0
			? `${label} (incomplete)`
			: label;
	};

	return (
		<section class="room-assignment-summary" aria-label="Scheduling summary">
			<div class="room-assignment-summary-card">
				<span class="room-assignment-summary-label">Room-days</span>
				<strong class="room-assignment-summary-value">
					{coverage()?.totalRoomDays.toLocaleString() ?? unknownCoverage()}
				</strong>
				<p>Listed rooms × scheduling dates.</p>
			</div>
			<div class="room-assignment-summary-card" aria-busy={props.loading}>
				<span class="room-assignment-summary-label">
					Net adjudication minutes
				</span>
				<strong class="room-assignment-summary-value">{minutesLabel()}</strong>
				<p>
					Estimated from validated hours for staffed room-days, after lunch,
					breaks, and unavailable time, with the daily adjudicator budget
					applied.
				</p>
				<Show when={props.loading}>
					<p role="status">
						{props.capacity ? "Refreshing minutes." : "Loading minutes."}
					</p>
				</Show>
				<Show when={props.failed}>
					<p role="alert">Could not load adjudication minutes.</p>
					<Button
						type="button"
						variant="secondary"
						onClick={() => props.onRetry()}
					>
						Retry minutes
					</Button>
				</Show>
				<Show when={minutes()?.incompleteRoomDays}>
					<p>
						{minutes()?.incompleteRoomDays} staffed room-days need valid hours
						or qualified classes and are excluded.
					</p>
				</Show>
				<Show when={minutes()?.equipmentUnverifiedRoomDays}>
					<p>
						{minutes()?.equipmentUnverifiedRoomDays} counted room-days have
						equipment not yet verified for assigned classes.
					</p>
				</Show>
			</div>
			<div class="room-assignment-summary-card">
				<span class="room-assignment-summary-label">
					Daily assignment coverage
				</span>
				<strong class="room-assignment-summary-value">{coverageLabel()}</strong>
				<p>
					Unique room-days with a daily assignment. Timed generation windows
					appear in the capacity report.
				</p>
			</div>
		</section>
	);
}
