// biome-ignore-all lint/a11y/useSemanticElements: Listing tables use the shared grid layout with explicit table roles.
// biome-ignore-all lint/a11y/useFocusableInteractive: Table rows and headers are static. The controls inside them are focusable.
import type {
	AdminClassCheckoutRecoveryDto,
	AdminResolveClassCheckoutRecoveryInput,
} from "@festival/common";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import {
	listAdminClassCheckoutRecoveries,
	resolveAdminClassCheckoutRecovery,
	sweepAdminClassCheckoutRecoveries,
} from "../lib/api/class-checkout-recovery.js";
import { ApiError } from "../lib/api/client.js";
import {
	canResolveRecovery,
	formatRecoveryCheckpoint,
	formatRecoveryReason,
	formatRecoveryStatus,
	formatRecoveryTime,
	recoveryErrorMessage,
	recoveryStatusBadgeClass,
	shortRecoveryReference,
} from "../pages/adminClassCheckoutRecoveryHelpers.js";
import { AdminAbandonedClassCarts } from "./AdminAbandonedClassCarts.js";
import { AdminClassCheckoutRecoveryResolveDialog } from "./AdminClassCheckoutRecoveryResolveDialog.js";
import { Button } from "./Button.js";
import { HelpTooltip } from "./HelpTooltip.js";

interface AdminClassCheckoutRecoveriesProps {
	slug: string;
	onCartCleared?: () => void;
	/** The customer chosen in the search above, if any. */
	customer?: {
		customerId: string;
		name: string | null;
		email: string | null;
	} | null;
}

