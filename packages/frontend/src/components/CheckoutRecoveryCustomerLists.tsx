// biome-ignore-all lint/a11y/useSemanticElements: Listing tables use the shared grid layout with explicit table roles.
// biome-ignore-all lint/a11y/useFocusableInteractive: Rows and headers present data; only their action buttons are interactive.
import { For, Show } from "solid-js";
import type {
	AdminCheckoutIntent,
	AdminCustomerSearchResult,
} from "../lib/api.js";
import {
	formatIntentDate,
	formatIntentDiagnostic,
	formatIntentType,
} from "../pages/checkoutRecoveryPresentation.js";
import { Button } from "./Button.js";
import { HelpTooltip } from "./HelpTooltip.js";

export function CheckoutRecoveryCustomerResults(props: {
	customers: AdminCustomerSearchResult[];
	selectedCustomerId: string | undefined;
	onSelect: (customer: AdminCustomerSearchResult) => void;
}) {
	return (
		<Show when={props.customers.length > 0}>
			<section class="flow-panel" aria-labelledby="checkout-recovery-matches">
				<div class="help-heading-row">
					<h3 id="checkout-recovery-matches">Matching customers</h3>
					<HelpTooltip
						id="checkout-recovery-matches-help"
						label="Help with matching customers"
						text="Compare the contact details to choose the right customer. Select loads their checkout intents and expired class carts."
					/>
				</div>
				<div class="checkout-recovery-table-scroll">
					<div
						class="listing-table checkout-recovery-customers"
						role="table"
						aria-labelledby="checkout-recovery-matches"
					>
						<div class="listing-table-header" role="row">
							<span role="columnheader">Customer</span>
							<span role="columnheader">Contact</span>
							<span role="columnheader">Action</span>
						</div>
						<For each={props.customers}>
							{(cust) => {
								const selected = () =>
									props.selectedCustomerId === cust.customerId;
								const name = cust.name ?? "Unnamed customer";
								return (
									<div
										class="listing-table-row"
										role="row"
										data-selected={selected()}
									>
										<strong role="cell">{name}</strong>
										<span role="cell">
											{cust.email ?? "No email"}
											<span class="class-recovery-secondary">
												{cust.phone ?? cust.customerId}
											</span>
										</span>
										<span class="listing-table-actions" role="cell">
											<Button
												type="button"
												variant="secondary"
												aria-label={`Select ${cust.name ?? cust.email ?? cust.customerId}`}
												aria-pressed={selected()}
												title="Show the customer's checkout intents and expired class carts."
												onClick={() => props.onSelect(cust)}
											>
												{selected() ? "Selected" : "Select"}
											</Button>
										</span>
									</div>
								);
							}}
						</For>
					</div>
				</div>
			</section>
		</Show>
	);
}

