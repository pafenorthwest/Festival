import { afterEach, describe, expect, it } from "bun:test";
import { createComponent, createSignal, Show } from "solid-js";
import {
	allEls,
	apiMocks,
	type DNode,
	dom,
	flush,
	installBrowserStubs,
	makeController,
	mountInShell,
	resetHarness,
	sampleFestival,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const CustomerIdentityProvider = await dom(
	"domains/customer/CustomerIdentityContext.tsx",
	"CustomerIdentityProvider",
);
const FestivalClassRegistrationPage = await dom(
	"pages/FestivalClassRegistrationPage.tsx",
	"FestivalClassRegistrationPage",
);

const origDoc = globalThis.document;

function stubDocument(visibilityState: "visible" | "hidden" = "visible") {
	const doc = Object.assign(new EventTarget(), {
		visibilityState,
		activeElement: null as unknown,
	});
	globalThis.document = doc as unknown as Document;
	return doc;
}

afterEach(() => {
	resetHarness();
	globalThis.document = origDoc;
});

function installRegistrationMocks(options?: {
	hasCurrentValidAgeSnapshot?: boolean;
	onSessionFetch?: () => void;
	classAvailability?: "available" | "waitlist";
}) {
	const availability = options?.classAvailability ?? "available";
	const isWaitlist = availability === "waitlist";
	Object.assign(apiMocks, {
		getCustomerSession: async () => {
			options?.onSessionFetch?.();
			return {
				session: {
					authenticated: true,
					csrfToken: "csrf-1",
					expiresAtIso: "2027-01-01T00:00:00.000Z",
				},
			};
		},
		getPendingClassCheckout: async () => ({ checkout: null }),
		getPublicFestival: async () => ({ festival: sampleFestival }),
		getPublicDivisions: async () => ({
			divisions: [{ id: "div-1", displayName: "Piano", displayOrder: 1 }],
			instruments: [
				{ id: "inst-1", displayName: "Piano", displayOrder: 1 },
				{ id: "inst-2", displayName: "Violin", displayOrder: 2 },
			],
		}),
		listCustomerClassRegistrations: async () => ({ registrations: [] }),
		getCustomerChildren: async () => ({
			children: [
				{
					id: "child-1",
					displayName: "Alice",
					hasCurrentValidAgeSnapshot:
						options?.hasCurrentValidAgeSnapshot ?? true,
				},
			],
		}),
		listRegistrationAccompanists: async () => ({
			accompanists: [{ id: "acc-1", name: "Pat Accompanist" }],
		}),
		listRegistrationTeachers: async () => ({
			teachers: [{ id: "teacher-1", name: "Dr. Smith" }],
		}),
		listRegistrationEligibleClasses: async () => ({
			classes: [
				{
					id: "cls-1",
					displayName: "Junior Solo",
					divisionId: "div-1",
					classSubtypeId: "sub-1",
					minimumAge: 6,
					maximumAge: 18,
					price: "45.00",
					maximumPerformancePieces: 2,
					performanceMinutes: 15,
					capacity: 10,
					placedCount: isWaitlist ? 10 : 1,
					availability,
					isRegistrationOpen: true,
				},
			],
		}),
		evaluateRegistrationEligibility: async (
			_slug: string,
			_festivalSlug: string,
			items: Array<{ id?: string; childId: string; festivalClassId: string }>,
		) => ({
			results: items.map((item) => ({
				lineItemId: item.id,
				childId: item.childId,
				festivalClassId: item.festivalClassId,
				isEligible: !isWaitlist,
				eligible: !isWaitlist,
				reasonCode: isWaitlist ? "SOLD_OUT" : "AVAILABLE",
				availability,
			})),
		}),
		getCustomerProfile: async () => ({
			profile: {
				name: "Parent",
				email: "parent@example.com",
				phone: "555-0100",
			},
		}),
		listFestivalWaitlistEntries: async () => ({ entries: [] }),
		discoverClassCheckoutRestart: async () => ({ recoveryReference: null }),
	});
}

function setupControllerWithWorkspace() {
	const app = makeController({
		kind: "festival-register-class",
		slug: "pafe",
		festivalSlug: "spring-2026",
		classId: "cls-1",
	});
	const workspace = app.parentRegistration.workspace("pafe", "spring-2026");
	workspace.setChildId("child-1");
	workspace.setDivisionId("div-1");
	workspace.setTeacherId("teacher-1");
	return app;
}

function findById(root: DNode, id: string): DNode | undefined {
	return allEls(root).find((el) => el.props.id === id);
}

function findButtonByText(root: DNode, label: string): DNode | undefined {
	return allEls(root).find(
		(el) => el.tag === "button" && textOf(el).trim() === label,
	);
}

function setInputValue(root: DNode, id: string, value: string): void {
	const el = findById(root, id);
	expect(el).toBeDefined();
	(el?.props.onInput as ((event: unknown) => void) | undefined)?.({
		currentTarget: { value },
	});
}

function setSelectValue(root: DNode, id: string, value: string): void {
	const el = findById(root, id);
	expect(el).toBeDefined();
	(el?.props.onChange as ((event: unknown) => void) | undefined)?.({
		currentTarget: { value },
	});
}

function getFieldValue(root: DNode, id: string): string {
	const el = findById(root, id);
	expect(el).toBeDefined();
	return String(el?.props.value ?? "");
}

interface PieceInputValues {
	title: string;
	composer: string;
	movement: string;
	durationMinutes: string;
	durationSeconds: string;
}

function enterPieceInputs(root: DNode, piece: PieceInputValues): void {
	setInputValue(root, "registration-piece-title", piece.title);
	setInputValue(root, "registration-piece-composer", piece.composer);
	setInputValue(root, "registration-piece-movement", piece.movement);
	setInputValue(root, "registration-piece-minutes", piece.durationMinutes);
	setInputValue(root, "registration-piece-seconds", piece.durationSeconds);
}

function expectPieceInputs(root: DNode, expected: PieceInputValues): void {
	expect(getFieldValue(root, "registration-piece-title")).toBe(expected.title);
	expect(getFieldValue(root, "registration-piece-composer")).toBe(
		expected.composer,
	);
	expect(getFieldValue(root, "registration-piece-movement")).toBe(
		expected.movement,
	);
	expect(getFieldValue(root, "registration-piece-minutes")).toBe(
		expected.durationMinutes,
	);
	expect(getFieldValue(root, "registration-piece-seconds")).toBe(
		expected.durationSeconds,
	);
}

function submitPieceForm(root: DNode): void {
	const form = allEls(root).find(
		(el) =>
			el.tag === "form" &&
			String(el.props.class ?? "").includes("parent-piece-form"),
	);
	expect(form).toBeDefined();
	(form?.props.onSubmit as ((event: unknown) => void) | undefined)?.({
		preventDefault: () => undefined,
	});
}

function mountViewSignal(
	app: ReturnType<typeof makeController>,
	initial: { view: "workspace" | "class" | "cart"; classId?: string },
) {
	const [activeView, setActiveView] = createSignal(initial);
	const mounted = mountInShell(app, CustomerIdentityProvider, () =>
		createComponent(Show, {
			get when() {
				return activeView();
			},
			keyed: true,
			children: (current) =>
				createComponent(FestivalClassRegistrationPage, {
					app,
					slug: "pafe",
					festivalSlug: "spring-2026",
					view: current.view,
					classId: current.classId,
				}),
		}),
	);
	return { mounted, setActiveView };
}

describe("registration workspace actions", () => {
	const juniorSoloCartItem = {
		childId: "child-1",
		childName: "Alice",
		divisionId: "div-1",
		divisionName: "Piano",
		teacherId: "teacher-1",
		teacherName: "Dr. Smith",
		classId: "cls-1",
		className: "Junior Solo",
		priceCents: 4500,
		pieces: [{ title: "Minuet", composer: "Bach", durationSeconds: 135 }],
	};

	it("shows one View Cart action in the heading when there are items to review", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register");
		installRegistrationMocks();
		const app = setupControllerWithWorkspace();
		const navigated: string[] = [];
		app.navigate = (path: string) => {
			navigated.push(path);
		};
		const { mounted } = mountViewSignal(app, { view: "workspace" });
		const cart = app.parentRegistration.workspace("pafe", "spring-2026").cart;
		const cartButtons = () =>
			allEls(mounted.root).filter(
				(el) =>
					el.tag === "button" &&
					textOf(el).trim().toLowerCase() === "view cart",
			);

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);
			expect(cartButtons()).toHaveLength(0);

			cart.addItem(juniorSoloCartItem);
			await flush();

			const [cartButton] = cartButtons();
			expect(cartButtons()).toHaveLength(1);
			expect(String(cartButton.props.class).split(" ")).toContain(
				"registration-primary-action",
			);
			expect(
				allEls(mounted.root).some(
					(el) => el.tag === "header" && allEls(el).includes(cartButton),
				),
			).toBe(true);
			const row = allEls(mounted.root).find(
				(el) => el.props.role === "row" && textOf(el).includes("Junior Solo"),
			);
			if (!row) throw new Error("Expected the Junior Solo class row.");
			expect(textOf(row)).toContain("In cart");
			expect(allEls(row).some((el) => el.tag === "button")).toBe(false);
			(cartButton.props.onClick as () => void)();
			expect(navigated).toEqual([
				"/org/pafe/festival/spring-2026/register/cart",
			]);
		} finally {
			mounted.dispose();
		}
	});

	it("shows a confirmed waitlist as a static label even when the class is in the cart", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register");
		installRegistrationMocks();
		apiMocks.evaluateRegistrationEligibility = async (
			_slug: string,
			_festivalSlug: string,
			items: Array<{ id?: string; childId: string; festivalClassId: string }>,
		) => ({
			results: items.map((item) => ({
				lineItemId: item.id,
				childId: item.childId,
				festivalClassId: item.festivalClassId,
				isEligible: false,
				eligible: false,
				reasonCode: "ALREADY_REGISTERED",
			})),
		});
		apiMocks.listFestivalWaitlistEntries = async () => ({
			entries: [
				{
					id: "waitlist-entry-1",
					festivalClassId: "cls-1",
					childId: "child-1",
					status: "active",
					joinedAt: "2026-04-27T12:00:00.000Z",
				},
			],
		});
		const app = setupControllerWithWorkspace();
		const { mounted } = mountViewSignal(app, { view: "workspace" });
		const cart = app.parentRegistration.workspace("pafe", "spring-2026").cart;

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);
			const row = allEls(mounted.root).find(
				(el) => el.props.role === "row" && textOf(el).includes("Junior Solo"),
			);
			if (!row) throw new Error("Expected the Junior Solo class row.");
			expect(textOf(row)).toContain("Waitlist confirmed");
			expect(
				allEls(row).some((el) => el.tag === "button" || el.tag === "a"),
			).toBe(false);

			cart.addItem(juniorSoloCartItem);
			await flush();

			expect(cart.hasItem("child-1", "cls-1")).toBe(true);
			expect(findButtonByText(mounted.root, "View Cart")).toBeDefined();
			expect(textOf(row)).toContain("Waitlist confirmed");
			expect(textOf(row)).not.toContain("In cart");
			expect(
				allEls(row).some((el) => el.tag === "button" || el.tag === "a"),
			).toBe(false);
		} finally {
			mounted.dispose();
		}
	});
});

