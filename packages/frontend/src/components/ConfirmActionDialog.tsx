import { For, onCleanup, onMount, Show } from "solid-js";
import { Button } from "./Button.js";

export interface ConfirmActionDetail {
	label: string;
	value: string;
}

export interface ConfirmActionDialogProps {
	open: boolean;
	title: string;
	description: string;
	details?: ConfirmActionDetail[];
	note?: string;
	confirmLabel: string;
	cancelLabel?: string;
	busy?: boolean;
	error?: string;
	onConfirm: () => void;
	onCancel: () => void;
}

export function ConfirmActionDialog(props: ConfirmActionDialogProps) {
	onMount(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && props.open && !props.busy) {
				props.onCancel();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		onCleanup(() => window.removeEventListener("keydown", onKeyDown));
	});

	return (
		<Show when={props.open}>
			<div class="modal-backdrop" role="presentation">
				<div
					class="modal-card panel flow-panel"
					role="dialog"
					aria-modal="true"
					aria-labelledby="confirm-action-dialog-title"
					data-testid="confirm-action-dialog"
				>
					<h2 id="confirm-action-dialog-title">{props.title}</h2>
					<p>{props.description}</p>
					<Show when={props.details?.length}>
						<dl class="summary-grid">
							<For each={props.details}>
								{(detail) => (
									<>
										<dt>{detail.label}</dt>
										<dd>{detail.value}</dd>
									</>
								)}
							</For>
						</dl>
					</Show>
					<Show when={props.note}>
						<p class="parent-note" role="note">
							{props.note}
						</p>
					</Show>
					<Show when={props.error}>
						<p class="error-text" role="alert">
							{props.error}
						</p>
					</Show>
					<div class="modal-actions">
						<Button
							type="button"
							disabled={props.busy}
							data-testid="confirm-action-submit"
							onClick={() => props.onConfirm()}
						>
							{props.busy ? "Submitting…" : props.confirmLabel}
						</Button>
						<Button
							type="button"
							variant="secondary"
							disabled={props.busy}
							data-testid="confirm-action-cancel"
							onClick={() => props.onCancel()}
						>
							{props.cancelLabel ?? "Cancel"}
						</Button>
					</div>
				</div>
			</div>
		</Show>
	);
}
