import type {
	AdminClassCheckoutRecoveryAction,
	AdminClassCheckoutRecoveryDto,
	AdminResolveClassCheckoutRecoveryInput,
} from "@festival/common";
import { createSignal, For, Show } from "solid-js";
import {
	availableResolveActions,
	buildResolveInput,
	cartEvidenceEvents,
	formatRecoveryCheckpoint,
	formatRecoveryReason,
	formatRecoveryTime,
	RECOVERY_REASON_MAX_LENGTH,
	requiresAbandonAcknowledgement,
	shortRecoveryReference,
} from "../pages/adminClassCheckoutRecoveryHelpers.js";
import { Button } from "./Button.js";
import { HelpTooltip } from "./HelpTooltip.js";
import { ModalBackdrop } from "./ModalBackdrop.js";

interface ResolveDialogProps {
	recovery: AdminClassCheckoutRecoveryDto;
	isSaving: boolean;
	error: string | null;
	onSubmit: (input: AdminResolveClassCheckoutRecoveryInput) => void;
	onCancel: () => void;
}

export function AdminClassCheckoutRecoveryResolveDialog(
	props: ResolveDialogProps,
) {
	const [action, setAction] = createSignal<
		AdminClassCheckoutRecoveryAction | ""
	>("");
	const [reason, setReason] = createSignal("");
	const [cartId, setCartId] = createSignal("");
	const [evidenceEventId, setEvidenceEventId] = createSignal("");
	const [acknowledged, setAcknowledged] = createSignal(false);
	const [validationError, setValidationError] = createSignal<string | null>(
		null,
	);

	const options = () => availableResolveActions(props.recovery);
	const evidenceEvents = () => cartEvidenceEvents(props.recovery);

	function submit(event: SubmitEvent) {
		event.preventDefault();
		const result = buildResolveInput(props.recovery, {
			action: action(),
			reason: reason(),
			shopifyCartId: cartId(),
			evidenceEventId: evidenceEventId(),
			acknowledged: acknowledged(),
		});
		if (!result.ok) {
			setValidationError(result.error);
			return;
		}
		setValidationError(null);
		props.onSubmit(result.input);
	}

	return (
		<ModalBackdrop>
			<section
				class="modal-card panel flow-panel class-modal-card checkout-recovery-dialog"
				role="dialog"
				aria-modal="true"
				aria-labelledby="resolve-recovery-title"
			>
				<header class="class-modal-header">
					<h3 id="resolve-recovery-title">Resolve checkout</h3>
					<p class="muted">
						{formatRecoveryReason(props.recovery.reasonCode)}.{" "}
						{formatRecoveryCheckpoint(props.recovery.checkpoint)}. Last updated{" "}
						{formatRecoveryTime(props.recovery.updatedAtIso)}. Reference{" "}
						<code title={props.recovery.recoveryReference}>
							{shortRecoveryReference(props.recovery.recoveryReference)}
						</code>
						.
					</p>
				</header>
				<form class="flow-panel" onSubmit={submit}>
					<fieldset class="field" disabled={props.isSaving}>
						<legend>What should happen?</legend>
						<For each={options()}>
							{(option) => {
								const helpId = `resolve-recovery-${option.action}-help`;
								return (
									<div class="field-help-header">
										<label class="field-radio">
											<input
												type="radio"
												name="resolve-action"
												value={option.action}
												aria-describedby={helpId}
												checked={action() === option.action}
												onChange={() => setAction(option.action)}
											/>
											<span>{option.label}</span>
										</label>
										<HelpTooltip
											id={helpId}
											label={`${option.label} help`}
											text={option.description}
										/>
									</div>
								);
							}}
						</For>
					</fieldset>

					<Show when={action() === "adopt_cart"}>
						<Show when={evidenceEvents().length > 0}>
							<div class="field">
								<div class="field-help-header">
									<label for="resolve-recovery-cart-event">
										Cart recorded by an event
									</label>
									<HelpTooltip
										id="resolve-recovery-cart-event-help"
										label="About recorded cart events"
										text="Select an event to use the Shopify cart it recorded. To use a cart ID you verified in Shopify, enter it in the Shopify cart ID field."
									/>
								</div>
								<select
									id="resolve-recovery-cart-event"
									value={evidenceEventId()}
									disabled={props.isSaving || cartId().trim() !== ""}
									onChange={(e) => setEvidenceEventId(e.currentTarget.value)}
								>
									<option value="">Choose an event</option>
									<For each={evidenceEvents()}>
										{(event) => (
											<option value={event.id}>
												{event.eventType} (
												{formatRecoveryTime(event.createdAtIso)})
											</option>
										)}
									</For>
								</select>
							</div>
						</Show>
						<div class="field">
							<div class="field-help-header">
								<label for="resolve-recovery-cart-id">Shopify cart ID</label>
								<HelpTooltip
									id="resolve-recovery-cart-id-help"
									label="About the Shopify cart ID"
									text={
										props.recovery.checkpoint === "remote_cart_known"
											? "Enter a Shopify cart ID to use it. Leave this blank to use the selected event or the cart already recorded."
											: "Enter the cart ID if you verified it in Shopify."
									}
								/>
							</div>
							<input
								id="resolve-recovery-cart-id"
								type="text"
								aria-describedby="resolve-recovery-cart-id-help"
								value={cartId()}
								disabled={props.isSaving}
								onInput={(e) => setCartId(e.currentTarget.value)}
							/>
						</div>
					</Show>

					<div class="field">
						<div class="field-help-header">
							<label for="resolve-recovery-reason">Reason</label>
							<HelpTooltip
								id="resolve-recovery-reason-help"
								label="About recording a resolution reason"
								text="Record why you chose this action and what you verified. Festival keeps the reason in the checkout audit trail."
							/>
						</div>
						<textarea
							id="resolve-recovery-reason"
							rows="3"
							maxLength={RECOVERY_REASON_MAX_LENGTH}
							value={reason()}
							disabled={props.isSaving}
							onInput={(e) => setReason(e.currentTarget.value)}
						/>
						<span class="muted">
							{reason().length} of {RECOVERY_REASON_MAX_LENGTH} characters
						</span>
					</div>

					<Show
						when={
							action() === "abandon_unknown" &&
							requiresAbandonAcknowledgement(props.recovery)
						}
					>
						<label class="field-checkbox">
							<input
								type="checkbox"
								checked={acknowledged()}
								disabled={props.isSaving}
								onChange={(e) => setAcknowledged(e.currentTarget.checked)}
							/>
							<span>
								I understand the customer may already have paid or still hold a
								Shopify cart.
							</span>
						</label>
					</Show>

					<Show when={validationError() ?? props.error}>
						{(message) => (
							<p class="field-error" role="alert">
								{message()}
							</p>
						)}
					</Show>

					<div class="class-modal-actions">
						<Button type="submit" disabled={props.isSaving}>
							{props.isSaving ? "Resolving…" : "Resolve checkout"}
						</Button>
						<Button
							type="button"
							variant="secondary"
							disabled={props.isSaving}
							onClick={props.onCancel}
						>
							Cancel
						</Button>
					</div>
				</form>
			</section>
		</ModalBackdrop>
	);
}
