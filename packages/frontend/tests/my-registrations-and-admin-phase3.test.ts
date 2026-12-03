import { afterEach, describe, expect, it } from "bun:test";
import type {
	AdminBlockingDraftDto,
	AdminClassRegistrationEntryDto,
	AdminClassRegistrationsResponse,
	ClassRegistrationState,
	FestivalClassConfigurationDto,
	RegistrarEvidenceCategory,
	RegistrarLookupEntryDto,
} from "@festival/common";
import { createComponent, createSignal } from "solid-js";
import {
	buildCompleteOfferHref,
	buildRegistrationActionCopy,
	canDiscardRegistration,
	canEditPurchasedRegistration,
	canWithdrawRegistration,
	getRegistrationCanonicalState,
	groupPurchasedRegistrations,
	hasBlockingCheckout,
	isVisibleFamilyRegistration,
	purchasedRegistrationReadOnlyReason,
	type RegistrationLifecycleItem,
} from "../src/pages/PurchasedRegistrationHelpers.js";
import {
	allEls,
	apiMocks,
	type DNode,
	dom,
	fakeUser,
	flush,
	installBrowserStubs,
	makeController,
	mountInBoundary,
	resetHarness,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const ConfirmActionDialog = await dom(
	"components/ConfirmActionDialog.tsx",
	"ConfirmActionDialog",
);
const AdminBlockingDraftsPanel = await dom(
	"components/AdminBlockingDraftsPanel.tsx",
	"AdminBlockingDraftsPanel",
);
const FestivalClassRegistrationsModal = await dom(
	"components/FestivalClassRegistrationsModal.tsx",
	"FestivalClassRegistrationsModal",
);
const RegistrarLookupPage = await dom(
	"pages/RegistrarLookupPage.tsx",
	"RegistrarLookupPage",
);
const adminFestivalsSource = await Bun.file(
	new URL("../src/pages/AdminFestivalsPage.tsx", import.meta.url),
).text();
const appStateSource = await Bun.file(
	new URL("../src/app/createFestivalAppState.ts", import.meta.url),
).text();

afterEach(() => resetHarness());

const byTestId = (root: DNode, id: string) =>
	allEls(root).find((el) => el.props["data-testid"] === id);
const mustByTestId = (root: DNode, id: string): DNode => {
	const found = byTestId(root, id);
	if (!found) throw new Error(`Expected element with data-testid="${id}"`);
	return found;
};
const must = <T>(value: T | undefined, label: string): T => {
	if (value === undefined) throw new Error(`Expected ${label}`);
	return value;
};
const allByTestId = (root: DNode, id: string) =>
	allEls(root).filter((el) => el.props["data-testid"] === id);

function fireClick(node: DNode | undefined): void {
	if (!node) throw new Error("Expected clickable element");
	(node.props.onClick as () => void)();
}

function fireInput(node: DNode | undefined, value: string): void {
	if (!node) throw new Error("Expected input element");
	(node.props.onInput as (e: { currentTarget: { value: string } }) => void)({
		currentTarget: { value },
	});
}

function makeLifecycleItem(
	id: string,
	state: ClassRegistrationState,
	overrides: Partial<RegistrationLifecycleItem> = {},
): RegistrationLifecycleItem {
	return {
		registrationId: id,
		state,
		entitlement: {
			id,
			childId: "child-1",
			festivalId: "fest-1",
			festivalClassId: "cls-piano",
			status: state === "registered" ? "confirmed" : "waitlisted",
			createdAt: "2027-03-01T00:00:00Z",
			updatedAt: "2027-03-01T00:00:00Z",
		},
		festivalClass: {
			id: "cls-piano",
			festivalId: "fest-1",
			displayName: "Piano Solo",
			classSubtypeId: "solo",
			divisionId: "piano",
			minimumAge: 8,
			maximumAge: 10,
			price: "45.00",
			maximumPerformancePieces: 2,
			performanceMinutes: 8,
			capacity: 15,
			isActive: true,
		},
		child: { id: "child-1", name: "Alex Chen" },
		metadata: {
			id: `meta-${id}`,
			festivalId: "fest-1",
			classEntitlementId: id,
			teacherMembershipId: "t-1",
			teacherName: null,
			accompanistMembershipId: null,
			repertoireJson: [],
			repertoireItems: [],
		},
		paidAtIso: state === "registered" ? "2027-03-02T00:00:00Z" : null,
		metadataEditCutoffIso: "2027-04-10T00:00:00Z",
		canEditMetadata: true,
		...overrides,
	};
}

describe("PurchasedRegistrationHelpers and ConfirmActionDialog", () => {
	it("handles all 4 ordinary states plus draft, excludes discarded, and marks withdrawn read-only", () => {
		const states: ClassRegistrationState[] = [
			"waitlist",
			"available_for_registration",
			"registered",
			"withdrawn",
			"draft",
			"discarded",
		];
		const items = states.map((s) => makeLifecycleItem(`reg-${s}`, s));
		for (const item of items) {
			expect(getRegistrationCanonicalState(item)).toBe(item.state);
		}
		expect(
			items.filter(isVisibleFamilyRegistration).map((i) => i.state),
		).toEqual([
			"waitlist",
			"available_for_registration",
			"registered",
			"withdrawn",
			"draft",
		]);
		const grouped = groupPurchasedRegistrations(items);
		expect(grouped).toHaveLength(1);
		expect(grouped[0].registrations.map((r) => r.state)).not.toContain(
			"discarded",
		);

		const withdrawn = must(
			items.find((i) => i.state === "withdrawn"),
			"withdrawn item",
		);
		expect(
			canEditPurchasedRegistration(
				withdrawn,
				Date.parse("2027-03-05T00:00:00Z"),
			),
		).toBe(false);
		expect(canWithdrawRegistration(withdrawn)).toBe(false);
		expect(canDiscardRegistration(withdrawn)).toBe(false);
		expect(purchasedRegistrationReadOnlyReason(withdrawn)).toContain(
			"read-only",
		);

		const draft = must(
			items.find((i) => i.state === "draft"),
			"draft item",
		);
		expect(canDiscardRegistration(draft)).toBe(true);
		expect(canWithdrawRegistration(draft)).toBe(false);
	});

	it("builds complete-offer href for festival and registrationId and exposes blocking-checkout copy", () => {
		expect(
			buildCompleteOfferHref("pafe", "spring-2026", "cls/1", "reg-offer-42"),
		).toBe(
			"/org/pafe/festival/spring-2026/register/class/cls%2F1?completeOffer=reg-offer-42",
		);
		const lockedOffer = makeLifecycleItem(
			"reg-offer",
			"available_for_registration",
			{ hasBlockingCheckout: true },
		);
		const lockedDraft = makeLifecycleItem("reg-draft", "draft", {
			hasBlockingCheckout: true,
		});
		expect(hasBlockingCheckout(lockedOffer)).toBe(true);
		expect(hasBlockingCheckout(lockedDraft)).toBe(true);
		expect(
			buildRegistrationActionCopy("withdraw", lockedOffer).blockingMessage,
		).toContain("active Shopify checkout");
		expect(
			buildRegistrationActionCopy("discard", lockedDraft).blockingMessage,
		).toContain("active Shopify checkout");
		expect(
			buildRegistrationActionCopy(
				"withdraw",
				makeLifecycleItem("reg-paid", "registered"),
			).note,
		).toContain("Shopify");
	});

	it("ConfirmActionDialog requires two-step confirmation and prevents duplicate submission while busy", () => {
		installBrowserStubs("/org/pafe/account/classes");
		const [open, setOpen] = createSignal(true);
		const [busy, setBusy] = createSignal(false);
		let confirmCount = 0;
		let cancelCount = 0;

		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(ConfirmActionDialog, {
				get open() {
					return open();
				},
				title: "Withdraw from waitlist?",
				description: "Removes performer from waitlist.",
				note: "Refunds are handled manually in Shopify.",
				confirmLabel: "Confirm withdrawal",
				get busy() {
					return busy();
				},
				onConfirm: () => {
					if (busy()) return;
					confirmCount += 1;
					setBusy(true);
				},
				onCancel: () => {
					cancelCount += 1;
					setOpen(false);
				},
			}),
		);

		try {
			expect(boundaryErrors).toEqual([]);
			expect(byTestId(root, "confirm-action-dialog")).toBeDefined();
			expect(confirmCount).toBe(0);

			const submitBtn = mustByTestId(root, "confirm-action-submit");
			fireClick(submitBtn);
			expect(confirmCount).toBe(1);
			expect(submitBtn.props.disabled).toBe(true);
			expect(textOf(submitBtn)).toBe("Submitting…");
			fireClick(submitBtn);
			expect(confirmCount).toBe(1);

			setBusy(false);
			fireClick(byTestId(root, "confirm-action-cancel"));
			expect(cancelCount).toBe(1);
			expect(byTestId(root, "confirm-action-dialog")).toBeUndefined();
		} finally {
			dispose();
		}
	});
});