function IntentRow(props: {
	intent: AdminCheckoutIntent;
	actionLoadingId: string | null;
	confirming: boolean;
	onPromptInvalidate: (id: string) => void;
	onCancelInvalidate: () => void;
	onConfirmInvalidate: (id: string) => void;
	onAttemptRecovery: (id: string) => void;
}) {
	const busy = () => props.actionLoadingId === props.intent.id;
	return (
		<div class="listing-table-row" role="row">
			<span role="cell">{formatIntentDate(props.intent.createdAtIso)}</span>
			<span role="cell">
				<strong>{formatIntentType(props.intent)}</strong>
				<Show when={props.intent.offeringId}>
					<small> ({props.intent.offeringId})</small>
				</Show>
				<span class="class-recovery-secondary">
					{props.intent.divisionNameSnapshot ?? props.intent.divisionId ?? "—"}
				</span>
			</span>
			<span role="cell">
				{props.intent.amount} {props.intent.currencyCode}
			</span>
			<span role="cell">
				<span class={`status-badge status-${props.intent.status}`}>
					{props.intent.status}
				</span>
				<span class="class-recovery-secondary">
					{formatIntentDiagnostic(props.intent)}
				</span>
			</span>
			<div class="listing-table-actions" role="cell">
				<Show
					when={props.confirming}
					fallback={
						<div class="checkout-recovery-row-actions">
							<Button
								type="button"
								variant="secondary"
								title="Review whether to invalidate this checkout intent."
								disabled={busy()}
								onClick={() => props.onPromptInvalidate(props.intent.id)}
							>
								Invalidate
							</Button>
							<Button
								type="button"
								title="Generate a recovery link for this checkout."
								disabled={busy()}
								onClick={() => props.onAttemptRecovery(props.intent.id)}
							>
								{busy() ? "Creating…" : "Attempt Recovery"}
							</Button>
						</div>
					}
				>
					<div class="checkout-recovery-row-actions">
						<span>Confirm invalidate?</span>
						<Button
							type="button"
							title="Invalidate this checkout intent in Festival."
							disabled={busy()}
							onClick={() => props.onConfirmInvalidate(props.intent.id)}
						>
							Yes, Invalidate
						</Button>
						<Button
							type="button"
							variant="secondary"
							title="Keep the checkout intent as it is."
							onClick={props.onCancelInvalidate}
						>
							Cancel
						</Button>
					</div>
				</Show>
			</div>
		</div>
	);
}

export function CheckoutRecoveryIntentList(props: {
	customer: AdminCustomerSearchResult | null;
	loading: boolean;
	intents: AdminCheckoutIntent[];
	actionLoadingId: string | null;
	confirmInvalidateId: string | null;
	onPromptInvalidate: (id: string) => void;
	onCancelInvalidate: () => void;
	onConfirmInvalidate: (id: string) => void;
	onAttemptRecovery: (id: string) => void;
}) {
	return (
		<Show when={props.customer}>
			<section
				class="flow-panel checkout-recovery-subsection"
				aria-labelledby="checkout-recovery-intents-title"
			>
				<div class="help-heading-row">
					<h3 id="checkout-recovery-intents-title">
						Checkout Intents for{" "}
						{props.customer?.name ??
							props.customer?.email ??
							"selected customer"}
					</h3>
					<HelpTooltip
						id="checkout-recovery-intents-help"
						label="Help with customer checkout intents"
						text="Attempt Recovery creates a link the customer can use to resume checkout. Invalidate closes the intent in Festival after you confirm."
					/>
				</div>

				<Show when={props.loading}>
					<p>Loading checkout intents…</p>
				</Show>

				<Show when={!props.loading && props.intents.length === 0}>
					<p class="muted">
						No recoverable checkout intents found for this customer.
					</p>
				</Show>

				<Show when={!props.loading && props.intents.length > 0}>
					<p class="muted checkout-recovery-scroll-hint">
						Scroll the table to see actions.
					</p>
					<section
						class="checkout-recovery-table-scroll"
						aria-label="Checkout intents table"
						// biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll the table.
						tabIndex={0}
					>
						<div
							class="listing-table checkout-recovery-intents"
							role="table"
							aria-labelledby="checkout-recovery-intents-title"
						>
							<div class="listing-table-header" role="row">
								<span role="columnheader">Date</span>
								<span role="columnheader">Offering</span>
								<span role="columnheader">Amount</span>
								<span role="columnheader">Status</span>
								<span role="columnheader">Actions</span>
							</div>
							<For each={props.intents}>
								{(intent) => (
									<IntentRow
										intent={intent}
										actionLoadingId={props.actionLoadingId}
										confirming={props.confirmInvalidateId === intent.id}
										onPromptInvalidate={props.onPromptInvalidate}
										onCancelInvalidate={props.onCancelInvalidate}
										onConfirmInvalidate={props.onConfirmInvalidate}
										onAttemptRecovery={props.onAttemptRecovery}
									/>
								)}
							</For>
						</div>
					</section>
				</Show>
			</section>
		</Show>
	);
}
