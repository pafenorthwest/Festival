import {
	effectiveSchedulingDates,
	effectiveSchedulingSectionLimits,
	resolveSchedulingClassDateWindow,
	type SchedulingCapacityCatalogClass,
	type SchedulingCapacityClassRule,
	type SchedulingCapacityIssue,
	type SchedulingCapacityResponse,
} from "@festival/common";
import { createMemo, For, Index, Show } from "solid-js";
import { Button } from "../components/Button.js";
import { describeAssignmentHours } from "./room-assignment-summary.js";

export function SchedulingCapacityReport(props: {
	data: SchedulingCapacityResponse;
	editDisabled?: boolean;
	onEditRoomDay?: (
		date: string,
		roomId: string,
		button: HTMLButtonElement,
	) => void;
}) {
	const review = () => props.data.review;
	const classNames = createMemo(
		() => new Map(props.data.classes.map((item) => [item.id, item])),
	);
	const classDateWindows = createMemo(
		() =>
			new Map(
				props.data.config.classRules.map((rule) => {
					const { earliestFinishDate, latestFinishDate } =
						resolveSchedulingClassDateWindow(
							rule,
							review().wednesdayDeadlineDate,
						);
					return [
						rule.classId,
						describeFinishDates(earliestFinishDate, latestFinishDate),
					];
				}),
			),
	);
	const confirmedClasses = createMemo(() =>
		review().classes.filter((item) => item.confirmedCount > 0),
	);
	const reportIssues = createMemo(() => {
		const rowIssues = new Set(
			[...review().roomDays, ...confirmedClasses(), ...review().divisions]
				.flatMap((item) => item.issues)
				.map((issue) => issue.message),
		);
		return review().issues.filter((issue) => !rowIssues.has(issue.message));
	});
	const roomHours = (date: string, roomId: string) =>
		describeAssignmentHours(props.data.config, date, roomId);
	const effectiveDates = () =>
		effectiveSchedulingDates(props.data.schedule.dates, props.data.config);

	return (
		<>
			<p>
				Class capacity includes only rooms with staff-verified equipment.
				Estimates use confirmed registrations, and classes can share the same
				minutes. Review timing and resources before scheduling.
			</p>
			<p>
				Scheduling dates:{" "}
				{effectiveDates().length
					? `${effectiveDates()[0]} through ${effectiveDates().at(-1)}`
					: "None configured"}
				.
			</p>
			<Show when={review().wednesdayDeadlineDate}>
				{(date) => (
					<p>
						Applicable Concerto classes default to a latest finish date of{" "}
						{date()}.
					</p>
				)}
			</Show>
			<CapacityIssues issues={reportIssues()} />
			<EffectiveClassRules data={props.data} />

			<h3>Daily room capacity</h3>
			<Show
				when={review().roomDays.length > 0}
				fallback={<p>Add festival dates and rooms to review daily capacity.</p>}
			>
				<div class="classes-table-scroll">
					<table
						class="scheduling-capacity-table"
						aria-label="Daily room capacity"
					>
						<thead>
							<tr>
								<th scope="col">Date</th>
								<th scope="col">Room</th>
								<th scope="col">Adjudicator</th>
								<th scope="col">Open hours</th>
								<th scope="col">Unavailable (min)</th>
								<th scope="col">Lunch and breaks (min)</th>
								<th scope="col">Net judging time (min)</th>
								<th scope="col">Review</th>
							</tr>
						</thead>
						<tbody>
							<Index each={review().roomDays}>
								{(item) => (
									<tr>
										<td>{item().date}</td>
										<th scope="row">{item().roomName}</th>
										<td>{item().adjudicatorName ?? "Unassigned"}</td>
										<td>
											<Show
												when={roomHours(item().date, item().roomId)}
												fallback="—"
											>
												{(hours) => (
													<>
														{hours().time}
														<small>
															{hours().source} · {item().rawMinutes} min
														</small>
													</>
												)}
											</Show>
										</td>
										<td>{item().blockedMinutes}</td>
										<td>{item().breakAndLunchMinutes}</td>
										<td>{item().usableMinutes}</td>
										<td>
											<CapacityIssues issues={item().issues} />
											<Show when={props.onEditRoomDay}>
												<Button
													id={`capacity-room-day-${item().date}-${encodeURIComponent(item().roomId)}`}
													type="button"
													variant="secondary"
													disabled={props.editDisabled}
													aria-label={`Edit hours and equipment for ${item().roomName} on ${item().date}`}
													onClick={(event) =>
														props.onEditRoomDay?.(
															item().date,
															item().roomId,
															event.currentTarget,
														)
													}
												>
													Edit hours and equipment
												</Button>
											</Show>
										</td>
									</tr>
								)}
							</Index>
						</tbody>
					</table>
				</div>
			</Show>

			<h3>Confirmed demand by division</h3>
			<Show
				when={review().divisions.length > 0}
				fallback={<p>No confirmed division demand.</p>}
			>
				<div class="classes-table-scroll">
					<table
						class="scheduling-capacity-table"
						aria-label="Confirmed demand by division"
					>
						<thead>
							<tr>
								<th scope="col">Division</th>
								<th scope="col">Estimated demand</th>
								<th scope="col">Eligible minutes</th>
								<th scope="col">Issues</th>
							</tr>
						</thead>
						<tbody>
							<For each={review().divisions}>
								{(item) => (
									<tr>
										<th scope="row">{item.divisionName}</th>
										<td>{formatDuration(item.estimatedSeconds)}</td>
										<td>{item.eligibleCapacityMinutes}</td>
										<td>
											<CapacityIssues issues={item.issues} />
										</td>
									</tr>
								)}
							</For>
						</tbody>
					</table>
				</div>
			</Show>

			<h3>Confirmed demand by class code</h3>
			<Show
				when={confirmedClasses().length > 0}
				fallback={<p>No confirmed registrations for this festival.</p>}
			>
				<div class="classes-table-scroll">
					<table
						class="scheduling-capacity-table"
						aria-label="Confirmed demand by class code"
					>
						<thead>
							<tr>
								<th scope="col">Class code</th>
								<th scope="col">Division</th>
								<th scope="col">Confirmed</th>
								<th scope="col">Estimated demand</th>
								<th scope="col">Eligible minutes</th>
								<th scope="col">By Wednesday (min)</th>
								<th scope="col">Eligible rooms and dates</th>
								<th scope="col">Issues</th>
							</tr>
						</thead>
						<tbody>
							<For each={confirmedClasses()}>
								{(item) => (
									<tr>
										<th scope="row">
											{item.code ?? "Code missing"}
											<small>
												{classNames().get(item.classId)?.displayName ??
													item.classId}
											</small>
											<Show when={classDateWindows().get(item.classId)}>
												{(window) => <small>{window()}</small>}
											</Show>
										</th>
										<td>
											{classNames().get(item.classId)?.divisionName ??
												item.divisionId}
										</td>
										<td>{item.confirmedCount}</td>
										<td>
											{item.estimatedSeconds === null
												? "—"
												: formatDuration(item.estimatedSeconds)}
										</td>
										<td>{item.eligibleCapacityMinutes}</td>
										<td>{item.wednesdayCapacityMinutes ?? "—"}</td>
										<td>
											<Show
												when={item.eligibleRoomDays.length > 0}
												fallback="None"
											>
												<ul class="scheduling-capacity-list">
													<For each={item.eligibleRoomDays}>
														{(window) => (
															<li>
																{window.roomName}, {window.date} (
																{window.usableMinutes} min)
															</li>
														)}
													</For>
												</ul>
											</Show>
										</td>
										<td>
											<CapacityIssues issues={item.issues} />
										</td>
									</tr>
								)}
							</For>
						</tbody>
					</table>
				</div>
			</Show>
		</>
	);
}

