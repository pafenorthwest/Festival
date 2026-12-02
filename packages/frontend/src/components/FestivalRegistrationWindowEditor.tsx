import type { FestivalSummary } from "@festival/common";
import { createEffect, createSignal, Show } from "solid-js";
import { formatDateOnly } from "../app/appFormatting.js";
import type { FestivalDraft } from "../app/appTypes.js";
import { updateFestivalRegistrationWindow } from "../lib/api.js";
import {
	buildRegistrationWindowPayload,
	toRegistrationWindowInputValue,
} from "../pages/adminFestivalsHelpers.js";
import { Button } from "./Button.js";

export interface FestivalDetailsSectionProps {
	festival: FestivalSummary;
	windowSummary: string;
}

export function FestivalDetailsSection(props: FestivalDetailsSectionProps) {
	return (
		<div class="festival-row-details">
			<div class="festival-row-header">
				<strong class="festival-row-name">{props.festival.name}</strong>
				<span class="festival-row-season">
					{props.festival.shortName}
					{props.festival.isPrimary ? " (Primary)" : ""}
				</span>
			</div>
			<div class="festival-row-meta">
				<div class="festival-row-dates">
					<span>Start: {formatDateOnly(props.festival.startDate)}</span>
					<span>End: {formatDateOnly(props.festival.endDate)}</span>
				</div>
				<span class="festival-registration-window">{props.windowSummary}</span>
			</div>
		</div>
	);
}

export interface FestivalRegistrationWindowEditorProps {
	festival: FestivalSummary;
	slug: string;
	timezone: string | null;
	getIdToken: () => Promise<string | null>;
	onSaved: (updated: FestivalSummary) => void;
	onCancel: () => void;
}

export function FestivalRegistrationWindowEditor(
	props: FestivalRegistrationWindowEditorProps,
) {
	const [opensDraft, setOpensDraft] = createSignal(
		props.timezone
			? toRegistrationWindowInputValue(
					props.festival.registrationOpensAt,
					props.timezone,
				)
			: "",
	);
	const [closesDraft, setClosesDraft] = createSignal(
		props.timezone
			? toRegistrationWindowInputValue(
					props.festival.registrationClosesAt,
					props.timezone,
				)
			: "",
	);
	const [opensDirty, setOpensDirty] = createSignal(false);
	const [closesDirty, setClosesDirty] = createSignal(false);
	const [error, setError] = createSignal("");
	const [isSaving, setIsSaving] = createSignal(false);

	let lastFestivalKey = props.festival.shortName;
	createEffect(() => {
		const festivalKey = props.festival.shortName;
		const tz = props.timezone;
		const storedOpens = props.festival.registrationOpensAt;
		const storedCloses = props.festival.registrationClosesAt;
		if (festivalKey !== lastFestivalKey) {
			lastFestivalKey = festivalKey;
			setOpensDirty(false);
			setClosesDirty(false);
		}
		if (!tz) return;
		if (!opensDirty()) {
			setOpensDraft(toRegistrationWindowInputValue(storedOpens, tz));
		}
		if (!closesDirty()) {
			setClosesDraft(toRegistrationWindowInputValue(storedCloses, tz));
		}
	});

	async function handleSave(clear = false) {
		const tz = props.timezone;
		if (!tz) {
			setError("Organization timezone is still loading. Please try again.");
			return;
		}
		const check = buildRegistrationWindowPayload(
			clear ? null : opensDraft(),
			clear ? null : closesDraft(),
			tz,
			clear ? undefined : props.festival,
		);
		if (!check.isValid) {
			setError(check.error);
			return;
		}
		setIsSaving(true);
		setError("");
		try {
			const token = await props.getIdToken();
			if (!token) return;
			const response = await updateFestivalRegistrationWindow(
				token,
				props.slug,
				props.festival.shortName,
				check.payload,
			);
			setOpensDirty(false);
			setClosesDirty(false);
			props.onSaved(response.festival);
		} catch (reason) {
			setError(
				reason instanceof Error
					? reason.message
					: "Registration window could not be updated.",
			);
		} finally {
			setIsSaving(false);
		}
	}

	return (
		<div class="festival-window-editor">
			<p class="muted">
				Organization timezone: {props.timezone ?? "Loading..."}
			</p>
			<div class="festival-window-editor-fields">
				<label class="field">
					<span>Registration opens at</span>
					<input
						type="datetime-local"
						value={opensDraft()}
						onInput={(e) => {
							setOpensDirty(true);
							setOpensDraft(e.currentTarget.value);
						}}
						disabled={isSaving() || !props.timezone}
					/>
				</label>
				<label class="field">
					<span>Registration closes at</span>
					<input
						type="datetime-local"
						value={closesDraft()}
						onInput={(e) => {
							setClosesDirty(true);
							setClosesDraft(e.currentTarget.value);
						}}
						disabled={isSaving() || !props.timezone}
					/>
				</label>
			</div>
			<div class="festival-window-editor-actions">
				<Button
					type="button"
					disabled={isSaving() || !props.timezone}
					onClick={() => void handleSave(false)}
				>
					Save registration window
				</Button>
				<Button
					type="button"
					variant="secondary"
					disabled={isSaving() || !props.timezone}
					onClick={() => void handleSave(true)}
				>
					Clear window
				</Button>
				<Button
					type="button"
					variant="secondary"
					disabled={isSaving()}
					onClick={props.onCancel}
				>
					Cancel
				</Button>
			</div>
			<Show when={error()}>
				<p class="field-error" role="alert">
					{error()}
				</p>
			</Show>
		</div>
	);
}

