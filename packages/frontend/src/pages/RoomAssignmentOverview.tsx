import type {
	DailyRoomAssignmentsResponse,
	SchedulingAdjudicatorDto,
	SchedulingCapacityResponse,
} from "@festival/common";
import { type ComponentProps, For, Show } from "solid-js";
import { Button } from "../components/Button.js";
import { FestivalRoomAssignmentGrid } from "./FestivalRoomAssignmentGrid.js";

export function RoomAssignmentOverview(props: {
	data: DailyRoomAssignmentsResponse;
	effectiveSchedule: DailyRoomAssignmentsResponse | undefined;
	capacity: SchedulingCapacityResponse | undefined;
	classNames: ReadonlyMap<string, string>;
	onEditAssignment: ComponentProps<typeof FestivalRoomAssignmentGrid>["onEdit"];
	onEditAdjudicator: (
		adjudicator: SchedulingAdjudicatorDto | undefined,
		button: HTMLButtonElement,
	) => void;
}) {
	return (
		<>
			<Show when={props.effectiveSchedule?.dates.length === 0}>
				<p>Add festival performance dates before making assignments.</p>
			</Show>
			<Show when={props.data.rooms.length === 0}>
				<p>Add rooms for this festival before making assignments.</p>
			</Show>
			<Show when={props.data.classes.length === 0}>
				<p>Add active festival classes to define adjudicator qualifications.</p>
			</Show>
			<Show when={props.effectiveSchedule}>
				{(effective) => (
					<Show
						when={effective().rooms.length > 0 && effective().dates.length > 0}
					>
						<FestivalRoomAssignmentGrid
							data={effective()}
							capacity={props.capacity}
							onEdit={props.onEditAssignment}
						/>
					</Show>
				)}
			</Show>
			<h3>Adjudicators</h3>
			<Show
				when={props.data.adjudicators.length > 0}
				fallback={<p>No adjudicators yet.</p>}
			>
				<ul>
					<For each={props.data.adjudicators}>
						{(adjudicator) => (
							<li>
								<Button
									type="button"
									variant="secondary"
									aria-label={`Edit adjudicator ${adjudicator.name}`}
									onClick={(event) =>
										props.onEditAdjudicator(adjudicator, event.currentTarget)
									}
								>
									{adjudicator.name}
								</Button>{" "}
								{adjudicator.qualifiedClassIds
									.map((id) => props.classNames.get(id) ?? "Inactive class")
									.join(", ")}
							</li>
						)}
					</For>
				</ul>
			</Show>
			<Button
				type="button"
				variant="secondary"
				disabled={props.data.classes.length === 0}
				onClick={(event) =>
					props.onEditAdjudicator(undefined, event.currentTarget)
				}
			>
				Add adjudicator
			</Button>
		</>
	);
}
