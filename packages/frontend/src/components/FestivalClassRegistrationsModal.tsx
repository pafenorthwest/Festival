import type {
	AdminClassRegistrationEntryDto,
	AdminClassRegistrationsResponse,
	FestivalClassConfigurationDto,
} from "@festival/common";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import {
	ApiError,
	listAdminClassRegistrations,
	promoteAdminClassRegistration,
	reverseOfferAdminClassRegistration,
	withdrawAdminClassRegistration,
} from "../lib/api.js";
import { formatWaitlistTimestamp } from "../pages/festivalAdminClassesHelpers.js";
import { Button } from "./Button.js";
import {
	OpenOffersContactSummary,
	RegistrationCountsGrid,
	WithdrawnHistorySection,
} from "./FestivalClassRegistrationsSummary.js";
import { ModalBackdrop } from "./ModalBackdrop.js";

export interface FestivalClassRegistrationsModalProps {
	isOpen: boolean;
	slug: string;
	festivalSlug: string;
	classItem: FestivalClassConfigurationDto | null;
	idToken?: string | null;
	getIdToken?: () => Promise<string | null>;
	initialData?: AdminClassRegistrationsResponse;
	onClose: () => void;
}

const CHECKOUT_LOCK_MESSAGE =
	"Blocked by an active Shopify checkout. Wait for checkout to complete or expire before changing this offer.";

function compareQueuedAtAsc(
	a: AdminClassRegistrationEntryDto,
	b: AdminClassRegistrationEntryDto,
): number {
	const aTime = a.queuedAt ? Date.parse(a.queuedAt) : Number.POSITIVE_INFINITY;
	const bTime = b.queuedAt ? Date.parse(b.queuedAt) : Number.POSITIVE_INFINITY;
	if (aTime !== bTime) return aTime - bTime;
	return a.id.localeCompare(b.id);
}

function formatStateLabel(
	state: AdminClassRegistrationEntryDto["state"],
): string {
	switch (state) {
		case "waitlist":
			return "Waitlist";
		case "available_for_registration":
			return "Available for registration";
		case "registered":
			return "Registered";
		case "withdrawn":
			return "Withdrawn";
		default:
			return state;
	}
}