function EffectiveClassRules(props: { data: SchedulingCapacityResponse }) {
	const rows = createMemo(() => {
		const rules = new Map(
			props.data.config.classRules.map((rule) => [rule.classId, rule]),
		);
		return props.data.classes
			.filter(
				(item) =>
					item.isActive ||
					rules.has(item.id) ||
					props.data.confirmedCounts[item.id],
			)
			.map((item) => ({ catalogClass: item, rule: rules.get(item.id) }))
			.sort(
				(a, b) =>
					(a.rule?.code ?? "").localeCompare(b.rule?.code ?? "") ||
					a.catalogClass.displayName.localeCompare(b.catalogClass.displayName),
			);
	});
	return (
		<>
			<h3>Effective class rules</h3>
			<Show
				when={rows().length > 0}
				fallback={<p>No classes configured for this festival.</p>}
			>
				<div class="classes-table-scroll">
					<table
						class="scheduling-capacity-table"
						aria-label="Effective class rules"
					>
						<thead>
							<tr>
								<th scope="col">Class code</th>
								<th scope="col">Published performance minutes</th>
								<th scope="col">Scheduling Playing minutes</th>
								<th scope="col">Scheduling Oral minutes</th>
								<th scope="col">Entries per section</th>
								<th scope="col">Limits source</th>
							</tr>
						</thead>
						<tbody>
							<For each={rows()}>
								{(row) => <EffectiveClassRuleRow {...row} />}
							</For>
						</tbody>
					</table>
				</div>
			</Show>
		</>
	);
}

function EffectiveClassRuleRow(props: {
	catalogClass: SchedulingCapacityCatalogClass;
	rule?: SchedulingCapacityClassRule;
}) {
	const limits = createMemo(() =>
		props.rule ? effectiveSchedulingSectionLimits(props.rule) : undefined,
	);
	return (
		<tr>
			<th scope="row">
				{props.rule?.code ?? "Code missing"}
				<small>{props.catalogClass.displayName}</small>
			</th>
			<td>{props.catalogClass.performanceMinutes ?? "—"}</td>
			<td>
				{props.rule?.playingMinutes ?? "—"}
				<Show
					when={
						props.rule &&
						props.catalogClass.performanceMinutes !== undefined &&
						props.catalogClass.performanceMinutes !== props.rule.playingMinutes
					}
				>
					<small>Differs from published value</small>
				</Show>
			</td>
			<td>{props.rule?.oralMinutes ?? "—"}</td>
			<td>
				<Show when={limits()} fallback="—">
					{(sectionLimits) => `${sectionLimits().min}–${sectionLimits().max}`}
				</Show>
			</td>
			<td>
				<Show when={limits()} fallback="—">
					{(sectionLimits) =>
						sectionLimits().source === "override" ? "Override" : "Default"
					}
				</Show>
			</td>
		</tr>
	);
}

function CapacityIssues(props: { issues: readonly SchedulingCapacityIssue[] }) {
	return (
		<Show when={props.issues.length > 0}>
			<ul class="scheduling-capacity-list">
				<For each={props.issues}>{(issue) => <li>{issue.message}</li>}</For>
			</ul>
		</Show>
	);
}

function formatDuration(seconds: number) {
	const minutes = Math.floor(seconds / 60);
	const remaining = seconds % 60;
	return remaining ? `${minutes} min ${remaining} sec` : `${minutes} min`;
}

function describeFinishDates(earliest: string | null, latest: string | null) {
	if (earliest && latest) return `${earliest} through ${latest}`;
	if (earliest) return `From ${earliest}`;
	return latest ? `Through ${latest}` : "";
}
