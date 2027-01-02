// biome-ignore-all lint/a11y/useSemanticElements: Listing tables use the shared grid layout with explicit table roles.
// biome-ignore-all lint/a11y/useFocusableInteractive: Table rows and headers are static. The controls inside them are focusable.
import { For, Match, Show, Switch } from "solid-js";
import { Button } from "../../components/Button.js";
import { buildFestivalRegistrationClassPath } from "../../lib/routes.js";
import { formatPrerequisiteBlockerMessage } from "./registrationBlockers.js";
import type {
	FestivalClassRegistrationPageProps,
	FestivalRegistrationPageState,
} from "./useFestivalRegistrationPage.js";

interface ClassResultsProps {
	page: FestivalClassRegistrationPageProps;
	state: FestivalRegistrationPageState;
}

type EligibleClass =
	FestivalRegistrationPageState["eligibleClasses"] extends () => (infer T)[]
		? T
		: never;

function ClassRowActionButton(props: {
	page: FestivalClassRegistrationPageProps;
	state: FestivalRegistrationPageState;
	classId: string;
	status: string;
}) {
	const { page, state } = props;
	const isWaitlist = () => props.status === "Waitlist";
	return (
		<Switch>
			<Match when={props.status === "Purchased"}>
				<Button
					type="button"
					variant="secondary"
					onClick={() => page.app.navigate(`/org/${page.slug}/account/classes`)}
				>
					View registration
				</Button>
			</Match>
			<Match
				when={
					props.status !== "In cart" && props.status !== "Waitlist confirmed"
				}
			>
				<Button
					type="button"
					variant={isWaitlist() ? "secondary" : "primary"}
					disabled={
						state.isRegistrationBlocked() ||
						state.options.classesLoading() ||
						(!isWaitlist() &&
							!state.classOptionEligibility.isEligible(props.classId))
					}
					onClick={() =>
						page.app.navigate(
							buildFestivalRegistrationClassPath(
								page.slug,
								page.festivalSlug,
								props.classId,
							),
						)
					}
				>
					{isWaitlist()
						? state.classOptionEligibility.getOption(props.classId)
								?.waitlistRequiredPrerequisite
							? "View Waitlist"
							: "Join Waitlist"
						: "Register"}
				</Button>
			</Match>
		</Switch>
	);
}

function statusToneClass(status: string): string {
	if (status === "Available" || status === "Waitlist confirmed")
		return "parent-status-available";
	if (status === "Waitlist") return "parent-status-waitlist";
	return "parent-status-neutral";
}

function ClassResultRow(props: ClassResultsProps & { cls: EligibleClass }) {
	const { state, cls } = props;
	const rowStatus = () => {
		return !state.isPurchased(cls.id) && state.isWaitlistConfirmed(cls.id)
			? "Waitlist confirmed"
			: state.status(cls.id);
	};
	return (
		<div class="listing-table-row" role="row">
			<span role="cell" class="parent-class-name">
				<strong>{cls.displayName}</strong>
				<Show when={cls.collaborative}>
					<span class="parent-badge parent-status-neutral">
						Ensemble ({cls.minimumPerformers ?? 3}–{cls.maximumPerformers ?? 6})
					</span>
				</Show>
				<Show
					when={
						!state.classOptionEligibility.isEligible(cls.id) &&
						rowStatus() !== "In cart" &&
						rowStatus() !== "Purchased" &&
						rowStatus() !== "Waitlist" &&
						rowStatus() !== "Waitlist confirmed"
					}
				>
					<small class="muted">
						{(() => {
							const info = state.classOptionEligibility.getOption(cls.id);
							if (info?.reasonCode === "MISSING_PREREQUISITE") {
								return formatPrerequisiteBlockerMessage(
									info.missingPrerequisite ?? info.dependencyDescriptor,
								);
							}
							return state.classOptionEligibility.selectedReason(cls.id);
						})()}
					</small>
				</Show>
			</span>
			<span role="cell" class="listing-table-badges parent-class-status">
				<span class={`parent-badge ${statusToneClass(rowStatus())}`}>
					{rowStatus()}
				</span>
			</span>
			<span role="cell" data-label="Age range">
				{cls.minimumAge}–{cls.maximumAge}
			</span>
			<span role="cell" data-label="Pieces">
				Up to {cls.maximumPerformancePieces}
			</span>
			<span role="cell" data-label="Duration">
				{cls.performanceMinutes} min
			</span>
			<span role="cell" data-label="Price">
				${cls.price}
			</span>
			<span role="cell" class="listing-table-actions parent-class-action">
				<ClassRowActionButton
					page={props.page}
					state={state}
					classId={cls.id}
					status={rowStatus()}
				/>
			</span>
		</div>
	);
}

/** Class results for the selected performer, one comparable row per class. */
export function FestivalClassResultsTable(props: ClassResultsProps) {
	return (
		<div class="parent-class-table-wrap">
			<div
				class="listing-table parent-class-table"
				role="table"
				aria-label="Class results"
			>
				<div class="listing-table-header" role="row">
					<span role="columnheader">Class</span>
					<span role="columnheader">Status</span>
					<span role="columnheader">Age range</span>
					<span role="columnheader">Pieces</span>
					<span role="columnheader">Duration</span>
					<span role="columnheader">Price</span>
					<span role="columnheader">Action</span>
				</div>
				<For each={props.state.eligibleClasses()}>
					{(cls) => (
						<ClassResultRow page={props.page} state={props.state} cls={cls} />
					)}
				</For>
			</div>
		</div>
	);
}