export function AdminClassCheckoutRecoveries(
	props: AdminClassCheckoutRecoveriesProps,
) {
	const [recoveries, setRecoveries] = createSignal<
		AdminClassCheckoutRecoveryDto[]
	>([]);
	const [loading, setLoading] = createSignal(true);
	const [error, setError] = createSignal<string | null>(null);
	const [feedback, setFeedback] = createSignal<string | null>(null);
	/** A problem with an action. Unlike a load error, it keeps the list visible. */
	const [notice, setNotice] = createSignal<string | null>(null);
	const [onlySelected, setOnlySelected] = createSignal(false);
	const [sweeping, setSweeping] = createSignal(false);
	const [completedSweeps, setCompletedSweeps] = createSignal(0);
	const [resolving, setResolving] =
		createSignal<AdminClassCheckoutRecoveryDto | null>(null);
	const [saving, setSaving] = createSignal(false);
	const [resolveError, setResolveError] = createSignal<string | null>(null);

	let latestRequest = 0;
	const customerFilter = () =>
		onlySelected() && props.customer ? props.customer.customerId : undefined;

	async function load() {
		if (!props.slug) return;
		const request = ++latestRequest;
		setLoading(true);
		setError(null);
		try {
			const response = await listAdminClassCheckoutRecoveries(props.slug, {
				customerId: customerFilter(),
			});
			if (request !== latestRequest) return;
			setRecoveries(response.recoveries);
		} catch (reason) {
			if (request !== latestRequest) return;
			setRecoveries([]);
			setError(
				reason instanceof Error && reason.message
					? reason.message
					: "Class checkout recoveries could not be loaded.",
			);
		} finally {
			if (request === latestRequest) setLoading(false);
		}
	}

	createEffect(on([() => props.slug, customerFilter], () => void load()));

	createEffect(() => {
		if (!props.customer) setOnlySelected(false);
	});

	async function sweep() {
		const slug = props.slug;
		setSweeping(true);
		setFeedback(null);
		setNotice(null);
		try {
			const { recoveredCount } = await sweepAdminClassCheckoutRecoveries(slug);
			if (slug !== props.slug) return;
			setFeedback(
				recoveredCount === 0
					? "No expired checkout processing locks were found."
					: `Released ${recoveredCount} expired checkout processing lock${recoveredCount === 1 ? "" : "s"}.`,
			);
			setCompletedSweeps((count) => count + 1);
			await load();
		} catch (reason) {
			setNotice(recoveryErrorMessage(reason));
		} finally {
			setSweeping(false);
		}
	}

	async function resolve(input: AdminResolveClassCheckoutRecoveryInput) {
		const target = resolving();
		if (!target) return;
		setSaving(true);
		setResolveError(null);
		try {
			const { recovery } = await resolveAdminClassCheckoutRecovery(
				props.slug,
				target.recoveryReference,
				input,
			);
			setResolving(null);
			setFeedback(
				`Checkout resolved. It is now marked ${formatRecoveryStatus(recovery.status).toLowerCase()}.`,
			);
			await load();
		} catch (reason) {
			if (
				reason instanceof ApiError &&
				reason.code === "checkout_recovery_conflict"
			) {
				// The attempt changed under us, so the dialog's version number is stale.
				// Close it, refresh, and tell the operator to look at the new state.
				setResolving(null);
				await load();
				setNotice(recoveryErrorMessage(reason));
			} else {
				setResolveError(recoveryErrorMessage(reason));
			}
		} finally {
			setSaving(false);
		}
	}

	const needsRecovery = () => recoveries().filter(canResolveRecovery).length;

	return (
		<>
			<section
				class="panel flow-panel checkout-recovery-admin"
				aria-labelledby="class-recoveries-title"
			>
				<div class="help-heading-row">
					<h2 id="class-recoveries-title">Interrupted class checkouts</h2>
					<HelpTooltip
						id="class-recoveries-help"
						label="About interrupted class checkouts"
						text="These class checkouts stopped before they finished. Check Shopify and, if needed, contact the customer before choosing Resolve. The status and last completed step show what Festival knows about the attempt."
					/>
				</div>

				<Show when={props.customer}>
					{(customer) => (
						<div class="field-help-header">
							<label class="field-checkbox">
								<input
									type="checkbox"
									checked={onlySelected()}
									onChange={(e) => setOnlySelected(e.currentTarget.checked)}
								/>
								<span>
									Only{" "}
									{customer().name ??
										customer().email ??
										"the selected customer"}
								</span>
							</label>
							<HelpTooltip
								id="class-recovery-customer-filter-help"
								label="About the interrupted checkout customer filter"
								text="Show interrupted checkouts for the selected customer. Leave this unchecked to see interrupted checkouts for all customers."
							/>
						</div>
					)}
				</Show>

				<Show when={error()}>
					{(message) => (
						<div class="alert alert-error" role="alert">
							<p>{message()}</p>
						</div>
					)}
				</Show>
				<Show when={notice()}>
					{(message) => (
						<div class="alert alert-error" role="alert">
							<p>{message()}</p>
						</div>
					)}
				</Show>
				<Show when={feedback()}>
					{(message) => (
						<div class="alert alert-success" role="status">
							<p>{message()}</p>
						</div>
					)}
				</Show>

				<Show when={loading()}>
					<p class="muted" role="status">
						Loading class checkout recoveries…
					</p>
				</Show>

				<Show when={!loading() && !error()}>
					<Show
						when={recoveries().length > 0}
						fallback={
							<p class="muted">
								{customerFilter()
									? "No class checkout recoveries for this customer."
									: "No class checkouts need attention."}
							</p>
						}
					>
						<p class="muted" role="status">
							{needsRecovery() === recoveries().length
								? `${needsRecovery()} checkout${needsRecovery() === 1 ? "" : "s"} ${needsRecovery() === 1 ? "needs" : "need"} recovery.`
								: `${recoveries().length} checkouts listed, ${needsRecovery()} needing recovery.`}
						</p>
						<p class="muted checkout-recovery-scroll-hint">
							Scroll the table to see actions.
						</p>
						<section
							class="checkout-recovery-table-scroll"
							aria-label="Interrupted checkout table"
							// biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll the table.
							tabIndex={0}
						>
							<div
								class="listing-table checkout-recovery-interrupted"
								role="table"
								aria-labelledby="class-recoveries-title"
							>
								<div class="listing-table-header" role="row">
									<span role="columnheader">Status</span>
									<span role="columnheader">What happened</span>
									<span role="columnheader">Updated</span>
									<span class="listing-table-actions" role="columnheader">
										Action
									</span>
								</div>
								<For each={recoveries()}>
									{(recovery) => (
										<div class="listing-table-row" role="row">
											<div role="cell">
												<span class={recoveryStatusBadgeClass(recovery.status)}>
													{formatRecoveryStatus(recovery.status)}
												</span>
												<span class="class-recovery-secondary">
													{recovery.festivalShortName ?? "Unknown festival"}
												</span>
											</div>
											<div role="cell">
												<strong>
													{formatRecoveryReason(recovery.reasonCode)}
												</strong>
												<span class="class-recovery-secondary">
													{formatRecoveryCheckpoint(recovery.checkpoint)}
												</span>
											</div>
											<div role="cell">
												{formatRecoveryTime(recovery.updatedAtIso)}
												<span class="class-recovery-secondary">
													Reference{" "}
													<code title={recovery.recoveryReference}>
														{shortRecoveryReference(recovery.recoveryReference)}
													</code>
												</span>
											</div>
											<div class="listing-table-actions" role="cell">
												<Show
													when={canResolveRecovery(recovery)}
													fallback={<span class="muted">None needed</span>}
												>
													<Button
														type="button"
														variant="secondary"
														title={`Review resolution options for ${recovery.recoveryReference}`}
														onClick={() => {
															setNotice(null);
															setResolveError(null);
															setResolving(recovery);
														}}
													>
														Resolve
													</Button>
												</Show>
											</div>
										</div>
									)}
								</For>
							</div>
						</section>
					</Show>
				</Show>

				<div class="checkout-recovery-actions">
					<div class="field-help-header">
						<Button
							type="button"
							aria-describedby="class-recovery-sweep-help"
							disabled={sweeping()}
							onClick={() => void sweep()}
						>
							{sweeping() ? "Checking…" : "Check for expired checkouts"}
						</Button>
						<HelpTooltip
							id="class-recovery-sweep-help"
							label="About checking for expired checkouts"
							text="Unlocks checkout attempts whose processing time has expired. It refreshes this list and any active expired cart lookup. Clearing a cart requires a separate confirmation."
						/>
					</div>
					<div class="field-help-header">
						<Button
							type="button"
							variant="secondary"
							aria-describedby="class-recovery-refresh-help"
							disabled={loading()}
							onClick={() => {
								setNotice(null);
								setFeedback(null);
								void load();
							}}
						>
							Refresh
						</Button>
						<HelpTooltip
							id="class-recovery-refresh-help"
							label="About refreshing interrupted checkouts"
							text="Reloads the interrupted checkout list using the current customer filter."
						/>
					</div>
				</div>

				<Show when={resolving()}>
					{(target) => (
						<AdminClassCheckoutRecoveryResolveDialog
							recovery={target()}
							isSaving={saving()}
							error={resolveError()}
							onSubmit={(input) => void resolve(input)}
							onCancel={() => setResolving(null)}
						/>
					)}
				</Show>
			</section>
			<AdminAbandonedClassCarts
				slug={props.slug}
				customer={props.customer}
				completedSweeps={completedSweeps()}
				onCleared={() => {
					void load();
					props.onCartCleared?.();
				}}
			/>
		</>
	);
}
