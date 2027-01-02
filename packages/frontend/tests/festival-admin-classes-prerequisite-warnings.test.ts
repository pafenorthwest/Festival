import { afterEach, describe, expect, it } from "bun:test";
import {
	evaluateCatalogPrerequisiteWarnings,
	type FestivalClassConfigurationDto,
	type FestivalSummary,
	type OrganizationDivision,
	type RegistrationCatalogValue,
} from "@festival/common";
import { createComponent, createSignal } from "solid-js";
import {
	allEls,
	apiMocks,
	type DNode,
	dom,
	fakeUser,
	installBrowserStubs,
	makeController,
	mountInBoundary,
	resetHarness,
	sampleFestival,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const FestivalClassTable = await dom(
	"components/FestivalClassTable.tsx",
	"FestivalClassTable",
);
const FestivalAdminClassesPage = await dom(
	"pages/FestivalAdminClassesPage.tsx",
	"FestivalAdminClassesPage",
);

afterEach(resetHarness);

const ORG_ID = "org-cello";
const FEST_ID = "fest-1";

const celloDivision: OrganizationDivision = {
	id: "div-cello",
	organizationId: ORG_ID,
	displayName: "Cello",
	displayOrder: 1,
	isActive: true,
	createdAtIso: "2026-01-01T00:00:00.000Z",
	updatedAtIso: "2026-01-01T00:00:00.000Z",
};

const soloSubtype: RegistrationCatalogValue = {
	id: "sub-solo",
	organizationId: ORG_ID,
	displayName: "Solo",
	isActive: true,
	displayOrder: 1,
	requiredSubtypeId: null,
	collaborative: false,
	createdAtIso: "2026-01-01T00:00:00.000Z",
	updatedAtIso: "2026-01-01T00:00:00.000Z",
};

const concertoSubtype: RegistrationCatalogValue = {
	id: "sub-concerto",
	organizationId: ORG_ID,
	displayName: "Concerto",
	isActive: true,
	displayOrder: 2,
	requiredSubtypeId: soloSubtype.id,
	collaborative: false,
	createdAtIso: "2026-01-01T00:00:00.000Z",
	updatedAtIso: "2026-01-01T00:00:00.000Z",
};

function makeClassDto(
	id: string,
	displayName: string,
	classSubtypeId: string,
	overrides: Partial<FestivalClassConfigurationDto> = {},
): FestivalClassConfigurationDto {
	return {
		id,
		organizationId: ORG_ID,
		festivalId: FEST_ID,
		displayName,
		classSubtypeId,
		divisionId: celloDivision.id,
		minimumAge: 8,
		maximumAge: 9,
		price: "45.00",
		maximumPerformancePieces: 1,
		performanceMinutes: 10,
		capacity: 25,
		isActive: true,
		shopifyProductGid: `gid://shopify/Product/${id}`,
		shopifyVariantGid: `gid://shopify/ProductVariant/${id}`,
		createdAt: new Date("2026-01-01T00:00:00.000Z"),
		updatedAt: new Date("2026-01-01T00:00:00.000Z"),
		...overrides,
	};
}

async function flushMicrotasks(ticks = 10): Promise<void> {
	for (let i = 0; i < ticks; i += 1) {
		await Promise.resolve();
	}
}

function findRows(root: DNode): DNode[] {
	return allEls(root).filter((el) =>
		String(el.props.class ?? "").includes("listing-table-row"),
	);
}

function findRowByName(root: DNode, displayName: string): DNode {
	const row = findRows(root).find((r) => textOf(r).includes(displayName));
	if (!row) throw new Error(`Expected row containing ${displayName}`);
	return row;
}

function findWarningTriggers(node: DNode): DNode[] {
	return allEls(node).filter(
		(el) =>
			el.tag === "button" &&
			String(el.props.class ?? "").includes("class-prereq-warning-trigger"),
	);
}

function findWarningNotes(node: DNode): DNode[] {
	return allEls(node).filter(
		(el) =>
			el.tag === "div" &&
			el.props.role === "note" &&
			String(el.props.class ?? "").includes("class-prereq-warning-detail"),
	);
}

function setFieldValue(dialog: DNode, labelText: string, value: string): void {
	const label = allEls(dialog).find(
		(el) => el.tag === "label" && textOf(el).includes(labelText),
	);
	if (!label) throw new Error(`Missing label ${labelText}`);
	const control = allEls(label).find(
		(el) => el.tag === "input" || el.tag === "select",
	);
	if (!control) throw new Error(`Missing control for ${labelText}`);
	const handler = (control.props.onInput ?? control.props.onChange) as
		| ((e: { currentTarget: { value: string } }) => void)
		| undefined;
	if (!handler)
		throw new Error(`Missing input/change handler for ${labelText}`);
	handler({ currentTarget: { value } });
}

describe("FestivalClassTable prerequisite warnings", () => {
	it("renders accessible warning trigger with SVG icon and toggles inline role=note detail without hover", () => {
		const solo = makeClassDto("cls-solo", "Cello: Solo Ages 8-9", "sub-solo", {
			minimumAge: 8,
			maximumAge: 9,
		});
		const concerto = makeClassDto(
			"cls-concerto",
			"Cello: Concerto 8-9",
			"sub-concerto",
			{ minimumAge: 0, maximumAge: 9 },
		);

		const mounted = mountInBoundary(() =>
			createComponent(FestivalClassTable, {
				classes: [solo, concerto],
				divisions: [celloDivision],
				classSubtypes: [soloSubtype, concertoSubtype],
				isLoading: false,
				onEdit: () => undefined,
				onToggleActive: () => undefined,
			}),
		);

		try {
			const soloRow = findRowByName(mounted.root, "Cello: Solo Ages 8-9");
			const concertoRow = findRowByName(mounted.root, "Cello: Concerto 8-9");
			expect(findWarningTriggers(soloRow)).toHaveLength(0);

			const triggers = findWarningTriggers(concertoRow);
			expect(triggers).toHaveLength(1);
			const trigger = triggers[0];
			expect(trigger.props.type).toBe("button");
			expect(trigger.props["aria-expanded"]).toBe(false);
			expect(trigger.props["aria-controls"]).toBe(
				"class-prereq-warning-cls-concerto",
			);
			expect(String(trigger.props["aria-label"])).toContain(
				"Cello: Solo Ages 8-9 is configured for 8–9",
			);
			expect(textOf(trigger)).toContain("Missing prerequisite");

			const svg = allEls(trigger).find((el) => el.tag === "svg");
			expect(svg).toBeDefined();
			expect(svg?.props["aria-hidden"]).toBe("true");

			expect(findWarningNotes(concertoRow)).toHaveLength(0);

			(trigger.props.onClick as () => void)();

			expect(trigger.props["aria-expanded"]).toBe(true);
			const notes = findWarningNotes(concertoRow);
			expect(notes).toHaveLength(1);
			expect(notes[0].props.id).toBe("class-prereq-warning-cls-concerto");
			expect(textOf(notes[0])).toContain(
				"No matching Solo prerequisite class exists for this division and configured age range 0–9. Cello: Solo Ages 8-9 is configured for 8–9 and does not match. Correct the age range or create a matching prerequisite class.",
			);
			expect(textOf(notes[0])).toContain("Cello: Solo Ages 8-9");

			(trigger.props.onClick as () => void)();
			expect(trigger.props["aria-expanded"]).toBe(false);
			expect(findWarningNotes(concertoRow)).toHaveLength(0);
		} finally {
			mounted.dispose();
		}
	});

	it("recalculates warnings live across dependent rows on signal updates without reload", () => {
		const solo = makeClassDto("cls-solo", "Cello: Solo Ages 8-9", "sub-solo", {
			minimumAge: 8,
			maximumAge: 9,
		});
		const concerto = makeClassDto(
			"cls-concerto",
			"Cello: Concerto 8-9",
			"sub-concerto",
			{ minimumAge: 8, maximumAge: 9 },
		);

		const [classesSig, setClassesSig] = createSignal<
			FestivalClassConfigurationDto[]
		>([concerto]);

		const mounted = mountInBoundary(() =>
			createComponent(FestivalClassTable, {
				get classes() {
					return classesSig();
				},
				divisions: [celloDivision],
				classSubtypes: [soloSubtype, concertoSubtype],
				isLoading: false,
				onEdit: () => undefined,
				onToggleActive: () => undefined,
			}),
		);

		try {
			expect(
				findWarningTriggers(findRowByName(mounted.root, "Cello: Concerto 8-9")),
			).toHaveLength(1);

			setClassesSig([concerto, solo]);
			expect(
				findWarningTriggers(findRowByName(mounted.root, "Cello: Concerto 8-9")),
			).toHaveLength(0);

			setClassesSig([concerto, { ...solo, isActive: false }]);
			const triggerWhenInactive = findWarningTriggers(
				findRowByName(mounted.root, "Cello: Concerto 8-9"),
			);
			expect(triggerWhenInactive).toHaveLength(1);
			expect(String(triggerWhenInactive[0].props["aria-label"])).toContain(
				"is inactive",
			);

			setClassesSig([concerto, { ...solo, isActive: true }]);
			expect(
				findWarningTriggers(findRowByName(mounted.root, "Cello: Concerto 8-9")),
			).toHaveLength(0);
		} finally {
			mounted.dispose();
		}
	});
});

describe("FestivalAdminClassesPage prerequisite warning lifecycle", () => {
	it("updates warnings live on create, deactivate, reactivate, and edit without reload, and preserves after reload", async () => {
		installBrowserStubs("/org/cello/festival/spring/admin/classes");

		let serverClasses: FestivalClassConfigurationDto[] = [
			makeClassDto("cls-concerto", "Cello: Concerto 8-9", "sub-concerto", {
				minimumAge: 0,
				maximumAge: 9,
			}),
		];

		const withServerWarnings = (): FestivalClassConfigurationDto[] => {
			const warnings = evaluateCatalogPrerequisiteWarnings(serverClasses, [
				soloSubtype,
				concertoSubtype,
			]);
			return serverClasses.map((cls) => {
				const warning = warnings.get(cls.id);
				return warning ? { ...cls, prerequisiteWarning: warning } : cls;
			});
		};

		Object.assign(apiMocks, {
			getAdminFestival: async () => ({
				festival: {
					...sampleFestival,
					id: FEST_ID,
					shortName: "spring",
					name: "Spring Festival",
				} as FestivalSummary,
			}),
			listFestivalClasses: async () => withServerWarnings(),
			listDivisions: async () => ({ divisions: [celloDivision] }),
			listFestivalClassSubtypes: async () => ({
				classSubtypes: [soloSubtype, concertoSubtype],
			}),
			createFestivalClass: async (
				_tok: string,
				_slug: string,
				_fest: string,
				input: Record<string, unknown>,
			) => {
				const created = makeClassDto(
					`cls-${serverClasses.length + 1}`,
					String(input.displayName),
					String(input.classSubtypeId),
					{
						divisionId: String(input.divisionId),
						minimumAge: Number(input.minimumAge),
						maximumAge: Number(input.maximumAge),
						price: String(input.price),
						performanceMinutes: Number(input.performanceMinutes),
						maximumPerformancePieces: Number(input.maximumPerformancePieces) as
							| 1
							| 2
							| 3,
						capacity: Number(input.capacity),
						isActive: Boolean(input.isActive),
					},
				);
				serverClasses = [...serverClasses, created];
				return withServerWarnings().find((c) => c.id === created.id) ?? created;
			},
			updateFestivalClass: async (
				_tok: string,
				_slug: string,
				_fest: string,
				classId: string,
				input: Record<string, unknown>,
			) => {
				serverClasses = serverClasses.map((c) =>
					c.id === classId ? { ...c, ...input } : c,
				);
				const found = withServerWarnings().find((c) => c.id === classId);
				if (!found) throw new Error("Not found");
				return found;
			},
		});

		const app = makeController(
			{
				kind: "festival-admin-classes",
				slug: "cello",
				festivalSlug: "spring",
			},
			fakeUser("admin-1"),
		);

		const mounted1 = mountInBoundary(() =>
			createComponent(FestivalAdminClassesPage, {
				app,
				slug: "cello",
				festivalSlug: "spring",
			}),
		);

		try {
			await flushMicrotasks();
			expect(
				allEls(mounted1.root).some(
					(el) =>
						el.tag === "button" &&
						el.props["data-preload-path"] ===
							"/org/cello/festival/spring/admin",
				),
			).toBe(false);
			expect(
				findWarningTriggers(
					findRowByName(mounted1.root, "Cello: Concerto 8-9"),
				),
			).toHaveLength(1);

			// Create a Solo 8-9 class via Create modal (still mismatched vs Concerto 0-9)
			const createBtn = allEls(mounted1.root).find(
				(el) => el.tag === "button" && textOf(el).trim() === "Create class",
			);
			expect(createBtn).toBeDefined();
			(createBtn?.props.onClick as () => void)();
			await flushMicrotasks();

			const createDialog = allEls(mounted1.root).find(
				(el) => el.props.role === "dialog",
			);
			expect(createDialog).toBeDefined();
			if (!createDialog) throw new Error("Missing create dialog");
			setFieldValue(createDialog, "Division", celloDivision.id);
			setFieldValue(createDialog, "Class subtype", soloSubtype.id);
			setFieldValue(createDialog, "Class name", "Cello: Solo Ages 8-9");
			setFieldValue(createDialog, "Price ($)", "40.00");
			setFieldValue(createDialog, "Minimum age", "8");
			setFieldValue(createDialog, "Maximum age", "9");
			const createForm = allEls(createDialog).find((el) => el.tag === "form");
			(
				createForm?.props.onSubmit as (e: {
					preventDefault: () => void;
				}) => void
			)({ preventDefault: () => undefined });
			await flushMicrotasks();

			// Concerto row immediately reflects the near-match Solo 8-9 without reload
			const concertoTriggerAfterCreate = findWarningTriggers(
				findRowByName(mounted1.root, "Cello: Concerto 8-9"),
			);
			expect(concertoTriggerAfterCreate).toHaveLength(1);
			expect(
				String(concertoTriggerAfterCreate[0].props["aria-label"]),
			).toContain("Cello: Solo Ages 8-9 is configured for 8–9");

			// Edit Concerto 0-9 -> 8-9 -> warning clears immediately
			const concertoRow = findRowByName(mounted1.root, "Cello: Concerto 8-9");
			const editConcertoBtn = allEls(concertoRow).find(
				(el) => el.tag === "button" && textOf(el).trim() === "Edit",
			);
			(editConcertoBtn?.props.onClick as () => void)();
			await flushMicrotasks();

			const editDialog = allEls(mounted1.root).find(
				(el) => el.props.role === "dialog",
			);
			if (!editDialog) throw new Error("Missing edit dialog");
			setFieldValue(editDialog, "Minimum age", "8");
			setFieldValue(editDialog, "Maximum age", "9");
			const editForm = allEls(editDialog).find((el) => el.tag === "form");
			(editForm?.props.onSubmit as (e: { preventDefault: () => void }) => void)(
				{ preventDefault: () => undefined },
			);
			await flushMicrotasks();

			expect(
				findWarningTriggers(
					findRowByName(mounted1.root, "Cello: Concerto 8-9"),
				),
			).toHaveLength(0);

			// Deactivate Solo 8-9 -> Concerto row immediately warns again without reload
			const soloRow = findRowByName(mounted1.root, "Cello: Solo Ages 8-9");
			const deactivateBtn = allEls(soloRow).find(
				(el) => el.tag === "button" && textOf(el).trim() === "Deactivate",
			);
			(deactivateBtn?.props.onClick as () => void)();
			await flushMicrotasks();

			const triggerAfterDeactivate = findWarningTriggers(
				findRowByName(mounted1.root, "Cello: Concerto 8-9"),
			);
			expect(triggerAfterDeactivate).toHaveLength(1);
			expect(String(triggerAfterDeactivate[0].props["aria-label"])).toContain(
				"is inactive",
			);
		} finally {
			mounted1.dispose();
		}

		// Simulate page reload: remount FestivalAdminClassesPage and verify persisted warning state
		const mounted2 = mountInBoundary(() =>
			createComponent(FestivalAdminClassesPage, {
				app,
				slug: "cello",
				festivalSlug: "spring",
			}),
		);
		try {
			await flushMicrotasks();
			const triggerAfterReload = findWarningTriggers(
				findRowByName(mounted2.root, "Cello: Concerto 8-9"),
			);
			expect(triggerAfterReload).toHaveLength(1);
			expect(String(triggerAfterReload[0].props["aria-label"])).toContain(
				"is inactive",
			);

			// Reactivate Solo -> warning clears immediately
			const soloRow = findRowByName(mounted2.root, "Cello: Solo Ages 8-9");
			const reactivateBtn = allEls(soloRow).find(
				(el) => el.tag === "button" && textOf(el).trim() === "Reactivate",
			);
			(reactivateBtn?.props.onClick as () => void)();
			await flushMicrotasks();

			expect(
				findWarningTriggers(
					findRowByName(mounted2.root, "Cello: Concerto 8-9"),
				),
			).toHaveLength(0);
		} finally {
			mounted2.dispose();
		}
	});
});