export function FestivalClassRegistrationsModal(
	props: FestivalClassRegistrationsModalProps,
) {
	const [data, setData] = createSignal<AdminClassRegistrationsResponse | null>(
		null,
	);
	const [isLoading, setIsLoading] = createSignal(false);
	const [error, setError] = createSignal<string | null>(null);
	const [actionError, setActionError] = createSignal<string | null>(null);
	const [busyEntryId, setBusyEntryId] = createSignal<string | null>(null);
	const [confirmWithdrawEntry, setConfirmWithdrawEntry] =
		createSignal<AdminClassRegistrationEntryDto | null>(null);

	async function resolveToken(): Promise<string> {
		const token =
			props.idToken ?? (props.getIdToken ? await props.getIdToken() : null);
		if (!token) throw new Error("Authentication required.");
		return token;
	}

	async function loadRegistrations() {
		if (!props.classItem) return;
		if (props.initialData && !props.idToken && !props.getIdToken) {
			setData(props.initialData);
			return;
		}
		setIsLoading(true);
		setError(null);
		try {
			const token = await resolveToken();
			const result = await listAdminClassRegistrations(
				props.slug,
				props.festivalSlug,
				props.classItem.id,
				token,
			);
			setData(result);
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Failed to load class registrations.",
			);
		} finally {
			setIsLoading(false);
		}
	}

	createEffect(() => {
		if (props.isOpen && props.classItem) {
			setActionError(null);
			setConfirmWithdrawEntry(null);
			void loadRegistrations();
		} else {
			setData(null);
			setError(null);
			setActionError(null);
			setConfirmWithdrawEntry(null);
		}
	});

	const waitlistEntries = createMemo(() =>
		(data()?.activeEntries ?? [])
			.filter((e) => e.state === "waitlist")
			.slice()
			.sort(compareQueuedAtAsc),
	);
	const offeredEntries = createMemo(() =>
		(data()?.activeEntries ?? []).filter(
			(e) => e.state === "available_for_registration",
		),
	);
	const registeredEntries = createMemo(() =>
		(data()?.activeEntries ?? []).filter((e) => e.state === "registered"),
	);

	async function runEntryAction(
		entry: AdminClassRegistrationEntryDto,
		action: (token: string) => Promise<unknown>,
		fallbackMessage: string,
	) {
		setBusyEntryId(entry.id);
		setActionError(null);
		try {
			const token = await resolveToken();
			await action(token);
			setConfirmWithdrawEntry(null);
			await loadRegistrations();
		} catch (err) {
			const isConflict = err instanceof ApiError && err.status === 409;
			setActionError(
				isConflict
					? err.message || CHECKOUT_LOCK_MESSAGE
					: err instanceof Error
						? err.message
						: fallbackMessage,
			);
		} finally {
			setBusyEntryId(null);
		}
	}

	function handleGrantOffer(entry: AdminClassRegistrationEntryDto) {
		void runEntryAction(
			entry,
			(t) =>
				promoteAdminClassRegistration(
					props.slug,
					props.festivalSlug,
					entry.id,
					t,
				),
			"Could not grant offer.",
		);
	}

	function handleReverseOffer(entry: AdminClassRegistrationEntryDto) {
		if (entry.hasBlockingCheckout) {
			setActionError(CHECKOUT_LOCK_MESSAGE);
			return;
		}
		void runEntryAction(
			entry,
			(t) =>
				reverseOfferAdminClassRegistration(
					props.slug,
					props.festivalSlug,
					entry.id,
					t,
				),
			"Could not reverse offer.",
		);
	}

	function handleConfirmWithdraw() {
		const entry = confirmWithdrawEntry();
		if (!entry) return;
		if (entry.state !== "registered" && entry.hasBlockingCheckout) {
			setActionError(CHECKOUT_LOCK_MESSAGE);
			return;
		}
		void runEntryAction(
			entry,
			(t) =>
				withdrawAdminClassRegistration(
					props.slug,
					props.festivalSlug,
					entry.id,
					t,
				),
			"Could not withdraw registration.",
		);
	}

	function renderEntryRow(
		entry: AdminClassRegistrationEntryDto,
		timestampLabel: string,
	) {
		const isBusy = () => busyEntryId() === entry.id;
		const unpaidLocked = () =>
			entry.state !== "registered" && entry.hasBlockingCheckout;
		return (
			<div
				class="listing-table-row"
				data-testid={`registration-row-${entry.id}`}
			>
				<span>
					<strong>{entry.childName?.trim() || entry.childId}</strong>
					<Show when={entry.hasBlockingCheckout}>
						<div>
							<span class="badge badge-warning">Active checkout</span>
						</div>
					</Show>
				</span>
				<span>
					{entry.parentName}
					<Show when={entry.parentEmail}>
						<div class="muted">{entry.parentEmail}</div>
					</Show>
					<Show when={entry.parentPhone}>
						<div class="muted">{entry.parentPhone}</div>
					</Show>
				</span>
				<span>{timestampLabel}</span>
				<span class="listing-table-actions">
					<Show when={entry.state === "waitlist"}>
						<Button
							type="button"
							variant="secondary"
							data-testid={`grant-offer-${entry.id}`}
							disabled={isBusy()}
							onClick={() => handleGrantOffer(entry)}
						>
							Grant offer
						</Button>
					</Show>
					<Show when={entry.state === "available_for_registration"}>
						<Button
							type="button"
							variant="secondary"
							data-testid={`reverse-offer-${entry.id}`}
							disabled={isBusy() || entry.hasBlockingCheckout}
							title={
								entry.hasBlockingCheckout ? CHECKOUT_LOCK_MESSAGE : undefined
							}
							onClick={() => handleReverseOffer(entry)}
						>
							Reverse offer
						</Button>
					</Show>
					<Button
						type="button"
						variant="secondary"
						data-testid={`withdraw-entry-${entry.id}`}
						disabled={isBusy() || unpaidLocked()}
						title={unpaidLocked() ? CHECKOUT_LOCK_MESSAGE : undefined}
						onClick={() => {
							setActionError(null);
							setConfirmWithdrawEntry(entry);
						}}
					>
						Withdraw
					</Button>
					<Show when={unpaidLocked()}>
						<span class="field-error">{CHECKOUT_LOCK_MESSAGE}</span>
					</Show>
				</span>
			</div>
		);
	}

	function renderActiveSection(
		testId: string,
		heading: string,
		emptyMessage: string,
		timestampHeading: string,
		entries: AdminClassRegistrationEntryDto[],
		getTimestamp: (entry: AdminClassRegistrationEntryDto) => string | null,
	) {
		return (
			<section class="flow-panel" data-testid={testId}>
				<h4>
					{heading} ({entries.length})
				</h4>
				<Show
					when={entries.length > 0}
					fallback={<p class="muted">{emptyMessage}</p>}
				>
					<div class="listing-table">
						<div class="listing-table-header">
							<span>Performer</span>
							<span>Parent</span>
							<span>{timestampHeading}</span>
							<span>Actions</span>
						</div>
						<For each={entries}>
							{(entry) => {
								const ts = getTimestamp(entry);
								return renderEntryRow(
									entry,
									ts ? formatWaitlistTimestamp(ts) : "—",
								);
							}}
						</For>
					</div>
				</Show>
			</section>
		);
	}

	return (
		<Show when={props.isOpen && props.classItem}>
			<ModalBackdrop>
				<section
					class="modal-card panel flow-panel waitlist-modal-card"
					role="dialog"
					aria-modal="true"
					aria-labelledby="registrations-modal-title"
					data-testid="class-registrations-modal"
				>
					<header class="admin-page-header">
						<div>
							<h3 id="registrations-modal-title">
								Registrations: {props.classItem?.displayName}
							</h3>
							<p class="muted">
								Manage waitlist, open offers, registered performers, and
								withdrawn history.
							</p>
						</div>
						<Button type="button" variant="secondary" onClick={props.onClose}>
							Close
						</Button>
					</header>

					<Show when={isLoading()}>
						<p class="muted" role="status">
							Loading class registrations...
						</p>
					</Show>

					<Show when={error()}>
						<div class="banner error-banner" role="alert">
							<p>{error()}</p>
							<Button
								type="button"
								variant="secondary"
								onClick={() => void loadRegistrations()}
							>
								Try again
							</Button>
						</div>
					</Show>

					<Show when={actionError()}>
						<div class="banner error-banner" role="alert">
							<p>{actionError()}</p>
						</div>
					</Show>

					<Show when={confirmWithdrawEntry()}>
						{(entry) => (
							<section
								class="panel flow-panel"
								role="alertdialog"
								aria-labelledby="withdraw-confirm-heading"
								data-testid="withdraw-confirm-panel"
							>
								<h4 id="withdraw-confirm-heading">
									Confirm withdrawal for {entry().childName}
								</h4>
								<p>
									Status: <strong>{formatStateLabel(entry().state)}</strong>.{" "}
									{entry().state === "registered"
										? "This registration is paid. Withdrawing removes the performer from this class in Festival; any Shopify refund must be processed manually in Shopify."
										: "Withdrawing moves this entry to withdrawn history and releases its spot or waitlist position."}
								</p>
								<div class="festival-row-actions">
									<Button
										type="button"
										data-testid="confirm-withdraw-button"
										disabled={busyEntryId() === entry().id}
										onClick={handleConfirmWithdraw}
									>
										{busyEntryId() === entry().id
											? "Withdrawing..."
											: "Confirm withdrawal"}
									</Button>
									<Button
										type="button"
										variant="secondary"
										disabled={busyEntryId() === entry().id}
										onClick={() => setConfirmWithdrawEntry(null)}
									>
										Cancel
									</Button>
								</div>
							</section>
						)}
					</Show>

					<Show when={!isLoading() && !error() && data()}>
						{(res) => (
							<>
								<RegistrationCountsGrid counts={res().counts} />
								<OpenOffersContactSummary contacts={res().openOfferContacts} />
								{renderActiveSection(
									"section-waitlist",
									"Waitlist",
									"No performers on the waitlist.",
									"Queued",
									waitlistEntries(),
									(e) => e.queuedAt,
								)}
								{renderActiveSection(
									"section-available",
									"Available for registration",
									"No open registration offers.",
									"Last offered",
									offeredEntries(),
									(e) => e.offeredAt,
								)}
								{renderActiveSection(
									"section-registered",
									"Registered",
									"No registered performers yet.",
									"Registered",
									registeredEntries(),
									(e) => e.registeredAt,
								)}
								<WithdrawnHistorySection entries={res().withdrawnEntries} />
							</>
						)}
					</Show>
				</section>
			</ModalBackdrop>
		</Show>
	);
}