describe("Issue #505: registration draft preservation", () => {
	it("preserves unsaved class registration fields across tab switch visibilitychange, focus, and pageshow", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register/class/cls-1");
		const doc = stubDocument("visible");
		let sessionFetches = 0;
		installRegistrationMocks({
			onSessionFetch: () => {
				sessionFetches++;
			},
		});
		const app = setupControllerWithWorkspace();
		const { mounted } = mountViewSignal(app, {
			view: "class",
			classId: "cls-1",
		});

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);
			const fetchesBeforeSwitch = sessionFetches;

			setSelectValue(mounted.root, "registration-instrument", "inst-2");
			setSelectValue(mounted.root, "registration-accompanist", "acc-1");
			const unsavedPiece: PieceInputValues = {
				title: "Clair de Lune",
				composer: "Claude Debussy",
				movement: "III",
				durationMinutes: "4",
				durationSeconds: "30",
			};
			enterPieceInputs(mounted.root, unsavedPiece);

			doc.visibilityState = "hidden";
			doc.dispatchEvent(new Event("visibilitychange"));
			doc.visibilityState = "visible";
			doc.dispatchEvent(new Event("visibilitychange"));
			window.dispatchEvent(new Event("focus"));
			window.dispatchEvent(new Event("pageshow"));
			await flush();

			expect(mounted.boundaryErrors).toEqual([]);
			expect(sessionFetches).toBeGreaterThan(fetchesBeforeSwitch);
			expect(getFieldValue(mounted.root, "registration-instrument")).toBe(
				"inst-2",
			);
			expect(getFieldValue(mounted.root, "registration-accompanist")).toBe(
				"acc-1",
			);
			expectPieceInputs(mounted.root, unsavedPiece);
		} finally {
			mounted.dispose();
		}
	});

	it("preserves saved pieces, unsaved piece inputs, instrument, and accompanist across in-session navigation away and back", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register/class/cls-1");
		installRegistrationMocks();
		const app = setupControllerWithWorkspace();
		const { mounted, setActiveView } = mountViewSignal(app, {
			view: "class",
			classId: "cls-1",
		});

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);

			setSelectValue(mounted.root, "registration-instrument", "inst-2");
			setSelectValue(mounted.root, "registration-accompanist", "acc-1");

			enterPieceInputs(mounted.root, {
				title: "Minuet",
				composer: "Bach",
				movement: "I",
				durationMinutes: "2",
				durationSeconds: "15",
			});
			submitPieceForm(mounted.root);
			await flush();

			const unsavedPiece2: PieceInputValues = {
				title: "Nocturne",
				composer: "Chopin",
				movement: "Op. 9 No. 2",
				durationMinutes: "4",
				durationSeconds: "5",
			};
			enterPieceInputs(mounted.root, unsavedPiece2);

			setActiveView({ view: "workspace" });
			await flush();
			setActiveView({ view: "cart" });
			await flush();
			setActiveView({ view: "class", classId: "cls-1" });
			await flush();

			expect(mounted.boundaryErrors).toEqual([]);
			const renderedText = textOf(mounted.root);
			expect(renderedText).toContain("Minuet");
			expect(renderedText).toContain("Bach");
			expect(getFieldValue(mounted.root, "registration-instrument")).toBe(
				"inst-2",
			);
			expect(getFieldValue(mounted.root, "registration-accompanist")).toBe(
				"acc-1",
			);
			expectPieceInputs(mounted.root, unsavedPiece2);
		} finally {
			mounted.dispose();
		}
	});

	it("preserves birthdayDraft on workspace view when navigating to cart and back", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register");
		installRegistrationMocks({ hasCurrentValidAgeSnapshot: false });
		const app = setupControllerWithWorkspace();
		const { mounted, setActiveView } = mountViewSignal(app, {
			view: "workspace",
		});

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);

			const birthdayInput = allEls(mounted.root).find(
				(el) => el.tag === "input" && el.props.type === "date",
			);
			expect(birthdayInput).toBeDefined();
			(
				birthdayInput?.props.onInput as ((event: unknown) => void) | undefined
			)?.({
				currentTarget: { value: "2015-03-14" },
			});

			setActiveView({ view: "cart" });
			await flush();
			setActiveView({ view: "workspace" });
			await flush();

			expect(mounted.boundaryErrors).toEqual([]);
			const restoredInput = allEls(mounted.root).find(
				(el) => el.tag === "input" && el.props.type === "date",
			);
			expect(restoredInput).toBeDefined();
			expect(String(restoredInput?.props.value ?? "")).toBe("2015-03-14");
		} finally {
			mounted.dispose();
		}
	});

	it("clears unsaved piece inputs via explicit Clear button while keeping saved pieces intact across navigation", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register/class/cls-1");
		installRegistrationMocks();
		const app = setupControllerWithWorkspace();
		const { mounted, setActiveView } = mountViewSignal(app, {
			view: "class",
			classId: "cls-1",
		});

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);

			enterPieceInputs(mounted.root, {
				title: "Minuet",
				composer: "Bach",
				movement: "I",
				durationMinutes: "2",
				durationSeconds: "15",
			});
			submitPieceForm(mounted.root);
			await flush();

			enterPieceInputs(mounted.root, {
				title: "Arabesque",
				composer: "Debussy",
				movement: "No. 1",
				durationMinutes: "3",
				durationSeconds: "45",
			});

			const clearButton = findButtonByText(mounted.root, "Clear");
			expect(clearButton).toBeDefined();
			(clearButton?.props.onClick as (() => void) | undefined)?.();
			await flush();

			const emptyInputs: PieceInputValues = {
				title: "",
				composer: "",
				movement: "",
				durationMinutes: "",
				durationSeconds: "",
			};
			expectPieceInputs(mounted.root, emptyInputs);

			setActiveView({ view: "workspace" });
			await flush();
			setActiveView({ view: "class", classId: "cls-1" });
			await flush();

			expect(mounted.boundaryErrors).toEqual([]);
			expectPieceInputs(mounted.root, emptyInputs);
			expect(textOf(mounted.root)).toContain("Minuet");
		} finally {
			mounted.dispose();
		}
	});

	it("starts empty on a fresh browser restart / tab restore even when sessionStorage contains arbitrary data", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register/class/cls-1");
		installRegistrationMocks();

		globalThis.sessionStorage.setItem(
			"festival:registration-draft:pafe:spring-2026:cls-1",
			JSON.stringify({
				instrumentId: "inst-2",
				accompanistId: "acc-1",
				pieces: [
					{
						title: "Stale Saved Piece",
						composer: "Old Composer",
						movement: "I",
						durationSeconds: 120,
					},
				],
				draft: {
					title: "Stale Draft",
					composer: "Old Composer",
					movement: "II",
					durationMinutes: 5,
					durationSeconds: 10,
				},
			}),
		);
		globalThis.sessionStorage.setItem("restored-tab-state", "arbitrary-data");

		const freshApp = setupControllerWithWorkspace();
		const { mounted } = mountViewSignal(freshApp, {
			view: "class",
			classId: "cls-1",
		});

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);
			expect(getFieldValue(mounted.root, "registration-instrument")).toBe("");
			expect(getFieldValue(mounted.root, "registration-accompanist")).toBe("");
			expectPieceInputs(mounted.root, {
				title: "",
				composer: "",
				movement: "",
				durationMinutes: "",
				durationSeconds: "",
			});
			const savedCards = allEls(mounted.root).filter((el) =>
				String(el.props.class ?? "").includes("parent-piece-summary"),
			);
			expect(savedCards).toHaveLength(0);
		} finally {
			mounted.dispose();
		}
	});

	it("empties piece inputs when editing a saved piece and clicking Clear while keeping Piece 1 intact", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register/class/cls-1");
		installRegistrationMocks();
		const app = setupControllerWithWorkspace();
		const { mounted } = mountViewSignal(app, {
			view: "class",
			classId: "cls-1",
		});

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);

			const piece1: PieceInputValues = {
				title: "Minuet",
				composer: "Bach",
				movement: "I",
				durationMinutes: "2",
				durationSeconds: "15",
			};
			enterPieceInputs(mounted.root, piece1);
			submitPieceForm(mounted.root);
			await flush();

			const editButton = findButtonByText(mounted.root, "Edit piece 1");
			expect(editButton).toBeDefined();
			(editButton?.props.onClick as (() => void) | undefined)?.();
			await flush();

			expectPieceInputs(mounted.root, piece1);

			const clearButton = findButtonByText(mounted.root, "Clear");
			expect(clearButton).toBeDefined();
			(clearButton?.props.onClick as (() => void) | undefined)?.();
			await flush();

			expectPieceInputs(mounted.root, {
				title: "",
				composer: "",
				movement: "",
				durationMinutes: "",
				durationSeconds: "",
			});

			const savedCards = allEls(mounted.root).filter((el) =>
				String(el.props.class ?? "").includes("parent-piece-summary"),
			);
			expect(savedCards).toHaveLength(1);
			expect(textOf(savedCards[0])).toContain("Minuet");
			expect(textOf(savedCards[0])).toContain("Bach");
			expect(
				app.parentRegistration
					.workspace("pafe", "spring-2026")
					.classDraft({
						childId: "child-1",
						divisionId: "div-1",
						teacherId: "teacher-1",
						classId: "cls-1",
					})
					.pieces(),
			).toEqual([
				{
					title: "Minuet",
					composer: "Bach",
					movement: "I",
					catalogWorkId: undefined,
					durationSeconds: 135,
				},
			]);
		} finally {
			mounted.dispose();
		}
	});

	it("preserves shared-form waitlist fields across navigating away and returning for the same (childId, classId)", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register");
		installRegistrationMocks({ classAvailability: "waitlist" });
		const app = setupControllerWithWorkspace();
		const navigated: string[] = [];
		app.navigate = (path: string) => {
			navigated.push(path);
		};
		const { mounted, setActiveView } = mountViewSignal(app, {
			view: "workspace",
		});

		const findWaitlistForm = () =>
			allEls(mounted.root).find(
				(el) => el.props["data-testid"] === "shared-waitlist-form",
			);
		const findWaitlistInput = (
			card: DNode,
			type: "text" | "email" | "tel" | "checkbox",
		) =>
			allEls(card).find((el) => el.tag === "input" && el.props.type === type);

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);

			const joinWaitlistButton = findButtonByText(
				mounted.root,
				"Join Waitlist",
			);
			expect(joinWaitlistButton).toBeDefined();
			(joinWaitlistButton?.props.onClick as (() => void) | undefined)?.();
			expect(navigated).toEqual([
				"/org/pafe/festival/spring-2026/register/class/cls-1",
			]);

			setActiveView({ view: "class", classId: "cls-1" });
			await flush();

			const card = findWaitlistForm();
			expect(card).toBeDefined();
			if (!card) return;

			const elements = allEls(mounted.root);
			const capacityNotice = elements.findIndex(
				(el) => el.props["data-blocker-category"] === "capacity",
			);
			const accompanist = elements.findIndex(
				(el) => el.props.id === "registration-accompanist",
			);
			const repertoire = elements.findIndex(
				(el) => el.props.class === "parent-piece-editor",
			);
			expect(capacityNotice).toBeGreaterThanOrEqual(0);
			expect(accompanist).toBeGreaterThan(capacityNotice);
			expect(repertoire).toBeGreaterThan(accompanist);
			expect(elements.indexOf(card)).toBeGreaterThan(repertoire);
			expect(
				elements.some((el) => el.tag === "aside" && allEls(el).includes(card)),
			).toBe(false);

			const nameInput = findWaitlistInput(card, "text");
			const emailInput = findWaitlistInput(card, "email");
			const phoneInput = findWaitlistInput(card, "tel");
			const consentInput = findWaitlistInput(card, "checkbox");
			expect(nameInput).toBeDefined();
			expect(emailInput).toBeDefined();
			expect(phoneInput).toBeDefined();
			expect(consentInput).toBeDefined();

			(nameInput?.props.onInput as ((e: unknown) => void) | undefined)?.({
				currentTarget: { value: "Jane Guardian" },
			});
			(emailInput?.props.onInput as ((e: unknown) => void) | undefined)?.({
				currentTarget: { value: "jane@example.com" },
			});
			(phoneInput?.props.onInput as ((e: unknown) => void) | undefined)?.({
				currentTarget: { value: "555-867-5309" },
			});
			(consentInput?.props.onChange as ((e: unknown) => void) | undefined)?.({
				currentTarget: { checked: true },
			});
			await flush();

			setActiveView({ view: "cart" });
			await flush();
			expect(findWaitlistForm()).toBeUndefined();

			setActiveView({ view: "class", classId: "cls-1" });
			await flush();

			const reopenedCard = findWaitlistForm();
			expect(reopenedCard).toBeDefined();
			if (!reopenedCard) return;

			expect(
				String(findWaitlistInput(reopenedCard, "text")?.props.value ?? ""),
			).toBe("Jane Guardian");
			expect(
				String(findWaitlistInput(reopenedCard, "email")?.props.value ?? ""),
			).toBe("jane@example.com");
			expect(
				String(findWaitlistInput(reopenedCard, "tel")?.props.value ?? ""),
			).toBe("555-867-5309");
			expect(findWaitlistInput(reopenedCard, "checkbox")?.props.checked).toBe(
				true,
			);
			expect(mounted.boundaryErrors).toEqual([]);
		} finally {
			mounted.dispose();
		}
	});

	it("keeps waitlist errors inline and replaces the form with a status after joining", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register/class/cls-1");
		installRegistrationMocks({ classAvailability: "waitlist" });
		const app = setupControllerWithWorkspace();
		const navigated: string[] = [];
		app.navigate = (path: string) => {
			navigated.push(path);
		};
		const draft = app.parentRegistration
			.workspace("pafe", "spring-2026")
			.classDraft({
				childId: "child-1",
				divisionId: "div-1",
				teacherId: "teacher-1",
				classId: "cls-1",
			});
		draft.setInstrumentId("inst-1");
		draft.setPieces([
			{ title: "Minuet", composer: "Bach", durationSeconds: 135 },
		]);
		const errorMessage = "The waitlist request could not be accepted.";
		let submissions = 0;
		apiMocks.joinClassWaitlist = async () => {
			submissions++;
			if (submissions === 1) throw new Error(errorMessage);
			return {
				entry: {
					id: "waitlist-entry-1",
					festivalClassId: "cls-1",
					childId: "child-1",
					status: "active",
					joinedAt: "2026-04-27T12:00:00.000Z",
				},
			};
		};
		const { mounted } = mountViewSignal(app, {
			view: "class",
			classId: "cls-1",
		});
		const findByTestId = (testId: string) =>
			allEls(mounted.root).find((el) => el.props["data-testid"] === testId);

		try {
			await flush();
			const form = findByTestId("shared-waitlist-form");
			expect(form).toBeDefined();
			if (!form) return;
			const consent = allEls(form).find((el) => el.props.type === "checkbox");
			expect(consent).toBeDefined();
			(consent?.props.onChange as ((event: unknown) => void) | undefined)?.({
				currentTarget: { checked: true },
			});
			expect(findByTestId("shared-form-join-waitlist")?.props.disabled).toBe(
				false,
			);
			const submit = form.props.onSubmit as (event: {
				preventDefault: () => void;
			}) => void;
			submit({ preventDefault: () => undefined });
			await flush();

			expect(submissions).toBe(1);
			expect(findByTestId("shared-waitlist-form")).toBe(form);
			expect(textOf(allEls(form).find((el) => el.props.role === "alert"))).toBe(
				errorMessage,
			);
			expect(findByTestId("registration-waitlist-success")).toBeUndefined();
			const backButton = findButtonByText(mounted.root, "Back to classes");
			if (!backButton) throw new Error("Expected the Back to classes button.");
			const backButtonClasses = () => String(backButton.props.class).split(" ");
			expect(backButtonClasses()).toContain("secondary-button");
			expect(backButtonClasses()).not.toContain("registration-primary-action");
			expect(findButtonByText(mounted.root, "Edit piece 1")).toBeDefined();
			expect(findButtonByText(mounted.root, "Save piece")).toBeDefined();

			submit({ preventDefault: () => undefined });
			await flush();

			expect(submissions).toBe(2);
			expect(findByTestId("shared-waitlist-form")).toBeUndefined();
			const success = findByTestId("registration-waitlist-success");
			if (!success) throw new Error("Expected a waitlist confirmation.");
			expect(success.props.role).toBe("status");
			expect(textOf(success)).toContain("Waitlist registration successful");
			const elements = allEls(mounted.root);
			expect(
				elements.findIndex((el) => el.props.id === "registration-accompanist"),
			).toBeGreaterThan(elements.indexOf(success));
			expect(
				elements.some((el) => el.props["data-blocker-category"] === "capacity"),
			).toBe(false);
			const performanceDetails = elements.find(
				(el) =>
					el.tag === "fieldset" &&
					el.props.class === "parent-registration-controls",
			);
			if (!performanceDetails) {
				throw new Error("Expected the performance details fieldset.");
			}
			expect(performanceDetails.props.disabled).toBe(true);
			expect(
				findById(performanceDetails, "registration-instrument"),
			).toBeDefined();
			expect(
				findById(performanceDetails, "registration-accompanist"),
			).toBeDefined();
			const savedPiece = allEls(performanceDetails).find(
				(el) => el.tag === "article" && textOf(el).includes("Minuet"),
			);
			if (!savedPiece) throw new Error("Expected the saved Minuet piece card.");
			expect(textOf(savedPiece)).toContain("Bach");
			for (const label of ["Edit piece 1", "Add another piece", "Save piece"]) {
				expect(findButtonByText(performanceDetails, label)).toBeUndefined();
			}
			expect(backButtonClasses()).toContain("registration-primary-action");
			expect(backButtonClasses()).not.toContain("secondary-button");
			(backButton.props.onClick as () => void)();
			expect(navigated).toEqual(["/org/pafe/festival/spring-2026/register"]);
			expect(mounted.boundaryErrors).toEqual([]);
		} finally {
			mounted.dispose();
		}
	});

	it("preserves child-b birthdayDraft when switching performers while child-a age verification is pending", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register");
		installRegistrationMocks();

		let childAVerified = false;
		const verificationDeferred = Promise.withResolvers<{
			child: {
				id: string;
				displayName: string;
				hasCurrentValidAgeSnapshot: boolean;
			};
		}>();

		apiMocks.getCustomerChildren = async () => ({
			children: [
				{
					id: "child-a",
					displayName: "Alice",
					hasCurrentValidAgeSnapshot: childAVerified,
				},
				{
					id: "child-b",
					displayName: "Bob",
					hasCurrentValidAgeSnapshot: false,
				},
			],
		});
		apiMocks.refreshCustomerChildAgeSnapshot = () =>
			verificationDeferred.promise;

		const app = makeController({
			kind: "festival-register",
			slug: "pafe",
			festivalSlug: "spring-2026",
		});
		const workspace = app.parentRegistration.workspace("pafe", "spring-2026");
		const { mounted } = mountViewSignal(app, { view: "workspace" });

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);

			setSelectValue(mounted.root, "registration-child", "child-a");
			await flush();

			const dateInputA = allEls(mounted.root).find(
				(el) => el.tag === "input" && el.props.type === "date",
			);
			expect(dateInputA).toBeDefined();
			(dateInputA?.props.onInput as ((e: unknown) => void) | undefined)?.({
				currentTarget: { value: "2015-03-14" },
			});

			const confirmButton = findButtonByText(mounted.root, "Confirm Birthdate");
			expect(confirmButton).toBeDefined();
			const birthdateForm = allEls(mounted.root).find(
				(el) =>
					el.tag === "form" &&
					allEls(el).some(
						(child) => child.tag === "input" && child.props.type === "date",
					),
			);
			expect(birthdateForm).toBeDefined();
			(birthdateForm?.props.onSubmit as ((e: unknown) => void) | undefined)?.({
				preventDefault: () => undefined,
			});

			setSelectValue(mounted.root, "registration-child", "child-b");
			await flush();

			const dateInputB = allEls(mounted.root).find(
				(el) => el.tag === "input" && el.props.type === "date",
			);
			expect(dateInputB).toBeDefined();
			(dateInputB?.props.onInput as ((e: unknown) => void) | undefined)?.({
				currentTarget: { value: "2016-07-22" },
			});

			childAVerified = true;
			verificationDeferred.resolve({
				child: {
					id: "child-a",
					displayName: "Alice",
					hasCurrentValidAgeSnapshot: true,
				},
			});
			await flush();

			expect(mounted.boundaryErrors).toEqual([]);
			expect(workspace.birthdayDraft("child-b")).toBe("2016-07-22");
			const restoredInputB = allEls(mounted.root).find(
				(el) => el.tag === "input" && el.props.type === "date",
			);
			expect(restoredInputB).toBeDefined();
			expect(String(restoredInputB?.props.value ?? "")).toBe("2016-07-22");
			expect(workspace.birthdayDraft("child-a")).toBe("");
		} finally {
			mounted.dispose();
		}
	});

	it("preserves class A registration draft when switching from class A waitlist to class B waitlist in workspace", async () => {
		installBrowserStubs("/org/pafe/festival/spring-2026/register/class/cls-1");
		installRegistrationMocks();

		let classesAreWaitlist = false;
		apiMocks.listRegistrationEligibleClasses = async () => ({
			classes: [
				{
					id: "cls-1",
					displayName: "Junior Solo",
					divisionId: "div-1",
					classSubtypeId: "sub-1",
					minimumAge: 6,
					maximumAge: 18,
					price: "45.00",
					maximumPerformancePieces: 2,
					performanceMinutes: 15,
					capacity: 5,
					placedCount: classesAreWaitlist ? 5 : 1,
					availability: classesAreWaitlist ? "waitlist" : "available",
					isRegistrationOpen: true,
				},
				{
					id: "cls-2",
					displayName: "Senior Solo",
					divisionId: "div-1",
					classSubtypeId: "sub-2",
					minimumAge: 6,
					maximumAge: 18,
					price: "55.00",
					maximumPerformancePieces: 2,
					performanceMinutes: 20,
					capacity: 5,
					placedCount: classesAreWaitlist ? 5 : 1,
					availability: classesAreWaitlist ? "waitlist" : "available",
					isRegistrationOpen: true,
				},
			],
		});
		apiMocks.evaluateRegistrationEligibility = async (
			_slug: string,
			_festivalSlug: string,
			items: Array<{ id?: string; childId: string; festivalClassId: string }>,
		) => ({
			results: items.map((item) => ({
				lineItemId: item.id,
				childId: item.childId,
				festivalClassId: item.festivalClassId,
				isEligible: !classesAreWaitlist,
				eligible: !classesAreWaitlist,
				reasonCode: classesAreWaitlist ? "SOLD_OUT" : "AVAILABLE",
				availability: classesAreWaitlist ? "waitlist" : "available",
				capacity: 5,
				placedCount: classesAreWaitlist ? 5 : 1,
			})),
		});

		const app = setupControllerWithWorkspace();
		const { mounted, setActiveView } = mountViewSignal(app, {
			view: "class",
			classId: "cls-1",
		});

		const findClassRow = (className: string) =>
			allEls(mounted.root).find(
				(el) => el.props.role === "row" && textOf(el).includes(className),
			);

		try {
			await flush();
			expect(mounted.boundaryErrors).toEqual([]);

			setSelectValue(mounted.root, "registration-instrument", "inst-2");
			setSelectValue(mounted.root, "registration-accompanist", "acc-1");

			enterPieceInputs(mounted.root, {
				title: "Minuet",
				composer: "Bach",
				movement: "I",
				durationMinutes: "2",
				durationSeconds: "15",
			});
			submitPieceForm(mounted.root);
			await flush();

			const unsavedPiece2: PieceInputValues = {
				title: "Nocturne",
				composer: "Chopin",
				movement: "Op. 9 No. 2",
				durationMinutes: "4",
				durationSeconds: "5",
			};
			enterPieceInputs(mounted.root, unsavedPiece2);

			classesAreWaitlist = true;
			setActiveView({ view: "workspace" });
			await flush();

			const row1 = findClassRow("Junior Solo");
			expect(row1).toBeDefined();
			const joinWaitlist1 = row1
				? findButtonByText(row1, "Join Waitlist")
				: undefined;
			expect(joinWaitlist1).toBeDefined();
			(joinWaitlist1?.props.onClick as (() => void) | undefined)?.();
			await flush();

			const row2 = findClassRow("Senior Solo");
			expect(row2).toBeDefined();
			const joinWaitlist2 = row2
				? findButtonByText(row2, "Join Waitlist")
				: undefined;
			expect(joinWaitlist2).toBeDefined();
			(joinWaitlist2?.props.onClick as (() => void) | undefined)?.();
			await flush();

			setActiveView({ view: "class", classId: "cls-1" });
			await flush();

			expect(mounted.boundaryErrors).toEqual([]);
			const renderedText = textOf(mounted.root);
			expect(renderedText).toContain("Minuet");
			expect(renderedText).toContain("Bach");
			expect(getFieldValue(mounted.root, "registration-instrument")).toBe(
				"inst-2",
			);
			expect(getFieldValue(mounted.root, "registration-accompanist")).toBe(
				"acc-1",
			);
			expectPieceInputs(mounted.root, unsavedPiece2);
		} finally {
			mounted.dispose();
		}
	});
});
