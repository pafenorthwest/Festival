import type {
	ClassRegistrationState,
	RegistrarEvidenceCategory,
	RegistrarLookupEntryDto,
	RegistrarLookupResponse,
} from "@festival/common";
import { createSignal, For, Show } from "solid-js";
import type { FestivalAppController } from "../app/useFestivalAppController.js";
import { AccessDeniedPanel } from "../components/AccessDeniedPanel.js";
import { Button } from "../components/Button.js";
import { lookupRegistrarRecords } from "../lib/api.js";
import { formatWaitlistTimestamp } from "./festivalAdminClassesHelpers.js";

const EVIDENCE_CATEGORY_LABELS: Record<RegistrarEvidenceCategory, string> = {
	no_linked_order: "No linked order observed",
	unresolved_checkout: "Unresolved checkout",
	verified_payment_awaiting_registration:
		"Verified payment awaiting registration",
	completed_registration: "Completed registration",
	withdrawn_history: "Withdrawn history",
};

function formatRegistrationState(state: ClassRegistrationState): string {
	switch (state) {
		case "draft":
			return "Draft";
		case "waitlist":
			return "Waitlist";
		case "available_for_registration":
			return "Available for registration";
		case "registered":
			return "Registered";
		case "withdrawn":
			return "Withdrawn";
		case "discarded":
			return "Discarded";
		default:
			return state;
	}
}

function formatPaymentAmount(
	amountCents: number | null,
	currencyCode: string | null,
): string | null {
	if (amountCents === null || !Number.isFinite(amountCents)) return null;
	const currency = currencyCode?.trim() || "USD";
	return `${(amountCents / 100).toFixed(2)} ${currency}`;
}