describe("AdminFestivalsPage Collaborative checkbox and AdminBlockingDraftsPanel", () => {
	it("wires create and edit Collaborative checkboxes plus AdminBlockingDraftsPanel", () => {
		expect(adminFestivalsSource).toContain(
			'data-testid="subtype-collaborative-checkbox"',
		);
		expect(adminFestivalsSource).toContain(
			'data-testid="edit-subtype-collaborative-checkbox"',
		);
		expect(adminFestivalsSource).toContain("<AdminBlockingDraftsPanel");
	});

	it("enforces required reason, shows closed festival status, and disables checkout-locked drafts", async () => {
		installBrowserStubs("/org/pafe/admin/festivals");
		const drafts: AdminBlockingDraftDto[] = [
			{
				id: "draft-closed",
				festivalId: "fest-closed",
				festivalShortName: "winter-2025",
				festivalName: "Winter 2025",
				festivalClassId: "cls-1",
				className: "Piano Duet",
				childId: "c-1",
				childName: "Maya Lin",
				parentName: "Sam Lin",
				parentEmail: "sam@example.com",
				hasBlockingCheckout: false,
				updatedAtIso: "2025-12-01T00:00:00Z",
			},
			{
				id: "draft-locked",
				festivalId: "fest-open",
				festivalShortName: "spring-2026",
				festivalName: "Spring 2026",
				festivalClassId: "cls-2",
				className: "Chamber Strings",
				childId: "c-2",
				childName: "Noah Park",
				parentName: "Dana Park",
				parentEmail: "dana@example.com",
				hasBlockingCheckout: true,
				updatedAtIso: "2026-03-01T00:00:00Z",
			},
		];
		const discardedCalls: Array<{ id: string; reason: string }> = [];
		apiMocks.listClassSubtypeBlockingDrafts = async () => ({
			blockingDrafts: drafts,
		});
		apiMocks.discardAdminDraftRegistration = async (
			_s: string,
			_f: string,
			id: string,
			_t: string,
			reason: string,
		) => {
			discardedCalls.push({ id, reason });
			return { discarded: true };
		};

		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(AdminBlockingDraftsPanel, {
				slug: "pafe",
				subtypeId: "sub-collab",
				subtypeName: "Chamber",
				festivals: [
					{
						shortName: "winter-2025",
						name: "Winter 2025",
						registrationOpensAt: "2025-01-01T00:00:00Z",
						registrationClosesAt: "2025-02-01T00:00:00Z",
					},
				],
				getIdToken: async () => "admin-token",
				onClose: () => undefined,
			}),
		);

		try {
			await flush();
			expect(boundaryErrors).toEqual([]);
			const closedRow = mustByTestId(root, "blocking-draft-draft-closed");
			expect(textOf(closedRow)).toContain("Winter 2025");
			expect(textOf(closedRow)).toContain("Closed");

			const discardClosedBtn = mustByTestId(
				root,
				"discard-draft-button-draft-closed",
			);
			expect(discardClosedBtn.props.disabled).toBe(true);
			expect(
				mustByTestId(root, "discard-draft-reason-draft-locked").props.disabled,
			).toBe(true);
			expect(
				mustByTestId(root, "discard-draft-button-draft-locked").props.disabled,
			).toBe(true);
			expect(
				textOf(mustByTestId(root, "blocking-draft-draft-locked")),
			).toContain("Active checkout lock");

			fireInput(
				byTestId(root, "discard-draft-reason-draft-closed"),
				"  Abandoned winter draft  ",
			);
			expect(discardClosedBtn.props.disabled).toBe(false);
			fireClick(discardClosedBtn);
			await flush();
			expect(discardedCalls).toEqual([
				{ id: "draft-closed", reason: "Abandoned winter draft" },
			]);
		} finally {
			dispose();
		}
	});
});

