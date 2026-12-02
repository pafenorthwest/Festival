import type {
	CustomerWaitlistEntryDto,
	JoinWaitlistInput,
	WithdrawWaitlistInput,
} from "@festival/common";
import { createEffect, createSignal, on, Show } from "solid-js";
import { joinClassWaitlist, withdrawClassWaitlist } from "../lib/api.js";
import type { WaitlistFormDraft } from "../lib/parent-registration-state.js";
import { Button } from "./Button.js";
import { CHECKBOX_HELP_TEXT, HelpTooltip } from "./HelpTooltip.js";

export interface FestivalWaitlistCardProfile {
	name?: string;
	email?: string;
	phone?: string;
}

export interface FestivalWaitlistCardProps {
	isAuthenticated: boolean;
	childId: string;
	childName?: string;
	className?: string;
	festivalClassId?: string;
	classId?: string;
	orgSlug?: string;
	festivalSlug?: string;
	csrfToken?: string;
	profile?: FestivalWaitlistCardProfile | null;
	initialProfile?: FestivalWaitlistCardProfile | null;
	existingEntry?: CustomerWaitlistEntryDto | null;
	draft?: WaitlistFormDraft | null;
	onDraftChange?: (draft: WaitlistFormDraft | null) => void;
	isSubmitting?: boolean;
	error?: string | null;
	successMessage?: string | null;
	onSignIn?: () => void;
	onSignInRequest?: () => void;
	onJoinWaitlist?: (input: JoinWaitlistInput) => void | Promise<void>;
	onWithdrawWaitlist?: (input: WithdrawWaitlistInput) => void | Promise<void>;
	onEntryChanged?: (
		entry?: CustomerWaitlistEntryDto | null,
	) => void | Promise<void>;
}