export function RegistrarLookupPage(props: {
	app: FestivalAppController;
	slug: string;
	festivalSlug: string;
}) {
	const [query, setQuery] = createSignal("");
	const [isSearching, setIsSearching] = createSignal(false);
	const [error, setError] = createSignal<string | null>(null);
	const [response, setResponse] = createSignal<RegistrarLookupResponse | null>(
		null,
	);

	async function handleSearch(event: Event) {
		event.preventDefault();
		const trimmed = query().trim();
		if (trimmed.length < 2) {
			setError("Enter at least 2 characters to search.");
			return;
		}
		const user = props.app.firebaseUser();
		if (!user) {
			setError("Sign in to use the registrar lookup.");
			return;
		}
		setIsSearching(true);
		setError(null);
		try {
			const token = await user.getIdToken();
			const result = await lookupRegistrarRecords(
				props.slug,
				props.festivalSlug,
				trimmed,
				token,
			);
			setResponse(result);
		} catch (err) {
			setError(
				err instanceof Error
					? err.message
					: "Could not complete registrar lookup.",
			);
		} finally {
			setIsSearching(false);
		}
	}

	function renderEntry(entry: RegistrarLookupEntryDto) {
		const evidence = entry.paymentEvidence;
		const reg = entry.registration;
		const categoryLabel =
			EVIDENCE_CATEGORY_LABELS[evidence.evidenceCategory] ??
			evidence.evidenceCategory;
		const formattedAmount = formatPaymentAmount(
			evidence.paidAmountCents,
			evidence.paidCurrencyCode,
		);
		return (
			<article class="panel flow-panel" data-testid="registrar-lookup-entry">
				<section
					class="registrar-section"
					data-testid="registrar-registration-section"
				>
					<h4>Festival registration state</h4>
					<Show
						when={reg}
						fallback={
							<p class="muted">
								No Festival registration record linked to this payment evidence.
							</p>
						}
					>
						{(r) => (
							<div class="registrar-details">
								<p>
									<strong>{r().childName}</strong> — {r().className} (
									{r().festivalName})
								</p>
								<p>
									State:{" "}
									<span class="badge badge-active">
										{formatRegistrationState(r().state)}
									</span>
								</p>
								<p class="muted">
									Parent: {r().parentName}
									{r().parentEmail ? ` (${r().parentEmail})` : ""}
								</p>
								<Show when={r().queuedAt}>
									{(ts) => (
										<p class="muted">Queued: {formatWaitlistTimestamp(ts())}</p>
									)}
								</Show>
								<Show when={r().offeredAt}>
									{(ts) => (
										<p class="muted">
											Offered: {formatWaitlistTimestamp(ts())}
										</p>
									)}
								</Show>
								<Show when={r().registeredAt}>
									{(ts) => (
										<p class="muted">
											Registered: {formatWaitlistTimestamp(ts())}
										</p>
									)}
								</Show>
								<Show when={r().withdrawnAt}>
									{(ts) => (
										<p class="muted">
											Withdrawn: {formatWaitlistTimestamp(ts())}
										</p>
									)}
								</Show>
								<Show when={r().discardedAt}>
									{(ts) => (
										<p class="muted">
											Discarded: {formatWaitlistTimestamp(ts())}
										</p>
									)}
								</Show>
							</div>
						)}
					</Show>
				</section>

				<section
					class="registrar-section"
					data-testid="registrar-payment-section"
				>
					<h4>Shopify payment evidence</h4>
					<p>
						Category:{" "}
						<span class="badge" data-testid="registrar-evidence-category">
							{categoryLabel}
						</span>
						<Show when={evidence.isStaleOrUnverifiable}>
							{" "}
							<span
								class="badge badge-warning"
								data-testid="registrar-stale-badge"
							>
								Stale / Unverifiable
							</span>
						</Show>
					</p>
					<Show when={evidence.statusLabel}>
						<p>{evidence.statusLabel}</p>
					</Show>
					<Show when={evidence.isStaleOrUnverifiable && evidence.staleReason}>
						<p
							class="field-error"
							role="note"
							data-testid="registrar-stale-reason"
						>
							{evidence.staleReason}
						</p>
					</Show>
					<p class="muted">
						Verification time:{" "}
						{evidence.verificationTime
							? formatWaitlistTimestamp(evidence.verificationTime)
							: "Not verified"}
					</p>
					<Show when={evidence.safeOrderReference}>
						<p class="muted">Order reference: {evidence.safeOrderReference}</p>
					</Show>
					<Show when={evidence.safeCheckoutReference}>
						<p class="muted">
							Checkout reference: {evidence.safeCheckoutReference}
						</p>
					</Show>
					<Show when={formattedAmount}>
						<p class="muted">Paid amount: {formattedAmount}</p>
					</Show>
				</section>
			</article>
		);
	}

	return (
		<Show
			when={props.app.canAccessRegistrarLookup()}
			fallback={
				<AccessDeniedPanel message="Only Admin or Registrar members can access the registrar lookup." />
			}
		>
			<section
				class="panel flow-panel"
				data-testid="registrar-lookup-page"
				aria-labelledby="registrar-lookup-heading"
			>
				<header class="admin-page-header">
					<div>
						<h2 id="registrar-lookup-heading">Registrar Lookup</h2>
						<p class="muted">
							Read-only verification of Festival registration state and Shopify
							payment evidence for festival {props.festivalSlug}.
						</p>
					</div>
				</header>

				<form onSubmit={(e) => void handleSearch(e)} class="flow-panel">
					<label class="field">
						<span>Parent email or performer name</span>
						<input
							type="search"
							data-testid="registrar-lookup-query"
							placeholder="Search by parent email or performer name (min 2 characters)"
							value={query()}
							onInput={(e) => setQuery(e.currentTarget.value)}
							disabled={isSearching()}
							minLength={2}
						/>
					</label>
					<div>
						<Button
							type="submit"
							disabled={isSearching() || query().trim().length < 2}
						>
							{isSearching() ? "Searching..." : "Search"}
						</Button>
					</div>
				</form>

				<Show when={error()}>
					<p class="field-error" role="alert">
						{error()}
					</p>
				</Show>

				<Show when={response()}>
					{(res) => (
						<section class="flow-panel" data-testid="registrar-lookup-results">
							<h3>
								Results for "{res().query}" ({res().entries.length})
							</h3>
							<Show
								when={res().entries.length > 0}
								fallback={
									<p class="muted">
										No matching registrations or payment records found.
									</p>
								}
							>
								<For each={res().entries}>{(entry) => renderEntry(entry)}</For>
							</Show>
						</section>
					)}
				</Show>
			</section>
		</Show>
	);
}
