import { createEffect, on, onCleanup, Show } from "solid-js";
import type { FestivalAppController } from "../app/useFestivalAppController.js";
import { AccessDeniedPanel } from "../components/AccessDeniedPanel.js";
import { AdminClassCheckoutRecoveries } from "../components/AdminClassCheckoutRecoveries.js";
import { Button } from "../components/Button.js";
import {
	CheckoutRecoveryCustomerResults,
	CheckoutRecoveryIntentList,
} from "../components/CheckoutRecoveryCustomerLists.js";
import { HelpTooltip } from "../components/HelpTooltip.js";
import type { AdminCustomerSearchResult } from "../lib/api.js";
import {
	getAdminCustomerCheckoutIntents,
	invalidateAdminCheckoutIntent,
	recoverAdminCheckoutIntent,
	searchAdminCustomers,
} from "../lib/api.js";
import {
	createCheckoutRecoveryPageSignals,
	resolveRecoveryError,
} from "./checkoutRecoveryPresentation.js";

interface AdminCheckoutRecoveryPageProps {
	app: FestivalAppController;
	slug?: string;
}

export function AdminCheckoutRecoveryPage(
	props: AdminCheckoutRecoveryPageProps,
) {
	const s = createCheckoutRecoveryPageSignals();
	const { selectedCustomer } = s;

	let latestSearchRequest = 0;
	let latestIntentsRequest = 0;
	onCleanup(() => {
		latestSearchRequest += 1;
		latestIntentsRequest += 1;
	});

	const orgSlug = () => {
		if (props.slug) return props.slug;
		const r = props.app.route();
		if ("slug" in r && r.slug) return r.slug;
		return props.app.sessionMembership()?.organizationSlug ?? "";
	};

	createEffect(
		on(
			orgSlug,
			() => {
				latestSearchRequest += 1;
				latestIntentsRequest += 1;
				s.resetForOrgChange();
			},
			{ defer: true },
		),
	);

	async function handleSearch(e: Event) {
		e.preventDefault();
		const query = s.searchQuery().trim();
		if (query.length < 2) {
			s.setErrorMessage("Please enter at least 2 characters to search.");
			return;
		}
		const slug = orgSlug();
		const requestId = ++latestSearchRequest;
		s.setErrorMessage(null);
		s.setFeedbackMessage(null);
		s.setIsSearching(true);
		try {
			const res = await searchAdminCustomers(slug, query);
			if (requestId !== latestSearchRequest) return;
			s.setSearchResults(res.customers);
			if (res.customers.length === 0) {
				s.setFeedbackMessage("No customers found matching that query.");
			}
		} catch (err) {
			if (requestId !== latestSearchRequest) return;
			s.setErrorMessage(resolveRecoveryError(err, "Customer search failed."));
		} finally {
			if (requestId === latestSearchRequest) s.setIsSearching(false);
		}
	}

	async function loadCustomerIntents(customerId: string | undefined) {
		if (!customerId) return;
		const slug = orgSlug();
		const requestId = ++latestIntentsRequest;
		s.setIsLoadingIntents(true);
		s.setErrorMessage(null);
		try {
			const res = await getAdminCustomerCheckoutIntents(slug, customerId);
			if (requestId !== latestIntentsRequest) return;
			s.setIntents(res.intents);
		} catch (err) {
			if (requestId !== latestIntentsRequest) return;
			s.setIntents([]);
			s.setErrorMessage(
				resolveRecoveryError(err, "Failed to load customer checkout intents."),
			);
		} finally {
			if (requestId === latestIntentsRequest) s.setIsLoadingIntents(false);
		}
	}

	function handleSelectCustomer(customer: AdminCustomerSearchResult) {
		s.setSelectedCustomer(customer);
		s.setIntents([]);
		s.setRecoveryUrl(null);
		s.setConfirmInvalidateId(null);
		void loadCustomerIntents(customer.customerId);
	}

	async function handleInvalidate(intentId: string) {
		s.setActionLoading(intentId);
		s.setErrorMessage(null);
		try {
			await invalidateAdminCheckoutIntent(orgSlug(), intentId);
			s.setConfirmInvalidateId(null);
			s.setFeedbackMessage("Checkout intent invalidated successfully.");
			await loadCustomerIntents(selectedCustomer()?.customerId);
		} catch (err) {
			s.setErrorMessage(
				resolveRecoveryError(err, "Failed to invalidate checkout intent."),
			);
		} finally {
			s.setActionLoading(null);
		}
	}

	async function handleAttemptRecovery(intentId: string) {
		s.setActionLoading(intentId);
		s.setErrorMessage(null);
		try {
			const result = await recoverAdminCheckoutIntent(orgSlug(), intentId);
			const fullUrl = result.recoveryUrl.startsWith("http")
				? result.recoveryUrl
				: `${window.location.origin}${result.recoveryUrl}`;
			s.setRecoveryUrl(fullUrl);
			s.setFeedbackMessage("Recovery link generated.");
		} catch (err) {
			s.setErrorMessage(
				resolveRecoveryError(err, "Failed to create recovery request."),
			);
		} finally {
			s.setActionLoading(null);
		}
	}

	async function handleCopyLink() {
		const link = s.recoveryUrl();
		if (!link) return;
		try {
			await navigator.clipboard.writeText(link);
			s.setCopyFeedback("Copied to clipboard!");
			setTimeout(() => s.setCopyFeedback(null), 2500);
		} catch {
			s.setCopyFeedback("Copy failed");
		}
	}

	return (
		<Show
			when={props.app.isAdminMember()}
			fallback={
				<AccessDeniedPanel message="Only Admin members can access checkout recovery." />
			}
		>
			<section
				class="panel flow-panel checkout-recovery-admin"
				aria-labelledby="checkout-recovery-customer-title"
			>
				<header class="help-heading-row">
					<h2 id="checkout-recovery-customer-title">Find a customer</h2>
					<HelpTooltip
						id="checkout-recovery-customer-help"
						label="About customer checkout recovery"
						text="Find a customer to review their checkout intents and create a recovery link. Selecting a customer also brings up their expired class carts. You can check interrupted checkouts or look up a cart by reference without selecting a customer."
					/>
				</header>

				<Show when={s.errorMessage()}>
					<div class="alert alert-error" role="alert">
						<p>{s.errorMessage()}</p>
					</div>
				</Show>
				<Show when={s.feedbackMessage()}>
					<div class="alert alert-success" role="status">
						<p>{s.feedbackMessage()}</p>
					</div>
				</Show>

				<form class="customer-search-form" onSubmit={handleSearch}>
					<div class="field">
						<div class="field-help-header">
							<label for="checkout-recovery-customer-search">
								Name or email
							</label>
							<HelpTooltip
								id="checkout-recovery-customer-search-help"
								label="Help with customer search"
								text="Enter at least two characters of the customer's name or email. Results include customers who consented to staff access."
							/>
						</div>
						<input
							id="checkout-recovery-customer-search"
							type="search"
							aria-describedby="checkout-recovery-customer-search-help"
							placeholder="e.g. customer@example.com"
							value={s.searchQuery()}
							onInput={(e) => s.setSearchQuery(e.currentTarget.value)}
						/>
					</div>
					<div class="checkout-recovery-actions">
						<Button
							type="submit"
							title="Look up customers by name or email."
							disabled={s.isSearching()}
						>
							{s.isSearching() ? "Searching…" : "Search"}
						</Button>
					</div>
				</form>

				<CheckoutRecoveryCustomerResults
					customers={s.searchResults()}
					selectedCustomerId={selectedCustomer()?.customerId}
					onSelect={handleSelectCustomer}
				/>

				<Show when={s.recoveryUrl()}>
					<section
						class="flow-panel checkout-recovery-subsection"
						aria-labelledby="checkout-recovery-link-title"
					>
						<div class="help-heading-row">
							<h3 id="checkout-recovery-link-title">Recovery Link Ready</h3>
							<HelpTooltip
								id="checkout-recovery-link-help"
								label="Help with the recovery link"
								text="Share this link with the selected customer so they can resume their checkout."
							/>
						</div>
						<div class="field">
							<input
								type="text"
								readonly
								value={s.recoveryUrl() ?? ""}
								aria-label="Recovery Link"
								aria-describedby="checkout-recovery-link-help"
							/>
						</div>
						<div class="checkout-recovery-actions">
							<Button
								type="button"
								title="Copy the recovery link to the clipboard."
								onClick={handleCopyLink}
							>
								{s.copyFeedback() ?? "Copy Link"}
							</Button>
						</div>
					</section>
				</Show>

				<CheckoutRecoveryIntentList
					customer={selectedCustomer()}
					loading={s.isLoadingIntents()}
					intents={s.intents()}
					actionLoadingId={s.actionLoading()}
					confirmInvalidateId={s.confirmInvalidateId()}
					onPromptInvalidate={s.setConfirmInvalidateId}
					onCancelInvalidate={() => s.setConfirmInvalidateId(null)}
					onConfirmInvalidate={(id) => void handleInvalidate(id)}
					onAttemptRecovery={(id) => void handleAttemptRecovery(id)}
				/>
			</section>

			<AdminClassCheckoutRecoveries
				slug={orgSlug()}
				customer={selectedCustomer()}
				onCartCleared={() =>
					void loadCustomerIntents(selectedCustomer()?.customerId)
				}
			/>
		</Show>
	);
}
