import type {
	CustomerProfile,
	CustomerSessionProfile,
	UpdateCustomerProfileInput,
} from "@festival/common";
import {
	createEffect,
	createSignal,
	onCleanup,
	onMount,
	Show,
	untrack,
} from "solid-js";
import { Button } from "../components/Button.js";
import { useOptionalCustomerIdentity } from "../domains/customer/CustomerIdentityContext.js";
import { getCustomerProfile, updateCustomerProfile } from "../lib/api.js";
import { CustomerAccountPageLayout } from "./CustomerAccountPageLayout.js";

export const CONTACT_PROFILE_FOLLOWUP_DELAYS_MS = [1500, 3000, 5000] as const;

function emptyProfile(): UpdateCustomerProfileInput {
	return {
		name: "",
		email: "",
		mailingAddress: {
			line1: "",
			line2: "",
			city: "",
			region: "",
			postalCode: "",
			countryCode: "",
		},
		phone: "",
	};
}

function toProfileForm(current: {
	name?: string | null;
	email?: string | null;
	mailingAddress?: {
		line1?: string | null;
		line2?: string | null;
		city?: string | null;
		region?: string | null;
		postalCode?: string | null;
		countryCode?: string | null;
	} | null;
	phone?: string | null;
}): UpdateCustomerProfileInput {
	return {
		name: current.name ?? "",
		email: current.email ?? "",
		mailingAddress: {
			line1: current.mailingAddress?.line1 ?? "",
			line2: current.mailingAddress?.line2 ?? "",
			city: current.mailingAddress?.city ?? "",
			region: current.mailingAddress?.region ?? "",
			postalCode: current.mailingAddress?.postalCode ?? "",
			countryCode: current.mailingAddress?.countryCode ?? "",
		},
		phone: current.phone ?? "",
	};
}

function profileSignature(raw: CustomerProfile): string {
	return JSON.stringify({
		...toProfileForm(raw),
		updatedAtIso: raw.updatedAtIso ?? null,
	});
}

