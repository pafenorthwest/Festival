import { createEffect, createSignal, Show } from "solid-js";
import { Button } from "../../components/Button.js";
import type { WaitlistFormDraft } from "../../lib/parent-registration-state.js";
import type { WaitlistContactInput } from "./registrationWaitlistAction.js";

export interface SharedFormWaitlistControlsProps {
	initialProfile?: {
		name?: string;
		email?: string;
		phone?: string;
	} | null;
	draft?: WaitlistFormDraft | null;
	onDraftChange?: (draft: WaitlistFormDraft | null) => void;
	disabled: boolean;
	isSubmitting: boolean;
	error: string | null;
	successMessage: string | null;
	onSubmit: (contact: WaitlistContactInput) => Promise<unknown>;
}

export function SharedFormWaitlistControls(
	props: SharedFormWaitlistControlsProps,
) {
	const [name, setName] = createSignal(
		props.draft?.name ?? props.initialProfile?.name ?? "",
	);
	const [email, setEmail] = createSignal(
		props.draft?.email ?? props.initialProfile?.email ?? "",
	);
	const [phone, setPhone] = createSignal(
		props.draft?.phone ?? props.initialProfile?.phone ?? "",
	);
	const [consent, setConsent] = createSignal(props.draft?.consent ?? false);

	createEffect(() => {
		const p = props.initialProfile;
		if (p && !props.draft) {
			if (p.name && !name()) setName(p.name);
			if (p.email && !email()) setEmail(p.email);
			if (p.phone && !phone()) setPhone(p.phone);
		}
	});

	function syncDraft(patch?: Partial<WaitlistFormDraft>) {
		props.onDraftChange?.({
			name: patch?.name ?? name(),
			email: patch?.email ?? email(),
			phone: patch?.phone ?? phone(),
			consent: patch?.consent ?? consent(),
		});
	}

	function handleSubmit(event: Event) {
		event.preventDefault();
		void props.onSubmit({
			name: name(),
			email: email(),
			phone: phone(),
			consent: consent(),
		});
	}

	return (
		<form
			class="flow-panel"
			data-testid="shared-waitlist-form"
			onSubmit={handleSubmit}
			noValidate
		>
			<p class="parent-eyebrow">Join waitlist ($0)</p>
			<p class="muted">
				No payment or checkout is required. Your entered teacher, instrument,
				accompanist, and repertoire will be saved with your waitlist request.
			</p>
			<Show when={props.error}>
				<p class="field-error" role="alert">
					{props.error}
				</p>
			</Show>
			<Show when={props.successMessage}>
				<p class="field-success" role="status">
					{props.successMessage}
				</p>
			</Show>
			<label class="field">
				<span>Parent / Guardian Name</span>
				<input
					type="text"
					required
					value={name()}
					onInput={(e) => {
						const value = e.currentTarget.value;
						setName(value);
						syncDraft({ name: value });
					}}
					placeholder="Full name"
				/>
			</label>
			<label class="field">
				<span>Email Address</span>
				<input
					type="email"
					required
					value={email()}
					onInput={(e) => {
						const value = e.currentTarget.value;
						setEmail(value);
						syncDraft({ email: value });
					}}
					placeholder="name@example.com"
				/>
			</label>
			<label class="field">
				<span>Phone Number</span>
				<input
					type="tel"
					required
					value={phone()}
					onInput={(e) => {
						const value = e.currentTarget.value;
						setPhone(value);
						syncDraft({ phone: value });
					}}
					placeholder="e.g. 555-123-4567"
				/>
			</label>
			<label class="checkbox-label">
				<input
					type="checkbox"
					required
					checked={consent()}
					onChange={(e) => {
						const checked = e.currentTarget.checked;
						setConsent(checked);
						syncDraft({ consent: checked });
					}}
				/>
				<span>
					I consent to festival staff accessing my contact information regarding
					waitlist placement.
				</span>
			</label>
			<Button
				type="submit"
				data-testid="shared-form-join-waitlist"
				disabled={props.disabled || props.isSubmitting || !consent()}
			>
				{props.isSubmitting ? "Joining waitlist…" : "Join waitlist"}
			</Button>
		</form>
	);
}