export interface CreateFestivalFormProps {
	draft: FestivalDraft;
	hasNameError: boolean;
	showNameValidation: boolean;
	nameValidationMessage: string;
	isBusy: boolean;
	timezone?: string | null;
	onUpdateDraft: (updater: (current: FestivalDraft) => FestivalDraft) => void;
	onTouchName: () => void;
	onSubmit: () => void;
}

export function CreateFestivalForm(props: CreateFestivalFormProps) {
	return (
		<>
			<label class="field">
				<span>Festival short name</span>
				<input
					type="text"
					maxLength={64}
					value={props.draft.shortName}
					onInput={(e) =>
						props.onUpdateDraft((c) => ({
							...c,
							shortName: e.currentTarget.value.toLowerCase(),
						}))
					}
				/>
			</label>
			<label class="field">
				<span>Festival name</span>
				<input
					type="text"
					maxLength={255}
					value={props.draft.name}
					onInput={(e) => {
						props.onTouchName();
						props.onUpdateDraft((c) => ({
							...c,
							name: e.currentTarget.value,
						}));
					}}
					aria-invalid={props.hasNameError}
				/>
			</label>
			<Show when={props.showNameValidation && props.nameValidationMessage}>
				<section class="banner error-banner validation-banner">
					{props.nameValidationMessage}
				</section>
			</Show>
			<label class="field">
				<span>Start date</span>
				<input
					type="date"
					value={props.draft.startDate}
					onInput={(e) =>
						props.onUpdateDraft((c) => ({
							...c,
							startDate: e.currentTarget.value,
						}))
					}
				/>
			</label>
			<label class="field">
				<span>End date</span>
				<input
					type="date"
					value={props.draft.endDate}
					onInput={(e) =>
						props.onUpdateDraft((c) => ({
							...c,
							endDate: e.currentTarget.value,
						}))
					}
				/>
			</label>
			<label class="field">
				<span>Registration opens at (optional)</span>
				<input
					type="datetime-local"
					value={props.draft.registrationOpensAt ?? ""}
					onInput={(e) =>
						props.onUpdateDraft((c) => ({
							...c,
							registrationOpensAt: e.currentTarget.value,
						}))
					}
				/>
			</label>
			<label class="field">
				<span>Registration closes at (optional)</span>
				<input
					type="datetime-local"
					value={props.draft.registrationClosesAt ?? ""}
					onInput={(e) =>
						props.onUpdateDraft((c) => ({
							...c,
							registrationClosesAt: e.currentTarget.value,
						}))
					}
				/>
			</label>
			<Show when={props.timezone !== undefined}>
				<p class="muted">
					Registration window timezone: {props.timezone ?? "Loading..."}
				</p>
			</Show>
			<Button type="button" onClick={props.onSubmit} disabled={props.isBusy}>
				Create festival
			</Button>
		</>
	);
}

export function OrganizationTimezoneErrorBanner(props: {
	error: string;
	isRetrying: boolean;
	onRetry: () => void;
}) {
	return (
		<Show when={props.error}>
			<div class="banner error-banner" role="alert">
				<span>{props.error}</span>
				<Button
					type="button"
					variant="secondary"
					disabled={props.isRetrying}
					onClick={props.onRetry}
				>
					Retry
				</Button>
			</div>
		</Show>
	);
}