export function CustomerAccountContactPage(props: {
	slug: string;
	followUpDelaysMs?: readonly number[];
}) {
	const customerIdentity = useOptionalCustomerIdentity();
	const [profile, setProfile] = createSignal<UpdateCustomerProfileInput>(
		emptyProfile(),
	);
	const [savingProfile, setSavingProfile] = createSignal(false);
	const [error, setError] = createSignal("");
	const [status, setStatus] = createSignal("");
	const [activeSessionKey, setActiveSessionKey] = createSignal<string | null>(
		null,
	);
	let csrfToken = "";
	let loadGeneration = 0;
	let dirty = false;
	let disposed = false;
	let hadPendingCheckout = false;
	let lastProfileSignature: string | null = null;
	let followUpTimer: ReturnType<typeof setTimeout> | undefined;
	let form: HTMLFormElement | undefined;

	const followUpDelays = () =>
		props.followUpDelaysMs ?? CONTACT_PROFILE_FOLLOWUP_DELAYS_MS;

	function cancelFollowUp() {
		if (followUpTimer !== undefined) {
			clearTimeout(followUpTimer);
			followUpTimer = undefined;
		}
	}

	function isCurrentLoad(sessionKey: string, generation: number): boolean {
		return (
			!disposed &&
			activeSessionKey() === sessionKey &&
			loadGeneration === generation
		);
	}

	function resetSessionState() {
		cancelFollowUp();
		loadGeneration += 1;
		setActiveSessionKey(null);
		csrfToken = "";
		dirty = false;
		hadPendingCheckout = false;
		lastProfileSignature = null;
		setProfile(emptyProfile());
		setError("");
		setStatus("");
		setSavingProfile(false);
	}

	function scheduleFollowUp(
		sessionKey: string,
		generation: number,
		baselineSignature: string,
		attemptIndex: number,
	) {
		const delay = followUpDelays()[attemptIndex];
		if (delay === undefined) return;
		cancelFollowUp();
		followUpTimer = setTimeout(() => {
			followUpTimer = undefined;
			if (!isCurrentLoad(sessionKey, generation) || dirty || savingProfile()) {
				return;
			}
			void runProfileLoad(
				sessionKey,
				generation,
				baselineSignature,
				attemptIndex + 1,
			);
		}, delay);
	}

	async function runProfileLoad(
		sessionKey: string,
		generation: number,
		baselineSignature: string | null,
		attemptIndex: number,
	) {
		try {
			const profileResponse = await getCustomerProfile(props.slug);
			if (!isCurrentLoad(sessionKey, generation) || dirty || savingProfile()) {
				return;
			}
			setError("");
			const nextSignature = profileSignature(profileResponse.profile);
			setProfile(toProfileForm(profileResponse.profile));
			lastProfileSignature = nextSignature;
			dirty = false;
			if (baselineSignature !== null && nextSignature !== baselineSignature) {
				return;
			}
			if (attemptIndex < followUpDelays().length) {
				scheduleFollowUp(
					sessionKey,
					generation,
					baselineSignature ?? nextSignature,
					attemptIndex,
				);
			}
		} catch (err) {
			if (isCurrentLoad(sessionKey, generation)) {
				setError((err as Error).message);
			}
		}
	}

	function startProfileRefresh() {
		const sessionKey = activeSessionKey();
		if (disposed || !sessionKey || dirty || savingProfile()) return;
		cancelFollowUp();
		loadGeneration += 1;
		const generation = loadGeneration;
		void runProfileLoad(sessionKey, generation, lastProfileSignature, 0);
	}

	function handleAuthenticated(session: CustomerSessionProfile) {
		const nextKey = `${props.slug}:${session.csrfToken}`;
		if (activeSessionKey() !== nextKey) {
			resetSessionState();
			setActiveSessionKey(nextKey);
			csrfToken = session.csrfToken;
		}
		startProfileRefresh();
	}

	function updateField(field: "name" | "email" | "phone", value: string) {
		dirty = true;
		cancelFollowUp();
		setProfile((current) => ({ ...current, [field]: value }));
	}

	function updateMailingField(
		field: keyof UpdateCustomerProfileInput["mailingAddress"],
		value: string,
	) {
		dirty = true;
		cancelFollowUp();
		setProfile((current) => ({
			...current,
			mailingAddress: {
				...current.mailingAddress,
				[field]: value,
			},
		}));
	}

	if (customerIdentity) {
		createEffect(() => {
			const session = customerIdentity.customerSession();
			const currentKey = session.authenticated
				? `${props.slug}:${session.csrfToken}`
				: null;
			const pending = customerIdentity.pendingCheckout.checkout();
			if (!currentKey || currentKey !== activeSessionKey()) {
				hadPendingCheckout = false;
				return;
			}
			if (pending !== null) {
				hadPendingCheckout = true;
				return;
			}
			if (hadPendingCheckout) {
				hadPendingCheckout = false;
				untrack(() => startProfileRefresh());
			}
		});
	}

	onMount(() => {
		const handleVisibilityChange = () => {
			if (document.visibilityState === "visible") startProfileRefresh();
		};
		if (typeof window !== "undefined") {
			window.addEventListener("pageshow", startProfileRefresh);
			window.addEventListener("focus", startProfileRefresh);
		}
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", handleVisibilityChange);
		}
		onCleanup(() => {
			disposed = true;
			cancelFollowUp();
			loadGeneration += 1;
			if (typeof window !== "undefined") {
				window.removeEventListener("pageshow", startProfileRefresh);
				window.removeEventListener("focus", startProfileRefresh);
			}
			if (typeof document !== "undefined") {
				document.removeEventListener(
					"visibilitychange",
					handleVisibilityChange,
				);
			}
		});
	});

	async function saveProfile() {
		const sessionKey = activeSessionKey();
		if (!sessionKey || savingProfile()) return;
		cancelFollowUp();
		loadGeneration += 1;
		const generation = loadGeneration;
		setError("");
		setStatus("");
		setSavingProfile(true);
		try {
			const response = await updateCustomerProfile(
				props.slug,
				csrfToken,
				profile(),
			);
			if (!isCurrentLoad(sessionKey, generation)) return;
			setProfile(toProfileForm(response.profile));
			lastProfileSignature = profileSignature(response.profile);
			dirty = false;
			setStatus("Profile saved in Festival.");
		} catch (err) {
			if (isCurrentLoad(sessionKey, generation)) {
				setError((err as Error).message);
			}
		} finally {
			if (isCurrentLoad(sessionKey, generation)) {
				setSavingProfile(false);
			}
		}
	}

	return (
		<CustomerAccountPageLayout
			slug={props.slug}
			onAuthenticated={handleAuthenticated}
			onUnauthenticated={resetSessionState}
		>
			{() => (
				<>
					<h1>Contact Information</h1>
					<form
						ref={form}
						class="flow-panel"
						onSubmit={(event) => {
							event.preventDefault();
							void saveProfile();
						}}
					>
						<h2>Festival profile</h2>
						<p class="muted">
							These details are stored in Festival. Changes here do not update
							Shopify.
						</p>
						<label>
							<span>Name</span>
							<input
								required
								value={profile().name}
								onInput={(event) =>
									updateField("name", event.currentTarget.value)
								}
							/>
						</label>
						<label>
							<span>Email</span>
							<input
								type="email"
								required
								value={profile().email}
								onInput={(event) =>
									updateField("email", event.currentTarget.value)
								}
							/>
						</label>
						<label>
							<span>Phone</span>
							<input
								type="tel"
								required
								value={profile().phone}
								onInput={(event) =>
									updateField("phone", event.currentTarget.value)
								}
							/>
						</label>
						<fieldset>
							<legend>Mailing address</legend>
							{(
								[
									["line1", "Address line 1"],
									["line2", "Address line 2"],
									["city", "City"],
									["region", "State or region"],
									["postalCode", "Postal code"],
									["countryCode", "Two-letter country code"],
								] as const
							).map(([field, label]) => (
								<label>
									<span>{label}</span>
									<input
										required={field !== "line2"}
										maxlength={field === "countryCode" ? 2 : undefined}
										value={profile().mailingAddress[field] ?? ""}
										onInput={(event) =>
											updateMailingField(field, event.currentTarget.value)
										}
									/>
								</label>
							))}
						</fieldset>
						<Button
							type="button"
							disabled={savingProfile()}
							onClick={() => {
								if (form?.reportValidity()) void saveProfile();
							}}
						>
							{savingProfile() ? "Saving…" : "Save Festival profile"}
						</Button>
					</form>
					<Show when={status()}>
						{(message) => <p role="status">{message()}</p>}
					</Show>
					<Show when={error()}>
						{(message) => (
							<p class="error-text" role="alert">
								{message()}
							</p>
						)}
					</Show>
				</>
			)}
		</CustomerAccountPageLayout>
	);
}
