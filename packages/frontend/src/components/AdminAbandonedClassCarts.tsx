// biome-ignore-all lint/a11y/useSemanticElements: Listing tables use the shared grid layout with explicit table roles.
// biome-ignore-all lint/a11y/useFocusableInteractive: Table rows and headers are static. The controls inside them are focusable.
import type { AdminAbandonedClassCart } from "@festival/common";
import {
	createEffect,
	createSignal,
	For,
	on,
	onCleanup,
	onMount,
	Show,
} from "solid-js";
import {
	clearAdminAbandonedClassCart,
	listAdminAbandonedClassCarts,
} from "../lib/api/class-checkout-recovery.js";
import { ApiError } from "../lib/api/client.js";
import {
	formatRecoveryTime,
	recoveryErrorMessage,
} from "../pages/adminClassCheckoutRecoveryHelpers.js";
import { Button } from "./Button.js";
import { HelpTooltip } from "./HelpTooltip.js";
import { ModalBackdrop } from "./ModalBackdrop.js";

type CartLookup = Parameters<typeof listAdminAbandonedClassCarts>[1];

interface ClearCartDialogProps {
	cart: AdminAbandonedClassCart;
	saving: boolean;
	error: string | null;
	onCancel: () => void;
	onConfirm: () => void;
}

function ClearCartDialog(props: ClearCartDialogProps) {
	const [confirmed, setConfirmed] = createSignal(false);
	const customer = () =>
		[props.cart.customerName, props.cart.customerEmail]
			.filter(Boolean)
			.join(" · ") || props.cart.customerId;
	let cancelButton: HTMLButtonElement | undefined;
	onMount(() => cancelButton?.focus?.());

	return (
		<ModalBackdrop>
			<section
				class="modal-card panel flow-panel class-modal-card checkout-recovery-dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="clear-abandoned-cart-title"
				onKeyDown={(event) => {
					if (event.key === "Escape" && !props.saving) props.onCancel();
				}}
			>
				<header class="class-modal-header help-heading-row">
					<h3 id="clear-abandoned-cart-title">Clear abandoned cart?</h3>
					<HelpTooltip
						id="clear-abandoned-cart-help"
						label="About clearing an expired cart"
						text="Clearing this cart releases its registration hold in Festival. Check the matching checkout in Shopify before confirming."
					/>
				</header>
				<dl class="checkout-recovery-cart-details">
					<dt>Checkout reference</dt>
					<dd>
						<code>{props.cart.recoveryReference}</code>
					</dd>
					<dt>Customer</dt>
					<dd>{customer()}</dd>
					<dt>
						Shopify checkout attribute <code>festival_checkout_intent_id</code>
					</dt>
					<dd>
						<code>{props.cart.correlationId}</code>
					</dd>
				</dl>
				<form
					class="flow-panel"
					onSubmit={(event) => {
						event.preventDefault();
						if (confirmed() && !props.saving) props.onConfirm();
					}}
				>
					<div class="checkbox-help-row">
						<label class="field-checkbox">
							<input
								type="checkbox"
								aria-describedby="clear-abandoned-payment-help"
								checked={confirmed()}
								disabled={props.saving}
								onChange={(event) => setConfirmed(event.currentTarget.checked)}
							/>
							<span>
								I verified in Shopify that this cart was abandoned and has no
								attached payment that needs to be refunded.
							</span>
						</label>
						<HelpTooltip
							id="clear-abandoned-payment-help"
							label="About verifying payment"
							text="Match the customer and checkout attribute above to the checkout in Shopify, then verify its payment status."
						/>
					</div>
					<Show when={props.error}>
						<p class="field-error" role="alert">
							{props.error}
						</p>
					</Show>
					<div class="class-modal-actions">
						<Button
							ref={cancelButton}
							type="button"
							variant="secondary"
							title="Close the confirmation and keep the registration hold."
							disabled={props.saving}
							onClick={props.onCancel}
						>
							Cancel
						</Button>
						<Button
							type="submit"
							title="Release the registration hold after you confirm the payment check."
							disabled={!confirmed() || props.saving}
						>
							{props.saving ? "Clearing…" : "Confirm and clear"}
						</Button>
					</div>
				</form>
			</section>
		</ModalBackdrop>
	);
}

