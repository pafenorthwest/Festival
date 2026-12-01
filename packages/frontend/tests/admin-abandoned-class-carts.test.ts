import { afterEach, expect, it } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import type { AppRoute } from "../src/lib/routes.js";
import {
	allEls,
	apiMocks,
	type DNode,
	dom,
	installBrowserStubs,
	makeController,
	mountInBoundary,
	resetHarness,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const AdminCheckoutRecoveryPage = await dom(
	"pages/AdminCheckoutRecoveryPage.tsx",
	"AdminCheckoutRecoveryPage",
);
const CCR = "CCR-08B4965465B9";
const customerId = "customer-for-cart";
const cart = {
	recoveryReference: CCR,
	generation: 3,
	expiresAtIso: "2026-11-15T22:00:00.000Z",
	customerId,
	customerName: "Cart Customer",
	customerEmail: "cart-customer@example.com",
	correlationId: "ffc09772-7613-4b77-8e9a-9bbcf6a271b2",
};
const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
	resetHarness();
});

function stubRecoveryApi({
	initiallyEligible = true,
	clearError,
}: {
	initiallyEligible?: boolean;
	clearError?: { status: number; error: string; code?: string };
} = {}) {
	const lookups: URL[] = [];
	const clears: Array<{ url: URL; body: unknown; headers: Headers }> = [];
	let recoveriesLoaded = 0;
	let cleared = false;
	let eligible = initiallyEligible;
	globalThis.fetch = (async (input, init) => {
		const url = new URL(
			input instanceof Request ? input.url : input,
			"http://localhost",
		);
		let response: unknown = { recoveries: [] };
		if (url.pathname.endsWith("/abandoned-carts")) {
			lookups.push(url);
			response = { carts: eligible && !cleared ? [cart] : [] };
		} else if (url.pathname.endsWith("/reap")) {
			eligible = true;
			response = { recoveredCount: 1 };
		} else if (url.pathname.endsWith("/clear-abandoned")) {
			clears.push({
				url,
				body: JSON.parse(String(init?.body)),
				headers: new Headers(init?.headers),
			});
			if (clearError) {
				const { status, ...body } = clearError;
				return Response.json(body, { status });
			}
			cleared = true;
			response = { cleared: true };
		} else {
			recoveriesLoaded += 1;
		}
		return Response.json(response);
	}) as typeof fetch;
	return { lookups, clears, recoveriesLoaded: () => recoveriesLoaded };
}

function find(root: DNode, predicate: (element: DNode) => boolean): DNode {
	const element = allEls(root).find(predicate);
	if (!element) throw new Error("Expected element to be rendered.");
	return element;
}

function button(root: DNode, text: string) {
	return find(root, (el) => el.tag === "button" && textOf(el) === text);
}

function click(element: DNode) {
	(element.props.onClick as () => void)();
}

function inputText(input: DNode, value: string) {
	(
		input.props.onInput as (event: { currentTarget: { value: string } }) => void
	)({
		currentTarget: { value },
	});
}

function submit(form: DNode) {
	(form.props.onSubmit as (event: { preventDefault: () => void }) => void)({
		preventDefault: () => {},
	});
}

function confirmNoPayment(dialog: DNode) {
	const checkbox = find(dialog, (el) => el.props.type === "checkbox");
	(
		checkbox.props.onChange as (event: {
			currentTarget: { checked: boolean };
		}) => void
	)({ currentTarget: { checked: true } });
}

async function openClearDialog(root: DNode) {
	const form = find(
		root,
		(el) => el.props["aria-label"] === "Find an abandoned cart",
	);
	const input = find(form, (el) => el.tag === "input");
	inputText(input, CCR);
	submit(form);
	await Bun.sleep(0);
	click(button(root, "Clear cart"));
	return find(root, (el) => el.props.role === "dialog");
}

