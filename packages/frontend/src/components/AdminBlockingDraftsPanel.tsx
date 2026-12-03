import type { AdminBlockingDraftDto } from "@festival/common";
import { createEffect, createSignal, For, Show } from "solid-js";
import {
	discardAdminDraftRegistration,
	listClassSubtypeBlockingDrafts,
} from "../lib/api.js";
import { Button } from "./Button.js";

export interface BlockingDraftFestivalInfo {
	shortName: string;
	name: string;
	registrationOpensAt?: string | null;
	registrationClosesAt?: string | null;
}

export interface AdminBlockingDraftsPanelProps {
	slug: string;
	subtypeId: string;
	subtypeName: string;
	festivals?: readonly BlockingDraftFestivalInfo[];
	getIdToken: () => Promise<string | null>;
	onClose: () => void;
	onDraftDiscarded?: () => void;
}

function getFestivalStatusLabel(
	festivalShortName: string,
	festivals?: readonly BlockingDraftFestivalInfo[],
): string {
	const match = festivals?.find((f) => f.shortName === festivalShortName);
	if (!match?.registrationOpensAt || !match.registrationClosesAt) {
		return "Closed";
	}
	const now = Date.now();
	const opens = Date.parse(match.registrationOpensAt);
	const closes = Date.parse(match.registrationClosesAt);
	if (
		!Number.isNaN(opens) &&
		!Number.isNaN(closes) &&
		now >= opens &&
		now <= closes
	) {
		return "Open";
	}
	return "Closed";
}

