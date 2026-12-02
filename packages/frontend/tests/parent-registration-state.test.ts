import { describe, expect, it } from "bun:test";
import { createParentRegistrationState } from "../src/lib/parent-registration-state.js";

const entry = {
	childId: "child-1",
	childName: "Emma",
	divisionId: "piano",
	divisionName: "Piano",
	teacherId: "teacher-1",
	teacherName: "Teacher",
	classId: "solo",
	className: "Solo",
	priceCents: 4500,
	pieces: [{ title: "Minuet", composer: "Bach", durationSeconds: 90 }],
};

describe("parent registration navigation state", () => {
	it("treats valid organization slugs that match object properties as independent scopes", () => {
		const state = createParentRegistrationState();
		expect(state.activeFestival("constructor")).toBeNull();
		expect(state.activeFestival("toString")).toBeNull();
		state.setActiveFestival("constructor", "spring");
		expect(state.activeFestival("constructor")).toBe("spring");
		expect(state.activeFestival("toString")).toBeNull();
	});
	it("retains completed entries and selections when the same workspace is revisited", () => {
		const state = createParentRegistrationState();
		state.setActiveFestival("pafe", "spring");
		const workspace = state.workspace("pafe", "spring");
		workspace.setChildId("child-1");
		workspace.setDivisionId("piano");
		workspace.setTeacherId("teacher-1");
		workspace.cart.addItem(entry);
		const revisited = state.workspace("pafe", "spring");
		expect(revisited).toBe(workspace);
		expect(revisited.childId()).toBe("child-1");
		expect(revisited.divisionId()).toBe("piano");
		expect(revisited.teacherId()).toBe("teacher-1");
		expect(revisited.cart.itemCount()).toBe(1);
		expect(state.activeFestival("pafe")).toBe("spring");
	});

	it("isolates organizations and festivals and does not persist across application instances", () => {
		const state = createParentRegistrationState();
		state.workspace("pafe", "spring").cart.addItem(entry);
		expect(state.workspace("pafe", "autumn").cart.itemCount()).toBe(0);
		expect(state.workspace("other", "spring").cart.itemCount()).toBe(0);
		expect(
			createParentRegistrationState()
				.workspace("pafe", "spring")
				.cart.itemCount(),
		).toBe(0);
	});

	it("preserves a known session while clearing private selections on account change or logout", () => {
		const state = createParentRegistrationState();
		state.bindSession("pafe", "csrf-1");
		const workspace = state.workspace("pafe", "spring");
		workspace.cart.addItem(entry);
		workspace.setChildId("child-1");
		state.bindSession("pafe", "csrf-1");
		expect(workspace.cart.itemCount()).toBe(1);
		state.workspace("other", "spring").cart.addItem(entry);
		state.bindSession("pafe", "csrf-2");
		expect(workspace.cart.itemCount()).toBe(0);
		expect(workspace.childId()).toBe("");
		expect(state.workspace("other", "spring").cart.itemCount()).toBe(1);
		workspace.cart.addItem(entry);
		state.clear("pafe");
		expect(workspace.cart.itemCount()).toBe(0);
		expect(state.workspace("other", "spring").cart.itemCount()).toBe(1);
	});

	it("persists checkout idempotency key in sessionStorage under festival-cart-checkout:slug:festivalSlug", () => {
		const store = new Map<string, string>();
		const mockStorage: Storage = {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => {
				store.set(key, String(value));
			},
			removeItem: (key: string) => {
				store.delete(key);
			},
			clear: () => {
				store.clear();
			},
			key: (index: number) => Array.from(store.keys())[index] ?? null,
			get length() {
				return store.size;
			},
		};
		const originalSessionStorage = globalThis.sessionStorage;
		// @ts-expect-error test mock
		globalThis.sessionStorage = mockStorage;

		try {
			const state1 = createParentRegistrationState();
			const workspace1 = state1.workspace("pafe", "spring");
			workspace1.cart.addItem(entry);

			const key1 = workspace1.cart.getCheckoutIdempotencyKey();
			expect(key1).toBeDefined();

			const storageKey = "festival-cart-checkout:pafe:spring";
			const raw = mockStorage.getItem(storageKey);
			expect(raw).not.toBeNull();
			const parsed = JSON.parse(raw ?? "{}");
			expect(parsed.idempotencyKey).toBe(key1);

			// Simulate page reload or revisiting cart / navigating back from Shopify
			const state2 = createParentRegistrationState();
			const workspace2 = state2.workspace("pafe", "spring");
			workspace2.cart.addItem(entry);

			const key2 = workspace2.cart.getCheckoutIdempotencyKey();
			expect(key2).toBe(key1);

			// Complete checkout clears the key from sessionStorage
			const submission = workspace2.cart.beginCheckout();
			workspace2.cart.completeCheckout(submission);
			expect(mockStorage.getItem(storageKey)).toBeNull();
		} finally {
			// @ts-expect-error restore
			globalThis.sessionStorage = originalSessionStorage;
		}
	});

	it("preserves classDraft fields across workspace revisits and isolates by scope, organization, and festival", () => {
		const state = createParentRegistrationState();
		const scope = {
			childId: "child-1",
			divisionId: "piano",
			teacherId: "teacher-1",
			classId: "solo",
		};
		const savedPieces = [
			{
				title: "Minuet",
				composer: "Bach",
				movement: "I",
				durationSeconds: 135,
			},
		];
		const inProgressPiece = {
			title: "Nocturne",
			composer: "Chopin",
			movement: "Op. 9 No. 2",
			durationMinutes: 4,
			durationSeconds: 5,
		};

		const draft = state.workspace("pafe", "spring").classDraft(scope);
		draft.setInstrumentId("inst-2");
		draft.setAccompanistId("acc-1");
		draft.setPieces(savedPieces);
		draft.setPieceDraft(inProgressPiece);
		draft.setActivePieceIndex(1);

		const revisited = state.workspace("pafe", "spring").classDraft(scope);
		expect(revisited).toBe(draft);
		expect(revisited.instrumentId()).toBe("inst-2");
		expect(revisited.accompanistId()).toBe("acc-1");
		expect(revisited.pieces()).toEqual(savedPieces);
		expect(revisited.pieceDraft()).toEqual(inProgressPiece);
		expect(revisited.activePieceIndex()).toBe(1);

		const isolatedScopes = [
			{ ...scope, childId: "child-2" },
			{ ...scope, divisionId: "strings" },
			{ ...scope, teacherId: "teacher-2" },
			{ ...scope, classId: "duet" },
		];
		for (const otherScope of isolatedScopes) {
			const isolated = state.workspace("pafe", "spring").classDraft(otherScope);
			expect(isolated.instrumentId()).toBe("");
			expect(isolated.accompanistId()).toBe("");
			expect(isolated.pieces()).toEqual([]);
			expect(isolated.pieceDraft()).toBeNull();
			expect(isolated.activePieceIndex()).toBeUndefined();
		}

		for (const otherWorkspace of [
			state.workspace("pafe", "autumn"),
			state.workspace("other", "spring"),
		]) {
			const isolated = otherWorkspace.classDraft(scope);
			expect(isolated.instrumentId()).toBe("");
			expect(isolated.accompanistId()).toBe("");
			expect(isolated.pieces()).toEqual([]);
			expect(isolated.pieceDraft()).toBeNull();
			expect(isolated.activePieceIndex()).toBeUndefined();
		}
	});

	it("preserves birthdayDraft per childId and waitlistDraft per (childId, classId) and clears waitlistDraft on null", () => {
		const state = createParentRegistrationState();
		const workspace = state.workspace("pafe", "spring");

		workspace.setBirthdayDraft("child-1", "2015-03-14");
		workspace.setBirthdayDraft("child-2", "2017-08-22");
		workspace.setWaitlistDraft("child-1", "cls-1", {
			name: "Alice Parent",
			email: "alice@example.com",
			phone: "555-0101",
			consent: true,
		});
		workspace.setWaitlistDraft("child-1", "cls-2", {
			name: "Alice Second",
			email: "alice2@example.com",
			phone: "555-0102",
			consent: false,
		});
		workspace.setWaitlistDraft("child-2", "cls-1", {
			name: "Bob Parent",
			email: "bob@example.com",
			phone: "555-0200",
			consent: true,
		});

		const revisited = state.workspace("pafe", "spring");
		expect(revisited.birthdayDraft("child-1")).toBe("2015-03-14");
		expect(revisited.birthdayDraft("child-2")).toBe("2017-08-22");
		expect(revisited.birthdayDraft("child-3")).toBe("");
		expect(revisited.waitlistDraft("child-1", "cls-1")).toEqual({
			name: "Alice Parent",
			email: "alice@example.com",
			phone: "555-0101",
			consent: true,
		});
		expect(revisited.waitlistDraft("child-1", "cls-2")).toEqual({
			name: "Alice Second",
			email: "alice2@example.com",
			phone: "555-0102",
			consent: false,
		});
		expect(revisited.waitlistDraft("child-2", "cls-1")).toEqual({
			name: "Bob Parent",
			email: "bob@example.com",
			phone: "555-0200",
			consent: true,
		});
		expect(revisited.waitlistDraft("child-3", "cls-1")).toBeNull();

		revisited.setWaitlistDraft("child-1", "cls-1", null);
		expect(revisited.waitlistDraft("child-1", "cls-1")).toBeNull();
		expect(revisited.waitlistDraft("child-1", "cls-2")).not.toBeNull();
		expect(revisited.waitlistDraft("child-2", "cls-1")).not.toBeNull();
	});

	it("clears classDraft, birthdayDraft, and waitlistDraft on clear(slug) and bindSession token change without affecting other organizations", () => {
		const state = createParentRegistrationState();
		const scope = {
			childId: "child-1",
			divisionId: "piano",
			teacherId: "teacher-1",
			classId: "solo",
		};
		const populateDrafts = (slug: string) => {
			const ws = state.workspace(slug, "spring");
			const cd = ws.classDraft(scope);
			cd.setInstrumentId("inst-2");
			cd.setAccompanistId("acc-1");
			cd.setPieces([
				{ title: "Minuet", composer: "Bach", durationSeconds: 90 },
			]);
			cd.setPieceDraft({
				title: "Nocturne",
				composer: "Chopin",
				movement: "Op. 9",
				durationMinutes: 4,
				durationSeconds: 10,
			});
			cd.setActivePieceIndex(1);
			ws.setBirthdayDraft("child-1", "2015-03-14");
			ws.setWaitlistDraft("child-1", "solo", {
				name: "Parent",
				email: "parent@example.com",
				phone: "555-0100",
				consent: true,
			});
			return ws;
		};

		state.bindSession("pafe", "csrf-1");
		const pafeWs = populateDrafts("pafe");
		const otherWs = populateDrafts("other");

		// Rebinding with the same CSRF token preserves drafts
		state.bindSession("pafe", "csrf-1");
		expect(pafeWs.classDraft(scope).instrumentId()).toBe("inst-2");
		expect(pafeWs.birthdayDraft("child-1")).toBe("2015-03-14");
		expect(pafeWs.waitlistDraft("child-1", "solo")).not.toBeNull();

		// Rotating CSRF token clears target org drafts while preserving other orgs
		state.bindSession("pafe", "csrf-2");
		const pafeClassAfterBind = pafeWs.classDraft(scope);
		expect(pafeClassAfterBind.instrumentId()).toBe("");
		expect(pafeClassAfterBind.accompanistId()).toBe("");
		expect(pafeClassAfterBind.pieces()).toEqual([]);
		expect(pafeClassAfterBind.pieceDraft()).toBeNull();
		expect(pafeClassAfterBind.activePieceIndex()).toBeUndefined();
		expect(pafeWs.birthdayDraft("child-1")).toBe("");
		expect(pafeWs.waitlistDraft("child-1", "solo")).toBeNull();

		expect(otherWs.classDraft(scope).instrumentId()).toBe("inst-2");
		expect(otherWs.birthdayDraft("child-1")).toBe("2015-03-14");
		expect(otherWs.waitlistDraft("child-1", "solo")).not.toBeNull();

		// Explicit clear(slug) clears target org drafts while preserving other orgs
		populateDrafts("pafe");
		state.clear("pafe");
		const pafeClassAfterClear = pafeWs.classDraft(scope);
		expect(pafeClassAfterClear.instrumentId()).toBe("");
		expect(pafeClassAfterClear.accompanistId()).toBe("");
		expect(pafeClassAfterClear.pieces()).toEqual([]);
		expect(pafeClassAfterClear.pieceDraft()).toBeNull();
		expect(pafeClassAfterClear.activePieceIndex()).toBeUndefined();
		expect(pafeWs.birthdayDraft("child-1")).toBe("");
		expect(pafeWs.waitlistDraft("child-1", "solo")).toBeNull();

		expect(otherWs.classDraft(scope).instrumentId()).toBe("inst-2");
		expect(otherWs.birthdayDraft("child-1")).toBe("2015-03-14");
		expect(otherWs.waitlistDraft("child-1", "solo")).not.toBeNull();

		// Fresh instance starts empty
		const freshWs = createParentRegistrationState().workspace(
			"other",
			"spring",
		);
		const freshClass = freshWs.classDraft(scope);
		expect(freshClass.instrumentId()).toBe("");
		expect(freshClass.accompanistId()).toBe("");
		expect(freshClass.pieces()).toEqual([]);
		expect(freshClass.pieceDraft()).toBeNull();
		expect(freshClass.activePieceIndex()).toBeUndefined();
		expect(freshWs.birthdayDraft("child-1")).toBe("");
		expect(freshWs.waitlistDraft("child-1", "solo")).toBeNull();
	});
});
