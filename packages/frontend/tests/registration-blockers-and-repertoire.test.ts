import { afterEach, describe, expect, it } from "bun:test";
import type { CanonicalWork, RepertoirePiece } from "@festival/common";
import { createComponent } from "solid-js";
import {
	type CollectRegistrationBlockersInput,
	collectRegistrationBlockers,
	formatPrerequisiteBlockerMessage,
} from "../src/domains/registration/registrationBlockers.js";
import type { RepertoirePieceDraft } from "../src/pages/festivalRegistrationHelpers.js";
import {
	allEls,
	apiMocks,
	type DNode,
	dom,
	installBrowserStubs,
	mountInBoundary,
	resetHarness,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const FestivalPieceEditor = await dom(
	"components/FestivalPieceEditor.tsx",
	"FestivalPieceEditor",
);
const ConcertoTitleField = await dom(
	"components/ConcertoTitleField.tsx",
	"ConcertoTitleField",
);

afterEach(() => {
	resetHarness();
});

function findByTestId(root: DNode, testId: string): DNode | undefined {
	return allEls(root).find((el) => el.props["data-testid"] === testId);
}

function findById(root: DNode, id: string): DNode | undefined {
	return allEls(root).find((el) => el.props.id === id);
}

function findButton(root: DNode, label: string): DNode | undefined {
	return allEls(root).find(
		(el) => el.tag === "button" && textOf(el).trim() === label,
	);
}

function fireInput(node: DNode, value: string): void {
	const onInput = node.props.onInput as
		| ((event: { currentTarget: { value: string } }) => void)
		| undefined;
	if (!onInput) throw new Error(`Missing onInput on <${node.tag}>`);
	onInput({ currentTarget: { value } });
}

function fireClick(node: DNode): void {
	const onClick = node.props.onClick as (() => void) | undefined;
	if (!onClick) throw new Error(`Missing onClick on <${node.tag}>`);
	onClick();
}

describe("collectRegistrationBlockers", () => {
	it("returns all applicable blockers simultaneously across every category", () => {
		const blockers = collectRegistrationBlockers({
			view: "class",
			hasPendingCheckout: true,
			childId: "child-1",
			hasValidAgeSnapshot: false,
			divisionId: "",
			teacherId: "",
			instrumentsRequired: true,
			instrumentValid: false,
			pieces: [],
			pieceDirty: true,
			pieceDraft: {
				title: "   ",
				composer: "",
				movement: "",
				durationMinutes: 0,
				durationSeconds: 0,
			},
			isSelectedClassInCart: true,
			isSelectedClassPurchased: true,
			selectedClassName: "Piano Concerto",
			selectedClassEligibility: {
				eligible: false,
				reasonCode: "MISSING_PREREQUISITE",
				missingPrerequisite: {
					requiredSubtypeId: "sub-solo",
					requiredSubtypeName: "Solo",
					matchingClassIds: ["cls-solo-1", "cls-solo-2"],
					matchingClassNames: ["Solo Piano A", "Solo Piano B"],
				},
			},
			isSelectedClassWaitlist: true,
			isSelectedClassOpen: false,
			eligibilityLoading: true,
			eligibilityError: "Eligibility check timed out.",
		});

		const ids = blockers.map((b) => b.id);
		expect(ids).toEqual([
			"pending-checkout",
			"age-snapshot-invalid",
			"selection-division",
			"selection-teacher",
			"instrument-missing",
			"repertoire-missing",
			"repertoire-dirty",
			"duplicate-in-cart",
			"duplicate-registered",
			"prerequisite-missing",
			"capacity-sold-out",
			"window-closed",
			"eligibility-loading",
			"eligibility-error",
		]);

		const prereq = blockers.find((b) => b.id === "prerequisite-missing");
		expect(prereq?.message).toContain("Piano Concerto requires Solo");
		expect(prereq?.message).toContain("Solo Piano A or Solo Piano B");

		const eligErr = blockers.find((b) => b.id === "eligibility-error");
		expect(eligErr?.action).toBe("retry_eligibility");
		expect(eligErr?.message).toBe("Eligibility check timed out.");
	});

	it("reports organizer guidance when a prerequisite has no matching catalog classes", () => {
		const msg = formatPrerequisiteBlockerMessage(
			{
				requiredSubtypeId: "sub-solo",
				requiredSubtypeName: "Solo Recital",
				matchingClassIds: [],
				matchingClassNames: [],
			},
			"Concerto Finals",
		);
		expect(msg).toContain("Concerto Finals requires Solo Recital");
		expect(msg).toContain(
			"no matching class is available in this festival catalog. Please contact the festival organizer for assistance.",
		);
	});

	it("reports selection-child when childId is missing and repertoire validation/policy blockers", () => {
		const invalidPiece: RepertoirePiece = {
			title: "A",
			composer: "",
			movement: "",
			durationSeconds: 0,
		};
		const blockers = collectRegistrationBlockers({
			view: "class",
			childId: "",
			divisionId: "div-1",
			teacherId: "teacher-1",
			pieces: [
				invalidPiece,
				{
					...invalidPiece,
					title: "Valid Title",
					composer: "Bach",
					durationSeconds: 600,
				},
			],
			maxPieces: 1,
			performanceMinutes: 5,
			selectedClassEligibility: {
				eligible: false,
				reasonCode: "ALREADY_REGISTERED",
			},
		});

		const ids = blockers.map((b) => b.id);
		expect(ids).toContain("selection-child");
		expect(ids).not.toContain("age-snapshot-invalid");
		expect(ids).toContain("repertoire-invalid-composer");
		expect(ids).toContain("repertoire-invalid-duration");
		expect(ids).toContain("repertoire-policy");
		expect(ids).toContain("duplicate-registered");
	});

	it("reports SOLD_OUT and REGISTRATION_CLOSED reason codes and skips duplicate-registered during offer completion", () => {
		const closedAndFull = collectRegistrationBlockers({
			view: "class",
			childId: "child-1",
			divisionId: "div-1",
			teacherId: "teacher-1",
			pieces: [
				{ title: "Sonata in C", composer: "Mozart", durationSeconds: 240 },
			],
			selectedClassEligibility: {
				eligible: false,
				reasonCode: "SOLD_OUT",
			},
			isSelectedClassOpen: false,
		});
		expect(closedAndFull.map((b) => b.id)).toEqual([
			"capacity-sold-out",
			"window-closed",
		]);

		const offerCompletion = collectRegistrationBlockers({
			view: "class",
			childId: "child-1",
			divisionId: "div-1",
			teacherId: "teacher-1",
			pieces: [
				{ title: "Sonata in C", composer: "Mozart", durationSeconds: 240 },
			],
			isSelectedClassPurchased: true,
			isOfferCompletion: true,
			selectedClassEligibility: {
				eligible: false,
				reasonCode: "SOLD_OUT",
			},
		});
		expect(offerCompletion).toEqual([]);
	});

	it("dynamically clears blockers one by one as each condition is fixed", () => {
		const validPiece: RepertoirePiece = {
			title: "Nocturne Op. 9 No. 2",
			composer: "Chopin",
			durationSeconds: 270,
		};
		let state: CollectRegistrationBlockersInput = {
			view: "class",
			hasActiveCartCheckoutSubmission: true,
			childId: "",
			hasValidAgeSnapshot: false,
			divisionId: "",
			teacherId: "",
			instrumentsRequired: true,
			instrumentValid: false,
			pieces: [],
			pieceDirty: true,
			isSelectedClassInCart: true,
			selectedClassEligibility: {
				eligible: false,
				reasonCode: "REGISTRATION_CLOSED",
			},
			capacityChanged: true,
			eligibilityLoading: true,
			eligibilityError: "Network error",
		};

		const ids = () => collectRegistrationBlockers(state).map((b) => b.id);
		expect(ids()).toContain("pending-checkout");
		expect(ids()).toContain("selection-child");

		// 1. Clear pending checkout
		state = { ...state, hasActiveCartCheckoutSubmission: false };
		expect(ids()).not.toContain("pending-checkout");

		// 2. Select performer -> selection-child clears, age-snapshot-invalid surfaces
		state = { ...state, childId: "child-1" };
		expect(ids()).not.toContain("selection-child");
		expect(ids()).toContain("age-snapshot-invalid");

		// 3. Verify age snapshot
		state = { ...state, hasValidAgeSnapshot: true };
		expect(ids()).not.toContain("age-snapshot-invalid");

		// 4. Select division & teacher
		state = { ...state, divisionId: "div-1", teacherId: "teacher-1" };
		expect(ids()).not.toContain("selection-division");
		expect(ids()).not.toContain("selection-teacher");

		// 5. Select instrument
		state = { ...state, instrumentValid: true };
		expect(ids()).not.toContain("instrument-missing");

		// 6. Save valid repertoire piece and clear dirty flag
		state = { ...state, pieces: [validPiece], pieceDirty: false };
		expect(ids()).not.toContain("repertoire-missing");
		expect(ids()).not.toContain("repertoire-dirty");

		// 7. Resolve duplicate, capacity, window, eligibility loading/error
		state = { ...state, isSelectedClassInCart: false };
		expect(ids()).not.toContain("duplicate-in-cart");

		state = {
			...state,
			capacityChanged: false,
			selectedClassEligibility: { eligible: true },
		};
		expect(ids()).not.toContain("capacity-sold-out");
		expect(ids()).not.toContain("window-closed");

		state = { ...state, eligibilityLoading: false, eligibilityError: null };
		expect(ids()).toEqual([]);
	});

	it("collects workspace-level prerequisite, closed window, and sold-out blockers", () => {
		const blockers = collectRegistrationBlockers({
			view: "workspace",
			childId: "child-1",
			divisionId: "div-1",
			teacherId: "teacher-1",
			workspaceClasses: [
				{
					classId: "c1",
					className: "Concerto",
					info: {
						eligible: false,
						reasonCode: "MISSING_PREREQUISITE",
						missingPrerequisite: {
							requiredSubtypeId: "sub-1",
							requiredSubtypeName: "Solo",
							matchingClassIds: ["c-solo"],
							matchingClassNames: ["Solo Division"],
						},
					},
				},
				{
					classId: "c2",
					className: "Duets",
					isRegistrationOpen: false,
				},
				{
					classId: "c3",
					className: "Strings",
					info: { eligible: false, reasonCode: "SOLD_OUT" },
				},
			],
		});

		expect(blockers.map((b) => b.id)).toEqual([
			"prerequisite-c1",
			"window-closed-c2",
			"capacity-sold-out-c3",
		]);
	});
});

describe("FestivalPieceEditor and ConcertoTitleField catalog-link unlinking", () => {
	const linkedWork: CanonicalWork = {
		id: "work-mozart-21",
		title: "Piano Concerto No. 21 in C Major",
		composerName: "Wolfgang Amadeus Mozart",
		movement: "I. Allegro maestoso",
	} as CanonicalWork;

	const linkedDraft: RepertoirePieceDraft = {
		title: linkedWork.title,
		composer: linkedWork.composerName ?? "Mozart",
		movement: "I. Allegro maestoso",
		durationMinutes: 6,
		durationSeconds: 0,
		catalogWorkId: linkedWork.id,
	};

	it("unlinks catalogWorkId when editing title while preserving parent text", () => {
		installBrowserStubs("/org/pafe/festival/spring/register");
		apiMocks.searchPublicConcertoCatalog = async () => ({ works: [] });

		const draftHistory: Array<RepertoirePieceDraft | null> = [];
		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(FestivalPieceEditor, {
				pieces: [],
				onChange: () => undefined,
				maxPieces: 2,
				performanceMinutes: 10,
				catalogScope: { organizationSlug: "pafe", festivalSlug: "spring" },
				draft: { ...linkedDraft },
				activeIndex: 0,
				onDraftChange: (d: RepertoirePieceDraft | null) => {
					draftHistory.push(d);
				},
			}),
		);

		try {
			expect(boundaryErrors).toEqual([]);
			const statusBadge = findByTestId(root, "repertoire-catalog-status");
			expect(statusBadge).toBeDefined();
			expect(textOf(statusBadge as DNode)).toBe("Catalog linked");

			const titleInput = findById(root, "registration-piece-title");
			expect(titleInput).toBeDefined();
			fireInput(
				titleInput as DNode,
				"Piano Concerto No. 21 in C Major (Custom Cadenza)",
			);

			const latest = draftHistory[draftHistory.length - 1];
			expect(latest?.catalogWorkId).toBeUndefined();
			expect(latest?.title).toBe(
				"Piano Concerto No. 21 in C Major (Custom Cadenza)",
			);
			expect(latest?.composer).toBe("Wolfgang Amadeus Mozart");
			expect(
				textOf(findByTestId(root, "repertoire-catalog-status") as DNode),
			).toBe("Manual entry");
		} finally {
			dispose();
		}
	});

	it("unlinks catalogWorkId when editing composer while preserving parent text", () => {
		installBrowserStubs("/org/pafe/festival/spring/register");
		apiMocks.searchPublicConcertoCatalog = async () => ({ works: [] });

		const draftHistory: Array<RepertoirePieceDraft | null> = [];
		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(FestivalPieceEditor, {
				pieces: [],
				onChange: () => undefined,
				maxPieces: 2,
				performanceMinutes: 10,
				catalogScope: { organizationSlug: "pafe", festivalSlug: "spring" },
				draft: { ...linkedDraft },
				activeIndex: 0,
				onDraftChange: (d: RepertoirePieceDraft | null) => {
					draftHistory.push(d);
				},
			}),
		);

		try {
			expect(boundaryErrors).toEqual([]);
			expect(
				textOf(findByTestId(root, "repertoire-catalog-status") as DNode),
			).toBe("Catalog linked");

			const composerInput = findById(root, "registration-piece-composer");
			expect(composerInput).toBeDefined();
			fireInput(composerInput as DNode, "W. A. Mozart (arr. Custom)");

			const latest = draftHistory[draftHistory.length - 1];
			expect(latest?.catalogWorkId).toBeUndefined();
			expect(latest?.title).toBe(linkedWork.title);
			expect(latest?.composer).toBe("W. A. Mozart (arr. Custom)");
			expect(
				textOf(findByTestId(root, "repertoire-catalog-status") as DNode),
			).toBe("Manual entry");
		} finally {
			dispose();
		}
	});

	it("keeps manual entry available in ConcertoTitleField and triggers onManual", () => {
		installBrowserStubs("/org/pafe/festival/spring/register");
		apiMocks.searchPublicConcertoCatalog = async () => ({ works: [] });

		let manualCalls = 0;
		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(ConcertoTitleField, {
				id: "concerto-title",
				organizationSlug: "pafe",
				festivalSlug: "spring",
				title: "My Original Piece",
				catalogWorkId: "work-1",
				onTitleInput: () => undefined,
				onSelect: () => undefined,
				onManual: () => {
					manualCalls += 1;
				},
			}),
		);

		try {
			expect(boundaryErrors).toEqual([]);
			const inputNode = findById(root, "concerto-title");
			expect(inputNode).toBeDefined();
			(inputNode as unknown as { focus: () => void }).focus = () => undefined;

			const manualBtn = findButton(root, "Enter my own piece");
			expect(manualBtn).toBeDefined();
			fireClick(manualBtn as DNode);

			expect(manualCalls).toBe(1);
			expect(findButton(root, "Search catalog")).toBeDefined();
		} finally {
			dispose();
		}
	});
});
