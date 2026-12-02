import {
	getMembershipDivisionSelectionError,
	getMembershipDivisionSelectionInstructions,
	type MembershipDivisionSelectionPolicy,
} from "@festival/common";
import {
	createEffect,
	createMemo,
	createSignal,
	For,
	onMount,
	Show,
} from "solid-js";
import { Button } from "../components/Button.js";
import {
	CHECKBOX_HELP_TEXT,
	CUSTOMER_HELP_TEXT,
	HelpTooltip,
} from "../components/HelpTooltip.js";
import {
	ApiError,
	acquireAccompanistMembership,
	customerAccompanistMembershipSignInPath,
	getAccompanistMembershipForm,
	getCustomerAccompanistProfile,
	getCustomerProfile,
	getCustomerSession,
	upsertCustomerAccompanistProfile,
} from "../lib/api.js";
import {
	buildOrgCustomerAccountMembershipsPath,
	buildOrgRootPath,
} from "../lib/routes.js";
import { loadAfterCustomerSession } from "./accompanistMembershipGate.js";
import { resolveInitialAccompanistDirectoryOptIn } from "./teacherDirectoryHelpers.js";

export function AccompanistMembershipPage(props: { slug: string }) {
	const [csrfToken, setCsrfToken] = createSignal("");
	const [name, setName] = createSignal("");
	const [email, setEmail] = createSignal("");
	const [city, setCity] = createSignal("");
	const [phone, setPhone] = createSignal("");
	const [divisions, setDivisions] = createSignal<
		Array<{ id: string; displayName: string }>
	>([]);
	const [policy, setPolicy] =
		createSignal<MembershipDivisionSelectionPolicy>("exactly_one");
	const [selected, setSelected] = createSignal<string[]>([]);
	const [showDivisionValidation, setShowDivisionValidation] =
		createSignal(false);
	const [divisionSaveError, setDivisionSaveError] = createSignal("");
	const selectionError = createMemo(() =>
		showDivisionValidation()
			? getMembershipDivisionSelectionError(
					policy(),
					selected(),
					divisions().length,
				)
			: null,
	);
	const divisionError = () => selectionError() ?? divisionSaveError();
	const [publicDirectoryOptIn, setPublicDirectoryOptIn] = createSignal(true);
	const [membershipActivated, setMembershipActivated] = createSignal(false);
	const [loading, setLoading] = createSignal(true);
	const [authenticated, setAuthenticated] = createSignal(false);
	const [needsSignIn, setNeedsSignIn] = createSignal(false);
	const [redirectingToShopify, setRedirectingToShopify] = createSignal(false);
	const [submitting, setSubmitting] = createSignal(false);
	const [error, setError] = createSignal("");
	let signInDialog: HTMLElement | undefined;

	onMount(async () => {
		try {
			const result = await loadAfterCustomerSession(
				() => getCustomerSession(props.slug),
				() =>
					Promise.all([
						getCustomerProfile(props.slug),
						getAccompanistMembershipForm(props.slug),
						getCustomerAccompanistProfile(props.slug),
					]),
			);
			if (!result.authenticated || !result.session.session.authenticated) {
				setNeedsSignIn(true);
				return;
			}
			const [profile, form, existingProfile] = result.protectedData;
			setCsrfToken(result.session.session.csrfToken);
			setName(profile.profile.name ?? "");
			setEmail(profile.profile.email ?? "");
			setPhone(profile.profile.phone ?? "");
			setCity(profile.profile.mailingAddress?.city ?? "");
			setDivisions(form.divisions);
			setPolicy(form.policy.policy);
			setSelected(
				form.policy.policy === "one_to_all"
					? form.divisions.map((division) => division.id)
					: form.divisions.slice(0, 1).map((division) => division.id),
			);
			setPublicDirectoryOptIn(
				resolveInitialAccompanistDirectoryOptIn(existingProfile),
			);
			setAuthenticated(true);
		} catch (reason) {
			setError(
				reason instanceof ApiError && reason.status === 422
					? reason.message
					: "Accompanist membership information could not be loaded.",
			);
		} finally {
			setLoading(false);
		}
	});

	createEffect(() => {
		if (needsSignIn()) signInDialog?.focus();
	});

	function trapSignInDialogFocus(event: KeyboardEvent) {
		if (event.key !== "Tab" || !signInDialog) return;
		const focusable = Array.from(
			signInDialog.querySelectorAll<HTMLElement>(
				'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
			),
		);
		const first = focusable[0];
		const last = focusable.at(-1);
		if (!first || !last) {
			event.preventDefault();
			return;
		}
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}

	function continueToShopify() {
		if (redirectingToShopify()) return;
		setRedirectingToShopify(true);
		window.location.assign(customerAccompanistMembershipSignInPath(props.slug));
	}

	function cancelSignIn() {
		if (redirectingToShopify()) return;
		window.location.assign(buildOrgRootPath(props.slug));
	}

	function toggle(id: string) {
		setDivisionSaveError("");
		setSelected((current) =>
			current.includes(id)
				? current.filter((entry) => entry !== id)
				: [...current, id],
		);
		setShowDivisionValidation(true);
	}
	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (submitting()) return;
		setError("");
		setDivisionSaveError("");
		setShowDivisionValidation(true);
		if (selectionError()) return;
		const divisionIds = selected();
		setSubmitting(true);
		let activated = membershipActivated();
		try {
			if (!activated) {
				await acquireAccompanistMembership(props.slug, csrfToken(), {
					name: name(),
					email: email(),
					city: city(),
					phone: phone(),
					divisionIds,
				});
				activated = true;
				setMembershipActivated(true);
			}
			await upsertCustomerAccompanistProfile(props.slug, csrfToken(), {
				displayName: name().trim(),
				publicDirectoryOptIn: publicDirectoryOptIn(),
				divisionIds,
			});
			window.location.assign(
				buildOrgCustomerAccountMembershipsPath(props.slug),
			);
		} catch (reason) {
			const invalidDivision =
				reason instanceof ApiError && reason.code === "invalid_division";
			if (invalidDivision) setDivisionSaveError(reason.message);
			if (activated) {
				const detail =
					!invalidDivision && reason instanceof Error
						? ` (${reason.message})`
						: "";
				setError(
					`Your accompanist membership was activated, but your Public Directory preference could not be saved${detail}. You can update your directory listing on Account Memberships.`,
				);
			} else if (!invalidDivision) {
				setError(
					reason instanceof Error
						? reason.message
						: "Accompanist membership could not be saved.",
				);
			}
		} finally {
			setSubmitting(false);
		}
	}

	return (
		<section class="panel flow-panel">
			<h2>Accompanist Membership</h2>
			<Show when={loading()}>
				<p role="status">Checking your sign-in status…</p>
			</Show>
			<Show when={error()}>
				{(message) => (
					<div class="shopify-warning-banner" role="alert">
						<strong>Accompanist membership needs attention.</strong>
						<p>{message()}</p>
					</div>
				)}
			</Show>
			<Show when={needsSignIn()}>
				<div class="modal-backdrop" role="presentation">
					<section
						ref={signInDialog}
						class="modal-card accompanist-sign-in-card"
						role="dialog"
						aria-modal="true"
						aria-labelledby="accompanist-sign-in-title"
						aria-describedby="accompanist-sign-in-description"
						tabindex="-1"
						onKeyDown={trapSignInDialogFocus}
					>
						<h3 id="accompanist-sign-in-title">Sign in to continue</h3>
						<p id="accompanist-sign-in-description">
							You'll sign in securely with Shopify to complete your accompanist
							membership and select your divisions.
						</p>
						<p>
							Sign in is required before we can show your enrollment details.
						</p>
						<div class="modal-actions">
							<Button
								type="button"
								disabled={redirectingToShopify()}
								onClick={continueToShopify}
							>
								{redirectingToShopify()
									? "Continuing to Shopify…"
									: "Continue to Shopify"}
							</Button>
							<Button
								type="button"
								variant="secondary"
								disabled={redirectingToShopify()}
								data-preload-path={buildOrgRootPath(props.slug)}
								onClick={cancelSignIn}
							>
								Cancel
							</Button>
						</div>
					</section>
				</div>
			</Show>
			<Show when={authenticated()}>
				<form class="flow-panel" onSubmit={submit}>
					<label>
						Name
						<input
							value={name()}
							onInput={(event) => setName(event.currentTarget.value)}
							required
						/>
					</label>
					<label>
						Email
						<input
							type="email"
							value={email()}
							onInput={(event) => setEmail(event.currentTarget.value)}
							required
						/>
					</label>
					<label>
						City
						<input
							value={city()}
							onInput={(event) => setCity(event.currentTarget.value)}
							required
						/>
					</label>
					<label>
						Phone
						<input
							value={phone()}
							onInput={(event) => setPhone(event.currentTarget.value)}
							required
						/>
					</label>
					<fieldset
						class="field"
						aria-describedby="accompanist-division-instructions accompanist-division-error"
						aria-invalid={Boolean(divisionError())}
					>
						<legend class="help-legend">
							Divisions
							<HelpTooltip
								id="accompanist-divisions-help"
								label="About accompanist divisions"
								text={CUSTOMER_HELP_TEXT.accompanistDivisions}
							/>
						</legend>
						<p class="muted" id="accompanist-division-instructions">
							{getMembershipDivisionSelectionInstructions(policy())}
						</p>
						<For each={divisions()}>
							{(division) => (
								<label class="membership-consent">
									<input
										type="checkbox"
										checked={selected().includes(division.id)}
										disabled={submitting()}
										onChange={() => toggle(division.id)}
									/>
									<span>{division.displayName}</span>
								</label>
							)}
						</For>
						<p
							class="field-error"
							id="accompanist-division-error"
							aria-live="polite"
						>
							{divisionError()}
						</p>
					</fieldset>
					<div class="checkbox-help-row">
						<label class="membership-consent">
							<input
								type="checkbox"
								checked={publicDirectoryOptIn()}
								disabled={submitting()}
								onChange={(event) =>
									setPublicDirectoryOptIn(event.currentTarget.checked)
								}
							/>
							<span>
								List my name and approved divisions in the Public Directory
							</span>
						</label>
						<HelpTooltip
							id="accompanist-directory-opt-in-help"
							label="About Public Directory publishing"
							text={CHECKBOX_HELP_TEXT.accompanistDirectoryPublishing}
						/>
					</div>
					<Button type="submit" disabled={submitting()}>
						{submitting() ? "Saving…" : "Activate membership"}
					</Button>
				</form>
			</Show>
		</section>
	);
}