it("looks up an exact checkout reference and clears only after explicit confirmation", async () => {
	const slug = "pafe";
	installBrowserStubs(`/org/${slug}/admin/checkout-recovery`);
	const api = stubRecoveryApi();
	const app = makeController({ kind: "org-admin-checkout-recovery", slug });
	const mounted = mountInBoundary(() =>
		createComponent(AdminCheckoutRecoveryPage, { app }),
	);
	try {
		const form = find(
			mounted.root,
			(el) => el.props["aria-label"] === "Find an abandoned cart",
		);
		const input = find(form, (el) => el.tag === "input");
		inputText(input, "CCR-123");
		submit(form);
		expect(textOf(mounted.root)).toContain("Enter the full checkout reference");
		expect(api.lookups).toHaveLength(0);

		inputText(input, ` ${CCR.toLowerCase()} `);
		submit(form);
		await Bun.sleep(0);
		expect(
			api.lookups.map((url) => url.searchParams.get("recoveryReference")),
		).toEqual([CCR]);

		const getDialog = () =>
			find(mounted.root, (el) => el.props.role === "dialog");
		click(button(mounted.root, "Clear cart"));
		const confirmation = textOf(getDialog());
		expect(confirmation).toContain(cart.customerName);
		expect(confirmation).toContain(cart.customerEmail);
		expect(confirmation).toContain("festival_checkout_intent_id");
		expect(confirmation).toContain(cart.correlationId);
		expect(confirmation).toContain(
			"attached payment that needs to be refunded",
		);
		expect(button(getDialog(), "Confirm and clear").props.disabled).toBe(true);
		submit(find(getDialog(), (el) => el.tag === "form"));
		click(button(getDialog(), "Cancel"));
		expect(api.clears).toHaveLength(0);
		expect(allEls(mounted.root).some((el) => el.props.role === "dialog")).toBe(
			false,
		);

		click(button(mounted.root, "Clear cart"));
		const dialog = getDialog();
		confirmNoPayment(dialog);
		expect(button(dialog, "Confirm and clear").props.disabled).toBe(false);
		submit(find(dialog, (el) => el.tag === "form"));
		await Bun.sleep(0);

		expect(api.clears).toHaveLength(1);
		expect(api.clears[0].url.pathname).toBe(
			`/api/organizations/${slug}/admin/class-checkout-recoveries/${CCR}/clear-abandoned`,
		);
		expect(api.clears[0].body).toEqual({
			expectedGeneration: 3,
			confirmNoPayment: true,
		});
		expect(api.clears[0].headers.get("X-CSRF-Token")).toBeTruthy();
		expect(api.lookups).toHaveLength(2);
		expect(api.recoveriesLoaded()).toBe(2);
		expect(textOf(mounted.root)).toContain(`Cleared ${CCR}`);
		expect(allEls(mounted.root).some((el) => el.props.role === "dialog")).toBe(
			false,
		);
		expect(mounted.boundaryErrors).toEqual([]);
	} finally {
		mounted.dispose();
	}
});

it("closes the clear confirmation, shows a notice, and reloads the lookup on conflict", async () => {
	const slug = "pafe";
	installBrowserStubs(`/org/${slug}/admin/checkout-recovery`);
	const error =
		"This cart can no longer be cleared. Refresh the lookup and check the cart's payment status.";
	const api = stubRecoveryApi({
		clearError: { status: 409, error, code: "abandoned_cart_clear_conflict" },
	});
	const app = makeController({ kind: "org-admin-checkout-recovery", slug });
	const mounted = mountInBoundary(() =>
		createComponent(AdminCheckoutRecoveryPage, { app }),
	);
	try {
		const dialog = await openClearDialog(mounted.root);
		confirmNoPayment(dialog);
		submit(find(dialog, (el) => el.tag === "form"));
		await Bun.sleep(0);

		expect(api.clears).toHaveLength(1);
		expect(
			api.lookups.map((url) => url.searchParams.get("recoveryReference")),
		).toEqual([CCR, CCR]);
		expect(api.recoveriesLoaded()).toBe(1);
		expect(allEls(mounted.root).some((el) => el.props.role === "dialog")).toBe(
			false,
		);
		const notice = find(mounted.root, (el) => el.props.role === "alert");
		expect(textOf(notice)).toBe(error);
		expect(mounted.boundaryErrors).toEqual([]);
	} finally {
		mounted.dispose();
	}
});

it("keeps the clear confirmation open with an inline error after a generic failure", async () => {
	const slug = "pafe";
	installBrowserStubs(`/org/${slug}/admin/checkout-recovery`);
	const error = "Unable to clear this cart.";
	const api = stubRecoveryApi({ clearError: { status: 500, error } });
	const app = makeController({ kind: "org-admin-checkout-recovery", slug });
	const mounted = mountInBoundary(() =>
		createComponent(AdminCheckoutRecoveryPage, { app }),
	);
	try {
		const dialog = await openClearDialog(mounted.root);
		confirmNoPayment(dialog);
		submit(find(dialog, (el) => el.tag === "form"));
		await Bun.sleep(0);

		expect(api.clears).toHaveLength(1);
		expect(api.lookups).toHaveLength(1);
		expect(api.recoveriesLoaded()).toBe(1);
		expect(find(mounted.root, (el) => el.props.role === "dialog")).toBe(dialog);
		const dialogError = find(dialog, (el) => el.props.role === "alert");
		expect(textOf(dialogError)).toBe(error);
		expect(button(dialog, "Confirm and clear").props.disabled).toBe(false);
		expect(mounted.boundaryErrors).toEqual([]);
	} finally {
		mounted.dispose();
	}
});

