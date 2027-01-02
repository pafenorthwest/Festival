import type { FestivalSummary } from "@festival/common";
import { Show } from "solid-js";
import {
	buildFestivalAdminClassesPath,
	buildFestivalAdminPath,
} from "../lib/routes.js";
import { Button } from "./Button.js";
import { FestivalDashboardButton } from "./FestivalDashboardButton.js";
import {
	FestivalDetailsSection,
	FestivalRegistrationWindowEditor,
} from "./FestivalRegistrationWindowEditor.js";

export interface FestivalRowProps {
	festival: FestivalSummary;
	organizationSlug: string;
	windowSummary: string;
	hasClassSubtypes: boolean;
	orgTimezone: string | null;
	isBusy: boolean;
	isEditingWindow: boolean;
	getIdToken: () => Promise<string | null>;
	onNavigate: (path: string) => void;
	onOpenWindowEditor: () => void;
	onSetPrimary: () => void;
	onWindowSaved: (updated: FestivalSummary) => void;
	onWindowCancel: () => void;
}

export function FestivalRow(props: FestivalRowProps) {
	const dashboardPath = () =>
		buildFestivalAdminPath(props.organizationSlug, props.festival.shortName);
	const classesPath = () =>
		buildFestivalAdminClassesPath(
			props.organizationSlug,
			props.festival.shortName,
		);
	const classesHelpId = () =>
		`class-subtypes-required-${props.festival.shortName}`;

	return (
		<article class="festival-row">
			<FestivalDetailsSection
				festival={props.festival}
				windowSummary={props.windowSummary}
			/>
			<div class="festival-row-actions">
				<FestivalDashboardButton
					festivalShortName={props.festival.shortName}
					path={dashboardPath()}
					onNavigate={props.onNavigate}
				/>
				<Button
					type="button"
					variant="secondary"
					class="festival-classes-button"
					disabled={!props.hasClassSubtypes}
					title={
						props.hasClassSubtypes ? undefined : "Create class subtypes first"
					}
					aria-describedby={
						props.hasClassSubtypes ? undefined : classesHelpId()
					}
					data-preload-path={classesPath()}
					onClick={() => props.onNavigate(classesPath())}
				>
					<span aria-hidden="true">🎓</span> Classes
				</Button>
				<Show when={!props.hasClassSubtypes}>
					<span id={classesHelpId()} class="sr-only">
						Create class subtypes first
					</span>
				</Show>
				<Button
					type="button"
					variant="secondary"
					disabled={!props.orgTimezone}
					onClick={props.onOpenWindowEditor}
				>
					Registration window
				</Button>
				<Show when={!props.festival.isPrimary}>
					<Button
						type="button"
						variant="secondary"
						disabled={props.isBusy}
						onClick={props.onSetPrimary}
					>
						Make primary
					</Button>
				</Show>
			</div>
			<Show when={props.isEditingWindow}>
				<FestivalRegistrationWindowEditor
					festival={props.festival}
					slug={props.organizationSlug}
					timezone={props.orgTimezone}
					getIdToken={props.getIdToken}
					onSaved={props.onWindowSaved}
					onCancel={props.onWindowCancel}
				/>
			</Show>
		</article>
	);
}