describe("FestivalClassRegistrationsModal", () => {
	const classItem = {
		id: "cls-1",
		displayName: "Junior Piano",
	} as FestivalClassConfigurationDto;
	const entry = (
		id: string,
		state: AdminClassRegistrationEntryDto["state"],
		overrides: Partial<AdminClassRegistrationEntryDto> = {},
	): AdminClassRegistrationEntryDto => ({
		id,
		childId: `child-${id}`,
		childName: `Child ${id}`,
		parentName: `Parent ${id}`,
		parentEmail: `${id}@example.com`,
		parentPhone: "555-0100",
		state,
		queuedAt: "2026-03-01T10:00:00Z",
		offeredAt:
			state === "available_for_registration" ? "2026-03-02T10:00:00Z" : null,
		registeredAt: state === "registered" ? "2026-03-03T10:00:00Z" : null,
		withdrawnAt: state === "withdrawn" ? "2026-03-04T10:00:00Z" : null,
		hasBlockingCheckout: false,
		...overrides,
	});

	it("renders 3 active counts, withdrawn history, deduplicated open-offer contacts, and grant/reverse/two-step withdraw", async () => {
		installBrowserStubs("/org/pafe/admin/festivals/spring/classes");
		const response: AdminClassRegistrationsResponse = {
			counts: {
				waitlist: 1,
				availableForRegistration: 1,
				registered: 1,
				withdrawn: 1,
			},
			openOfferContacts: [
				{
					parentName: "Parent offer-1",
					parentEmail: "offer-1@example.com",
					parentPhone: "555-0100",
					offerCount: 2,
					lastOfferedAt: "2026-03-02T10:00:00Z",
				},
			],
			activeEntries: [
				entry("wait-1", "waitlist"),
				entry("offer-1", "available_for_registration"),
				entry("reg-1", "registered"),
			],
			withdrawnEntries: [entry("wd-1", "withdrawn")],
		};
		const called: string[] = [];
		apiMocks.listAdminClassRegistrations = async () => response;
		apiMocks.promoteAdminClassRegistration = async (
			_s: string,
			_f: string,
			id: string,
		) => {
			called.push(`grant:${id}`);
			return {};
		};
		apiMocks.reverseOfferAdminClassRegistration = async (
			_s: string,
			_f: string,
			id: string,
		) => {
			called.push(`reverse:${id}`);
			return {};
		};
		apiMocks.withdrawAdminClassRegistration = async (
			_s: string,
			_f: string,
			id: string,
		) => {
			called.push(`withdraw:${id}`);
			return {};
		};

		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(FestivalClassRegistrationsModal, {
				isOpen: true,
				slug: "pafe",
				festivalSlug: "spring",
				classItem,
				idToken: "admin-token",
				onClose: () => undefined,
			}),
		);

		try {
			await flush();
			expect(boundaryErrors).toEqual([]);
			expect(textOf(mustByTestId(root, "count-waitlist"))).toBe("1");
			expect(textOf(mustByTestId(root, "count-available"))).toBe("1");
			expect(textOf(mustByTestId(root, "count-registered"))).toBe("1");
			expect(textOf(mustByTestId(root, "count-withdrawn"))).toBe("1");
			expect(textOf(mustByTestId(root, "section-withdrawn"))).toContain(
				"Child wd-1",
			);
			expect(
				textOf(mustByTestId(root, "open-offers-contact-summary")),
			).toContain("Parent offer-1");

			fireClick(byTestId(root, "grant-offer-wait-1"));
			await flush();
			fireClick(byTestId(root, "reverse-offer-offer-1"));
			await flush();

			fireClick(byTestId(root, "withdraw-entry-reg-1"));
			expect(textOf(mustByTestId(root, "withdraw-confirm-panel"))).toContain(
				"processed manually in Shopify",
			);
			expect(called).not.toContain("withdraw:reg-1");

			fireClick(byTestId(root, "confirm-withdraw-button"));
			await flush();
			expect(called).toEqual([
				"grant:wait-1",
				"reverse:offer-1",
				"withdraw:reg-1",
			]);
		} finally {
			dispose();
		}
	});
});