export function AdminBlockingDraftsPanel(props: AdminBlockingDraftsPanelProps) {
	const [drafts, setDrafts] = createSignal<AdminBlockingDraftDto[]>([]);
	const [isLoading, setIsLoading] = createSignal(false);
	const [loadError, setLoadError] = createSignal<string | null>(null);
	const [actionError, setActionError] = createSignal<string | null>(null);
	const [statusMessage, setStatusMessage] = createSignal<string | null>(null);
	const [reasons, setReasons] = createSignal<Record<string, string>>({});
	const [discardingId, setDiscardingId] = createSignal<string | null>(null);

	async function loadBlockingDrafts() {
		setIsLoading(true);
		setLoadError(null);
		try {
			const token = await props.getIdToken();
			if (!token) throw new Error("Authentication required.");
			const res = await listClassSubtypeBlockingDrafts(
				props.slug,
				props.subtypeId,
				token,
			);
			setDrafts(res.blockingDrafts ?? []);
		} catch (err) {
			setLoadError(
				err instanceof Error ? err.message : "Could not load blocking drafts.",
			);
		} finally {
			setIsLoading(false);
		}
	}

	createEffect(() => {
		if (props.subtypeId) {
			void loadBlockingDrafts();
		}
	});

	function setDraftReason(draftId: string, value: string) {
		setReasons((prev) => ({ ...prev, [draftId]: value }));
	}

	async function handleDiscard(draft: AdminBlockingDraftDto) {
		const reason = (reasons()[draft.id] ?? "").trim();
		if (!reason) {
			setActionError("A non-empty reason is required to discard a draft.");
			return;
		}
		if (draft.hasBlockingCheckout) return;
		setDiscardingId(draft.id);
		setActionError(null);
		setStatusMessage(null);
		try {
			const token = await props.getIdToken();
			if (!token) throw new Error("Authentication required.");
			await discardAdminDraftRegistration(
				props.slug,
				draft.festivalShortName,
				draft.id,
				token,
				reason,
			);
			setDrafts((prev) => prev.filter((item) => item.id !== draft.id));
			setReasons((prev) => {
				const next = { ...prev };
				delete next[draft.id];
				return next;
			});
			setStatusMessage(`Discarded abandoned draft for ${draft.childName}.`);
			props.onDraftDiscarded?.();
		} catch (err) {
			setActionError(
				err instanceof Error ? err.message : "Could not discard draft.",
			);
		} finally {
			setDiscardingId(null);
		}
	}

	return (
		<section
			class="panel flow-panel blocking-drafts-panel"
			data-testid="blocking-drafts-panel"
			aria-labelledby="blocking-drafts-heading"
		>
			<header class="admin-page-header">
				<div>
					<h4 id="blocking-drafts-heading">
						Blocking active drafts for "{props.subtypeName}"
					</h4>
					<p class="muted">
						Unchecking Collaborative is blocked while active draft registrations
						exist across any festival (including closed festivals). Discard
						abandoned drafts below, then save again.
					</p>
				</div>
				<Button type="button" variant="secondary" onClick={props.onClose}>
					Dismiss
				</Button>
			</header>

			<Show when={isLoading()}>
				<p class="muted" role="status">
					Loading blocking drafts...
				</p>
			</Show>

			<Show when={loadError()}>
				<div class="banner error-banner" role="alert">
					<p>{loadError()}</p>
					<Button
						type="button"
						variant="secondary"
						onClick={() => void loadBlockingDrafts()}
					>
						Try again
					</Button>
				</div>
			</Show>

			<Show when={actionError()}>
				<p class="field-error" role="alert">
					{actionError()}
				</p>
			</Show>

			<Show when={statusMessage()}>
				<p class="muted" role="status">
					{statusMessage()}
				</p>
			</Show>

			<Show when={!isLoading() && !loadError() && drafts().length === 0}>
				<p class="muted" role="status">
					No blocking drafts remain. You can now save your subtype changes.
				</p>
			</Show>

			<Show when={!isLoading() && !loadError() && drafts().length > 0}>
				<ul class="blocking-drafts-list">
					<For each={drafts()}>
						{(draft) => {
							const festivalStatus = () =>
								getFestivalStatusLabel(
									draft.festivalShortName,
									props.festivals,
								);
							const reasonValue = () => reasons()[draft.id] ?? "";
							return (
								<li
									class="blocking-draft-row"
									data-testid={`blocking-draft-${draft.id}`}
								>
									<div class="blocking-draft-details">
										<div>
											<strong>{draft.festivalName}</strong>{" "}
											<span
												class={`badge ${
													festivalStatus() === "Open"
														? "badge-active"
														: "badge-inactive"
												}`}
											>
												{festivalStatus()}
											</span>
											<Show when={draft.hasBlockingCheckout}>
												{" "}
												<span class="badge badge-warning">
													Active checkout lock
												</span>
											</Show>
										</div>
										<p class="muted">
											Class: {draft.className} · Performer: {draft.childName}
										</p>
										<p class="muted">
											Parent: {draft.parentName}
											{draft.parentEmail ? ` (${draft.parentEmail})` : ""}
										</p>
										<Show when={draft.hasBlockingCheckout}>
											<p class="field-error" role="note">
												Cannot discard while an active Shopify checkout lock is
												present. Wait for checkout to complete or expire before
												discarding.
											</p>
										</Show>
									</div>
									<div class="blocking-draft-actions">
										<label class="field">
											<span>Discard reason (required)</span>
											<input
												type="text"
												maxLength={500}
												placeholder="Reason for discarding abandoned draft"
												data-testid={`discard-draft-reason-${draft.id}`}
												value={reasonValue()}
												disabled={
													draft.hasBlockingCheckout ||
													discardingId() === draft.id
												}
												onInput={(e) =>
													setDraftReason(draft.id, e.currentTarget.value)
												}
											/>
										</label>
										<Button
											type="button"
											variant="secondary"
											data-testid={`discard-draft-button-${draft.id}`}
											disabled={
												draft.hasBlockingCheckout ||
												discardingId() === draft.id ||
												reasonValue().trim().length === 0
											}
											onClick={() => void handleDiscard(draft)}
										>
											{discardingId() === draft.id
												? "Discarding..."
												: "Discard abandoned draft"}
										</Button>
									</div>
								</li>
							);
						}}
					</For>
				</ul>
			</Show>
		</section>
	);
}