it("dismisses open payment help before closing the confirmation on Escape", async () => {
	const slug = "pafe";
	installBrowserStubs(`/org/${slug}/admin/checkout-recovery`);
	const api = stubRecoveryApi();
	const app = makeController({ kind: "org-admin-checkout-recovery", slug });
	const mounted = mountInBoundary(() =>
		createComponent(AdminCheckoutRecoveryPage, { app }),
	);
	try {
		const dialog = await openClearDialog(mounted.root);
		const checkbox = find(dialog, (el) => el.props.type === "checkbox");
		confirmNoPayment(dialog);
		const help = find(
			dialog,
			(el) => el.props["aria-label"] === "About verifying payment",
		);
		(help.props.onFocus as () => void)();
		expect(help.props["aria-expanded"]).toBe(true);

		function pressEscape() {
			let stopped = false;
			const event = {
				key: "Escape",
				stopPropagation: () => {
					stopped = true;
				},
			};
			(help.props.onKeyDown as (keyEvent: typeof event) => void)(event);
			if (!stopped) {
				(dialog.props.onKeyDown as (keyEvent: typeof event) => void)(event);
			}
		}

		pressEscape();
		expect(help.props["aria-expanded"]).toBe(false);
		expect(allEls(mounted.root).includes(dialog)).toBe(true);
		expect(checkbox.props.checked).toBe(true);
		expect(button(dialog, "Confirm and clear").props.disabled).toBe(false);

		pressEscape();
		expect(allEls(mounted.root).some((el) => el.props.role === "dialog")).toBe(
			false,
		);
		expect(api.clears).toHaveLength(0);
		expect(mounted.boundaryErrors).toEqual([]);
	} finally {
		mounted.dispose();
	}
});

it("looks up a selected customer's carts and discards confirmation on organization change", async () => {
	installBrowserStubs("/org/pafe/admin/checkout-recovery");
	const api = stubRecoveryApi();
	Object.assign(apiMocks, {
		searchAdminCustomers: async () => ({
			customers: [
				{ customerId, name: "Test Customer", email: "test@example.com" },
			],
		}),
		getAdminCustomerCheckoutIntents: async () => ({ intents: [] }),
	});
	const routeFor = (slug: string): AppRoute => ({
		kind: "org-admin-checkout-recovery",
		slug,
	});
	const [route, setRoute] = createSignal(routeFor("pafe"));
	const app = makeController(route);
	const mounted = mountInBoundary(() =>
		createComponent(AdminCheckoutRecoveryPage, { app }),
	);
	try {
		const search = find(
			mounted.root,
			(el) => el.tag === "input" && el.props.type === "search",
		);
		inputText(search, "Test Customer");
		submit(
			find(mounted.root, (el) => el.tag === "form" && !el.props["aria-label"]),
		);
		await Bun.sleep(0);
		const matches = find(
			mounted.root,
			(el) =>
				el.props["aria-labelledby"] === "checkout-recovery-matches" &&
				el.props.role === "table",
		);
		click(
			find(matches, (el) => el.props["aria-label"] === "Select Test Customer"),
		);
		await Bun.sleep(0);
		expect(
			api.lookups.map((url) => url.searchParams.get("customerId")),
		).toEqual([customerId]);
		click(button(mounted.root, "Clear cart"));
		const carts = find(
			mounted.root,
			(el) =>
				el.props.role === "table" &&
				String(el.props.class).includes("checkout-recovery-carts"),
		);
		expect(textOf(carts)).toContain(CCR);
		expect(textOf(mounted.root)).toContain("Clear abandoned cart?");
		setRoute(routeFor("another-org"));
		await Bun.sleep(0);
		expect(textOf(mounted.root)).not.toContain("Clear abandoned cart?");
		expect(api.clears).toHaveLength(0);
		expect(api.lookups).toHaveLength(1);
		expect(mounted.boundaryErrors).toEqual([]);
	} finally {
		mounted.dispose();
	}
});

it("refreshes the active reference lookup after an expired checkout sweep", async () => {
	const slug = "pafe";
	installBrowserStubs(`/org/${slug}/admin/checkout-recovery`);
	const api = stubRecoveryApi({ initiallyEligible: false });
	const app = makeController({ kind: "org-admin-checkout-recovery", slug });
	const mounted = mountInBoundary(() =>
		createComponent(AdminCheckoutRecoveryPage, { app }),
	);
	try {
		const form = find(
			mounted.root,
			(el) => el.props["aria-label"] === "Find an abandoned cart",
		);
		const input = find(form, (el) => el.tag === "input");
		inputText(input, CCR);
		submit(form);
		await Bun.sleep(0);
		expect(textOf(mounted.root)).toContain(
			"No eligible abandoned carts found.",
		);

		click(button(mounted.root, "Check for expired checkouts"));
		await Bun.sleep(0);
		expect(
			api.lookups.map((url) => url.searchParams.get("recoveryReference")),
		).toEqual([CCR, CCR]);
		expect(input.props.value).toBe(CCR);
		expect(textOf(mounted.root)).toContain("Clear cart");
		expect(mounted.boundaryErrors).toEqual([]);
	} finally {
		mounted.dispose();
	}
});