describe("RegistrarLookupPage", () => {
	function makeRegistrarApp(role: "Admin" | "Registrar" | "Read Only") {
		const base = makeController(
			{
				kind: "festival-admin-registrar-lookup",
				slug: "pafe",
				festivalSlug: "spring",
			} as never,
			fakeUser("u-1", "staff@example.com"),
		);
		return {
			...base,
			sessionMembership: () => ({ role }),
			canAccessRegistrarLookup: () => role === "Admin" || role === "Registrar",
		};
	}

	it("grants access to Admin and Registrar, denies Read Only", () => {
		expect(appStateSource).toContain(
			'role === "Admin" || role === "Registrar"',
		);
		for (const role of ["Admin", "Registrar"] as const) {
			const { root, dispose } = mountInBoundary(() =>
				createComponent(RegistrarLookupPage, {
					app: makeRegistrarApp(role),
					slug: "pafe",
					festivalSlug: "spring",
				}),
			);
			try {
				expect(byTestId(root, "registrar-lookup-page")).toBeDefined();
			} finally {
				dispose();
			}
		}
		const { root, dispose } = mountInBoundary(() =>
			createComponent(RegistrarLookupPage, {
				app: makeRegistrarApp("Read Only"),
				slug: "pafe",
				festivalSlug: "spring",
			}),
		);
		try {
			expect(byTestId(root, "registrar-lookup-page")).toBeUndefined();
			expect(textOf(root)).toContain("Only Admin or Registrar members");
		} finally {
			dispose();
		}
	});

	it("renders all 5 evidence categories, stale badge, and zero write/recovery controls", async () => {
		installBrowserStubs("/org/pafe/admin/festivals/spring/registrar-lookup");
		const categories: RegistrarEvidenceCategory[] = [
			"no_linked_order",
			"unresolved_checkout",
			"verified_payment_awaiting_registration",
			"completed_registration",
			"withdrawn_history",
		];
		const entries: RegistrarLookupEntryDto[] = categories.map((cat, idx) => ({
			registration: {
				id: `reg-${idx}`,
				state: cat === "withdrawn_history" ? "withdrawn" : "registered",
				childId: `c-${idx}`,
				childName: `Performer ${idx}`,
				parentName: "Parent One",
				parentEmail: "parent@example.com",
				festivalId: "fest-1",
				festivalShortName: "spring",
				festivalName: "Spring 2026",
				festivalClassId: "cls-1",
				className: "Solo Piano",
				queuedAt: null,
				offeredAt: null,
				registeredAt: "2026-03-01T12:00:00Z",
				withdrawnAt:
					cat === "withdrawn_history" ? "2026-03-05T12:00:00Z" : null,
				discardedAt: null,
			},
			paymentEvidence: {
				evidenceCategory: cat,
				statusLabel: `Status for ${cat}`,
				isStaleOrUnverifiable: cat === "unresolved_checkout",
				staleReason:
					cat === "unresolved_checkout"
						? "Shopify verification timed out."
						: null,
				verificationTime: "2026-03-06T12:00:00Z",
				safeOrderReference: cat === "completed_registration" ? "#1042" : null,
				safeCheckoutReference: "CHK-01",
				paidAmountCents: cat === "completed_registration" ? 4500 : null,
				paidCurrencyCode: "USD",
			},
		}));
		apiMocks.lookupRegistrarRecords = async () => ({
			query: "parent@example.com",
			entries,
		});

		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(RegistrarLookupPage, {
				app: makeRegistrarApp("Registrar"),
				slug: "pafe",
				festivalSlug: "spring",
			}),
		);

		try {
			fireInput(byTestId(root, "registrar-lookup-query"), "parent@example.com");
			const form = must(
				allEls(root).find((el) => el.tag === "form"),
				"registrar form",
			);
			(form.props.onSubmit as (e: { preventDefault: () => void }) => void)({
				preventDefault: () => undefined,
			});
			await flush();

			expect(boundaryErrors).toEqual([]);
			expect(
				allByTestId(root, "registrar-evidence-category").map(textOf),
			).toEqual([
				"No linked order observed",
				"Unresolved checkout",
				"Verified payment awaiting registration",
				"Completed registration",
				"Withdrawn history",
			]);
			expect(textOf(mustByTestId(root, "registrar-stale-badge"))).toBe(
				"Stale / Unverifiable",
			);
			expect(textOf(mustByTestId(root, "registrar-stale-reason"))).toContain(
				"Shopify verification timed out.",
			);
			expect(
				allEls(root)
					.filter((el) => el.tag === "button")
					.map((b) => textOf(b).trim()),
			).toEqual(["Search"]);
		} finally {
			dispose();
		}
	});
});
