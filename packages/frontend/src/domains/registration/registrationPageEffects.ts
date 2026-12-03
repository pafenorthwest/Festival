import { useBeforeLeave } from "@solidjs/router";
import { createEffect, createResource, onCleanup } from "solid-js";
import {
	discoverClassCheckoutRestart,
	getPublicDivisions,
	getPublicFestival,
	listCustomerClassRegistrations,
} from "../../lib/api.js";
import type { useRegistrationOptions } from "../../pages/festivalRegistrationHooks.js";
import type { RegistrationCart } from "./registrationPageActions.js";

const PURCHASED_HISTORY_TIMEOUT_MS = 5_000;

export function createRegistrationResources(
	slug: string,
	festivalSlug: string,
	authenticated: () => boolean,
) {
	const [festival] = createResource(
		() => [slug, festivalSlug] as const,
		([s, shortName]) => getPublicFestival(s, shortName),
	);
	const [divisions, { refetch: retryDivisions }] = createResource(
		() => slug,
		getPublicDivisions,
	);
	const [purchased] = createResource(
		() => (authenticated() ? ([slug, festivalSlug] as const) : false),
		async ([s, shortName]) => {
			const controller = new AbortController();
			const timer = setTimeout(
				() => controller.abort(),
				PURCHASED_HISTORY_TIMEOUT_MS,
			);
			try {
				return await listCustomerClassRegistrations(s, shortName, {
					signal: controller.signal,
				});
			} finally {
				clearTimeout(timer);
			}
		},
	);
	return { festival, divisions, retryDivisions, purchased };
}

export function setupRestartDiscoveryEffect(params: {
	view: () => "workspace" | "class" | "cart";
	authenticated: () => boolean;
	slug: string;
	festivalSlug: string;
	setDiscoveredRestart: (ref: string | null) => void;
}) {
	createEffect(() => {
		if (params.view() !== "cart" || !params.authenticated()) {
			params.setDiscoveredRestart(null);
			return;
		}
		let active = true;
		let request = 0;
		function discoverRestart() {
			const current = ++request;
			params.setDiscoveredRestart(null);
			void discoverClassCheckoutRestart(params.slug, params.festivalSlug)
				.then(({ recoveryReference }) => {
					if (active && request === current) {
						params.setDiscoveredRestart(recoveryReference);
					}
				})
				.catch(() => {});
		}
		function pageShow(event: PageTransitionEvent) {
			if (event.persisted) discoverRestart();
		}
		window.addEventListener("pageshow", pageShow);
		onCleanup(() => {
			active = false;
			window.removeEventListener("pageshow", pageShow);
		});
		discoverRestart();
	});
}

export function setupLeaveAndRedirectGuards(params: {
	view: () => "workspace" | "class" | "cart";
	authenticated: () => boolean;
	slug: string;
	registerPath: () => string;
	navigate: (path: string) => void;
	options: ReturnType<typeof useRegistrationOptions>;
	activeDraft: () => boolean;
	confirmDiscard: () => boolean;
	isAdding: () => boolean;
	isSubmittingCheckout: () => boolean;
	isHandingOff: () => boolean;
	setAllowLeave: (val: boolean) => void;
	setCheckoutError: (err: string | null) => void;
}) {
	useBeforeLeave((event) => {
		if (params.isSubmittingCheckout()) {
			event.preventDefault();
		}
	});
	const beforeUnload = (event: BeforeUnloadEvent) => {
		if (
			!params.isHandingOff() &&
			(params.activeDraft() || params.isSubmittingCheckout())
		) {
			event.preventDefault();
			event.returnValue = "";
		}
	};
	const requestSignOut = (event: Event) => {
		if (params.isAdding() || params.isSubmittingCheckout()) {
			event.preventDefault();
			params.setCheckoutError(
				"Please wait for the registration request to finish before signing out.",
			);
			return;
		}
		if (!params.confirmDiscard()) event.preventDefault();
		else params.setAllowLeave(true);
	};
	window.addEventListener("beforeunload", beforeUnload);
	window.addEventListener("festival:request-sign-out", requestSignOut);
	onCleanup(() => {
		window.removeEventListener("beforeunload", beforeUnload);
		window.removeEventListener("festival:request-sign-out", requestSignOut);
	});
	createEffect(() => {
		if (
			params.view() !== "cart" &&
			params.authenticated() &&
			params.options.childrenLoaded() &&
			!params.options.childrenLoading() &&
			!params.options.childrenError() &&
			params.options.children().length === 0
		) {
			params.navigate(
				`/org/${params.slug}/account/children?returnTo=${encodeURIComponent(params.registerPath())}`,
			);
		}
	});
}

export function createCheckoutRestartRef(
	cart: RegistrationCart,
	festivalSlug: string,
	discoveredRestart: () => string | null,
) {
	return () => {
		const recovery = cart.checkoutRecovery();
		if (
			recovery?.festivalShortName &&
			recovery.festivalShortName !== festivalSlug
		) {
			return null;
		}
		const reference = recovery?.restartAllowed
			? recovery.recoveryReference
			: recovery || cart.checkoutSubmission()
				? null
				: discoveredRestart();
		return reference === cart.lastRestoredRecoveryReference()
			? null
			: reference;
	};
}

export function createResumePendingCheckoutHandler(params: {
	slug: string;
	festivalSlug: string;
	getCsrf: () => string;
	cart: RegistrationCart;
	pendingCheckout: {
		ownerSlug: () => string | null;
		checkout: () => { recoveryReference?: string } | null;
		resumeWithProof: (idempotencyKey?: string) => Promise<{
			resolved?: boolean;
			submissionMatched?: boolean;
			checkoutUrl?: string | null;
		} | null>;
		markHandoff: (key: string, onComplete: () => void) => void;
	};
	isDisposed: () => boolean;
}) {
	return async () => {
		if (params.pendingCheckout.ownerSlug() !== params.slug) return;
		const submission = params.cart.checkoutSubmission();
		const reference = params.pendingCheckout.checkout()?.recoveryReference;
		const csrfToken = params.getCsrf();
		const result = await params.pendingCheckout.resumeWithProof(
			submission?.idempotencyKey,
		);
		if (
			params.isDisposed() ||
			!result ||
			params.getCsrf() !== csrfToken ||
			params.pendingCheckout.ownerSlug() !== params.slug
		)
			return;
		const submissionMatched =
			Boolean(submission) &&
			params.cart.checkoutSubmission() === submission &&
			result.submissionMatched === true;
		if (result.resolved) {
			if (submission && submissionMatched) {
				params.cart.completeCheckout(submission);
			}
			return;
		}
		if (params.pendingCheckout.checkout()?.recoveryReference !== reference) {
			return;
		}
		if (submission && submissionMatched) {
			params.pendingCheckout.markHandoff(
				`${params.festivalSlug}:${submission.idempotencyKey}`,
				() => params.cart.completeCheckout(submission),
			);
		}
		if (result.checkoutUrl) window.location.assign(result.checkoutUrl);
	};
}