export function FestivalWaitlistCard(props: FestivalWaitlistCardProps) {
	const effectiveProfile = () => props.initialProfile ?? props.profile;
	const [name, setName] = createSignal(
		props.draft?.name ?? effectiveProfile()?.name ?? "",
	);
	const [email, setEmail] = createSignal(
		props.draft?.email ?? effectiveProfile()?.email ?? "",
	);
	const [phone, setPhone] = createSignal(
		props.draft?.phone ?? effectiveProfile()?.phone ?? "",
	);
	const [consent, setConsent] = createSignal(props.draft?.consent ?? false);
	const [localError, setLocalError] = createSignal("");
	const [localSuccess, setLocalSuccess] = createSignal("");
	const [withdrawing, setWithdrawing] = createSignal(false);
	const [internalSubmitting, setInternalSubmitting] = createSignal(false);

	function syncDraft(patch?: Partial<WaitlistFormDraft>) {
		props.onDraftChange?.({
			name: patch?.name ?? name(),
			email: patch?.email ?? email(),
			phone: patch?.phone ?? phone(),
			consent: patch?.consent ?? consent(),
		});
	}

	createEffect(() => {
		const p = effectiveProfile();
		if (p && !props.draft) {
			if (p.name && !name()) setName(p.name);
			if (p.email && !email()) setEmail(p.email);
			if (p.phone && !phone()) setPhone(p.phone);
		}
	});

	const targetClassId = () => props.classId ?? props.festivalClassId ?? "";

	createEffect(
		on(
			() =>
				[
					props.childId,
					targetClassId(),
					props.existingEntry?.id,
					props.existingEntry?.status,
				] as const,
			() => {
				setLocalError("");
				setLocalSuccess("");
				setConsent(false);
			},
			{ defer: true },
		),
	);

	const isJoined = () =>
		Boolean(props.existingEntry && props.existingEntry.status !== "withdrawn");
	const activeError = () => props.error || localError();
	const activeSuccess = () => props.successMessage || localSuccess();
	const isSubmitting = () => props.isSubmitting || internalSubmitting();
	const handleSignIn = () => {
		if (props.onSignInRequest) props.onSignInRequest();
		else if (props.onSignIn) props.onSignIn();
	};

	async function handleSubmit(event: Event) {
		event.preventDefault();
		setLocalError("");
		setLocalSuccess("");
		if (!consent()) {
			setLocalError(
				"Please consent to festival staff accessing your contact information.",
			);
			return;
		}
		const n = name().trim();
		const e = email().trim();
		const p = phone().trim();
		if (!n || !e || !p) {
			setLocalError("Please enter your name, email, and phone number.");
			return;
		}
		const input: JoinWaitlistInput = {
			childId: props.childId,
			festivalClassId: targetClassId(),
			parentName: n,
			parentEmail: e,
			parentPhone: p,
			staffAccessConsent: true,
		};
		setInternalSubmitting(true);
		try {
			if (props.onJoinWaitlist) {
				await props.onJoinWaitlist(input);
			} else if (props.orgSlug && props.festivalSlug && targetClassId()) {
				const res = await joinClassWaitlist(
					props.orgSlug,
					props.festivalSlug,
					targetClassId(),
					props.csrfToken ?? "",
					input,
				);
				if (props.onEntryChanged) {
					await props.onEntryChanged(res.entry);
				}
			}
			props.onDraftChange?.(null);
			setLocalSuccess("You have been added to the waitlist.");
		} catch (err) {
			setLocalError(
				err instanceof Error
					? err.message
					: "Unable to join waitlist. Please try again.",
			);
		} finally {
			setInternalSubmitting(false);
		}
	}

	async function handleWithdraw() {
		setLocalError("");
		setLocalSuccess("");
		setWithdrawing(true);
		const input: WithdrawWaitlistInput = {
			waitlistEntryId: props.existingEntry?.id,
			childId: props.childId,
			festivalClassId: targetClassId(),
		};
		try {
			if (props.onWithdrawWaitlist) {
				await props.onWithdrawWaitlist(input);
			} else if (props.orgSlug && props.festivalSlug && targetClassId()) {
				await withdrawClassWaitlist(
					props.orgSlug,
					props.festivalSlug,
					targetClassId(),
					props.csrfToken ?? "",
					input,
				);
				if (props.onEntryChanged) {
					await props.onEntryChanged(null);
				}
			}
			setLocalSuccess("You have been withdrawn from the waitlist.");
		} catch (err) {
			setLocalError(
				err instanceof Error
					? err.message
					: "Unable to withdraw from waitlist. Please try again.",
			);
		} finally {
			setWithdrawing(false);
		}
	}

	return (
		<section
			class="panel flow-panel waitlist-card"
			aria-labelledby="waitlist-card-title"
		>
			<div class="waitlist-card-header">
				<span class="badge badge-warning" data-testid="waitlist-badge">
					Waitlist
				</span>
				<h3 id="waitlist-card-title">
					{props.className ? `${props.className} Waitlist` : "Class Waitlist"}
				</h3>
			</div>

			<p class="waitlist-explanation muted">
				Waitlist entry is free ($0). No payment or checkout is required. If a
				spot becomes available, festival staff will reach out to you directly.
			</p>

			<Show when={activeError()}>
				<p class="field-error" role="alert">
					{activeError()}
				</p>
			</Show>
			<Show when={activeSuccess()}>
				<p class="field-success" role="status">
					{activeSuccess()}
				</p>
			</Show>

			<Show
				when={props.isAuthenticated}
				fallback={
					<div class="waitlist-unauthenticated flow-panel">
						<p>Please sign in to join the waitlist for this class.</p>
						<Show when={props.onSignIn || props.onSignInRequest}>
							<Button type="button" onClick={handleSignIn}>
								Sign in to join waitlist
							</Button>
						</Show>
					</div>
				}
			>
				<Show
					when={!isJoined()}
					fallback={
						<div class="waitlist-joined flow-panel">
							<p>You are currently on the waitlist for this class.</p>
							<Show when={props.existingEntry?.joinedAt}>
								<p class="muted">
									Joined on:{" "}
									{props.existingEntry?.joinedAt
										? new Date(props.existingEntry.joinedAt).toLocaleString()
										: ""}
								</p>
							</Show>
							<div class="waitlist-actions">
								<Button
									type="button"
									variant="secondary"
									disabled={isSubmitting() || withdrawing()}
									onClick={handleWithdraw}
								>
									{withdrawing() ? "Withdrawing…" : "Withdraw from waitlist"}
								</Button>
							</div>
						</div>
					}
				>
					<form class="flow-panel" onSubmit={handleSubmit}>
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
						<div class="checkbox-help-row">
							<label
								class="checkbox-label"
								style="display: flex; gap: 0.5rem; align-items: flex-start; cursor: pointer;"
							>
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
									I consent to festival staff accessing my contact information
									regarding waitlist placement.
								</span>
							</label>
							<HelpTooltip
								id="waitlist-consent-help"
								label="About waitlist contact consent"
								text={CHECKBOX_HELP_TEXT.waitlistDataConsent}
							/>
						</div>
						<div class="waitlist-actions" style="margin-top: 1rem;">
							<Button type="submit" disabled={isSubmitting() || !consent()}>
								{isSubmitting() ? "Joining waitlist…" : "Join waitlist ($0)"}
							</Button>
						</div>
					</form>
				</Show>
			</Show>
		</section>
	);
}