interface AbandonedClassCartsProps {
	slug: string;
	customer?: {
		customerId: string;
		name: string | null;
		email: string | null;
	} | null;
	completedSweeps: number;
	onCleared: () => void;
}

export function AdminAbandonedClassCarts(props: AbandonedClassCartsProps) {
	const [reference, setReference] = createSignal("");
	const [lookup, setLookup] = createSignal<CartLookup | null>(null);
	const [carts, setCarts] = createSignal<AdminAbandonedClassCart[]>([]);
	const [loading, setLoading] = createSignal(false);
	const [loadError, setLoadError] = createSignal<string | null>(null);
	const [notice, setNotice] = createSignal<string | null>(null);
	const [feedback, setFeedback] = createSignal<string | null>(null);
	const [target, setTarget] = createSignal<AdminAbandonedClassCart | null>(
		null,
	);
	const [saving, setSaving] = createSignal(false);
	const [dialogError, setDialogError] = createSignal<string | null>(null);
	let latestLookup = 0;
	let scope = 0;

	onCleanup(() => {
		latestLookup += 1;
		scope += 1;
	});

	async function load(slug: string, filter: CartLookup) {
		const request = ++latestLookup;
		setLookup(filter);
		setCarts([]);
		setLoading(true);
		setLoadError(null);
		try {
			const result = await listAdminAbandonedClassCarts(slug, filter);
			if (request === latestLookup) setCarts(result.carts);
		} catch (error) {
			if (request === latestLookup) setLoadError(recoveryErrorMessage(error));
		} finally {
			if (request === latestLookup) setLoading(false);
		}
	}

	function resetLookup() {
		latestLookup += 1;
		setLookup(null);
		setCarts([]);
		setLoading(false);
		setLoadError(null);
		setNotice(null);
		setFeedback(null);
		setTarget(null);
		setDialogError(null);
	}

	function showCustomerCarts() {
		setReference("");
		resetLookup();
		const customerId = props.customer?.customerId;
		if (props.slug && customerId) void load(props.slug, { customerId });
	}

	createEffect(
		on([() => props.slug, () => props.customer?.customerId], () => {
			scope += 1;
			setSaving(false);
			showCustomerCarts();
		}),
	);
	createEffect(
		on(
			() => props.completedSweeps,
			() => {
				const filter = lookup();
				if (props.slug && filter) void load(props.slug, filter);
			},
			{ defer: true },
		),
	);

	function searchReference(event: SubmitEvent) {
		event.preventDefault();
		if (saving() || !props.slug) return;
		resetLookup();
		const recoveryReference = reference().trim().toUpperCase();
		if (!/^CCR-[0-9A-F]{12}$/.test(recoveryReference)) {
			setLoadError("Enter the full checkout reference beginning with CCR-.");
			return;
		}
		void load(props.slug, { recoveryReference });
	}

	async function clearCart() {
		const cart = target();
		const filter = lookup();
		if (!cart || !filter || saving()) return;
		const slug = props.slug;
		const actionScope = scope;
		const isCurrent = () => scope === actionScope && props.slug === slug;
		setSaving(true);
		setDialogError(null);
		setNotice(null);
		setFeedback(null);
		try {
			await clearAdminAbandonedClassCart(slug, cart.recoveryReference, {
				expectedGeneration: cart.generation,
				confirmNoPayment: true,
			});
			if (!isCurrent()) return;
			setTarget(null);
			setFeedback(
				`Cleared ${cart.recoveryReference}. Its registration hold was released.`,
			);
			void load(slug, filter);
			props.onCleared();
		} catch (error) {
			if (!isCurrent()) return;
			if (error instanceof ApiError && error.status === 409) {
				setTarget(null);
				setNotice(recoveryErrorMessage(error));
				void load(slug, filter);
			} else {
				setDialogError(recoveryErrorMessage(error));
			}
		} finally {
			if (isCurrent()) setSaving(false);
		}
	}

	return (
		<section
			class="panel flow-panel checkout-recovery-admin"
			aria-labelledby="abandoned-carts-title"
		>
			<header class="help-heading-row">
				<h2 id="abandoned-carts-title">Expired class carts</h2>
				<HelpTooltip
					id="abandoned-carts-help"
					label="About expired class carts"
					text="Select a customer or enter a checkout reference to find an expired class cart. Clear a cart only after verifying its payment status in Shopify."
				/>
			</header>
			<form
				aria-label="Find an abandoned cart"
				class="customer-search-form"
				onSubmit={searchReference}
			>
				<div class="field">
					<div class="field-help-header">
						<label for="abandoned-cart-reference">Checkout reference</label>
						<HelpTooltip
							id="abandoned-cart-reference-help"
							label="About the checkout reference"
							text="Use the full CCR- reference shown in the checkout recovery message."
						/>
					</div>
					<input
						id="abandoned-cart-reference"
						type="text"
						placeholder="CCR-…"
						autocomplete="off"
						aria-describedby="abandoned-cart-reference-help"
						value={reference()}
						onInput={(event) => setReference(event.currentTarget.value)}
					/>
				</div>
				<div class="checkout-recovery-actions">
					<Button
						type="submit"
						title="Look up an eligible expired cart by its exact checkout reference."
						disabled={saving()}
					>
						Find cart
					</Button>
					<Show when={props.customer && !("customerId" in (lookup() ?? {}))}>
						<Button
							variant="secondary"
							type="button"
							title="Look up eligible expired carts for the selected customer."
							disabled={saving()}
							onClick={showCustomerCarts}
						>
							Show carts for{" "}
							{props.customer?.name ??
								props.customer?.email ??
								"selected customer"}
						</Button>
					</Show>
				</div>
			</form>
			<Show when={props.customer && "customerId" in (lookup() ?? {})}>
				<p class="muted">
					Customer:{" "}
					{props.customer?.name ??
						props.customer?.email ??
						props.customer?.customerId}
				</p>
			</Show>
			<Show when={loadError() ?? notice()}>
				<p class="field-error" role="alert">
					{loadError() ?? notice()}
				</p>
			</Show>
			<Show when={feedback()}>
				<div class="alert alert-success" role="status">
					<p>{feedback()}</p>
				</div>
			</Show>
			<Show when={loading()}>
				<p class="muted" role="status">
					Looking up abandoned carts…
				</p>
			</Show>
			<Show
				when={
					lookup() &&
					!loading() &&
					!loadError() &&
					carts().length === 0 &&
					!feedback()
				}
			>
				<p class="muted">No eligible abandoned carts found.</p>
			</Show>
			<Show when={carts().length > 0}>
				<div
					class="listing-table checkout-recovery-carts"
					role="table"
					aria-labelledby="abandoned-carts-title"
				>
					<div class="listing-table-header" role="row">
						<span role="columnheader">Checkout reference</span>
						<span role="columnheader">Expired</span>
						<span role="columnheader" aria-label="Actions" />
					</div>
					<For each={carts()}>
						{(cart) => (
							<div class="listing-table-row" role="row">
								<span role="cell">
									<code>{cart.recoveryReference}</code>
								</span>
								<span role="cell">{formatRecoveryTime(cart.expiresAtIso)}</span>
								<span class="listing-table-actions" role="cell">
									<Button
										type="button"
										title={`Review ${cart.recoveryReference} before releasing its registration hold.`}
										disabled={saving()}
										onClick={() => {
											setDialogError(null);
											setTarget(cart);
										}}
									>
										Clear cart
									</Button>
								</span>
							</div>
						)}
					</For>
				</div>
			</Show>
			<Show when={target()} keyed>
				{(cart) => (
					<ClearCartDialog
						cart={cart}
						saving={saving()}
						error={dialogError()}
						onCancel={() => setTarget(null)}
						onConfirm={() => void clearCart()}
					/>
				)}
			</Show>
		</section>
	);
}
