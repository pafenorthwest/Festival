import { afterEach, describe, expect, it } from "bun:test";
import { createComponent } from "solid-js";
import {
	allEls,
	dom,
	installBrowserStubs,
	mountInBoundary,
	resetHarness,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const FestivalClassResultsTable = await dom(
	"domains/registration/FestivalClassResultsTable.tsx",
	"FestivalClassResultsTable",
);

afterEach(resetHarness);

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();

describe("registration class results table", () => {
	it("renders class results as a listing table with the columns parents compare", async () => {
		const table = await read(
			"../src/domains/registration/FestivalClassResultsTable.tsx",
		);

		expect(table).toContain("listing-table parent-class-table");
		expect(table).toContain('role="table"');
		expect(table).not.toContain("<table");

		const headers = [...table.matchAll(/role="columnheader">([^<]+)</g)].map(
			(match) => match[1],
		);
		expect(headers).toEqual([
			"Class",
			"Status",
			"Age range",
			"Pieces",
			"Duration",
			"Price",
			"Action",
		]);
	});

	it("labels each value so the narrow layout can restack the row as a card", async () => {
		const table = await read(
			"../src/domains/registration/FestivalClassResultsTable.tsx",
		);
		const styles = await read("../src/parent-registration.css");

		for (const label of ["Age range", "Pieces", "Duration", "Price"]) {
			expect(table).toContain(`data-label="${label}"`);
		}
		expect(styles).toContain("@container (max-width: 46rem)");
		expect(styles).toContain("content: attr(data-label)");
		expect(styles).toContain("container-type: inline-size");
	});

	it("keeps the eligibility reason with the class it explains", async () => {
		const table = await read(
			"../src/domains/registration/FestivalClassResultsTable.tsx",
		);
		const nameCell = table.slice(
			table.indexOf('class="parent-class-name"'),
			table.indexOf('class="listing-table-badges parent-class-status"'),
		);

		expect(nameCell).toContain("{cls.displayName}");
		expect(nameCell).toContain("state.classOptionEligibility.selectedReason");
	});

	it("preserves current waitlist actions and ensemble details in the table", () => {
		installBrowserStubs("/org/pafe/festival/spring/register");
		const classes = [
			{ id: "open", displayName: "Solo" },
			{ id: "waitlist", displayName: "Full class" },
			{ id: "prerequisite", displayName: "Concerto" },
			{
				id: "confirmed",
				displayName: "Quartet",
				collaborative: true,
				minimumPerformers: 4,
				maximumPerformers: 4,
			},
			{ id: "cart", displayName: "In cart class" },
			{ id: "purchased", displayName: "Purchased class" },
		];
		const status: Record<string, string> = {
			open: "Available",
			waitlist: "Waitlist",
			prerequisite: "Waitlist",
			confirmed: "Waitlist",
			cart: "In cart",
			purchased: "Purchased",
		};
		const paths: string[] = [];
		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(FestivalClassResultsTable, {
				page: {
					slug: "pafe",
					festivalSlug: "spring",
					app: { navigate: (path: string) => paths.push(path) },
				},
				state: {
					eligibleClasses: () => classes,
					status: (id: string) => status[id],
					isPurchased: (id: string) => id === "purchased",
					isWaitlistConfirmed: (id: string) => id === "confirmed",
					isRegistrationBlocked: () => false,
					options: { classesLoading: () => false },
					classOptionEligibility: {
						isEligible: (id: string) => id === "open",
						getOption: (id: string) => ({
							waitlistRequiredPrerequisite: id === "prerequisite",
						}),
					},
				},
			}),
		);

		try {
			expect(boundaryErrors).toEqual([]);
			const buttons = allEls(root).filter((node) => node.tag === "button");
			expect(buttons.map(textOf)).toEqual([
				"Register",
				"Join Waitlist",
				"View Waitlist",
				"View registration",
			]);
			(buttons[1].props.onClick as () => void)();
			expect(paths[0]).toBe(
				"/org/pafe/festival/spring/register/class/waitlist",
			);
			expect(textOf(root)).toContain("Ensemble (4–4)");
			expect(textOf(root)).toContain("Waitlist confirmed");
		} finally {
			dispose();
		}
	});

	it("is used by the workspace view in place of the card rows", async () => {
		const form = await read(
			"../src/domains/registration/FestivalRegistrationForm.tsx",
		);

		expect(form).toContain("<FestivalClassResultsTable");
		expect(form).not.toContain("WorkspaceClassRow");
		expect(form).not.toContain("parent-list-row");
	});
});

describe("inline age verification", () => {
	it("keeps a native date input with a visible locale-neutral birthdate hint", async () => {
		const context = await read(
			"../src/components/FestivalRegistrationContext.tsx",
		);
		const birthdate = context.slice(context.indexOf("<span>Birthdate</span>"));

		expect(birthdate).toContain('type="date"');
		expect(birthdate).toContain(
			'aria-describedby="age-verification-birthdate-hint"',
		);
		expect(birthdate).toContain('id="age-verification-birthdate-hint"');
		// The hint is static text, so it stays visible after a date is chosen.
		expect(birthdate).toContain("Enter the date using the fields shown.");
		expect(
			birthdate.indexOf("Enter the date using the fields shown."),
		).toBeGreaterThan(birthdate.indexOf('type="date"'));
	});

	it("keeps the typed birthdate when verification fails", async () => {
		const actions = await read(
			"../src/domains/registration/registrationPageActions.ts",
		);
		const handler = actions.slice(
			actions.indexOf("export function createSnapshotHandler"),
		);
		const tryBlock = handler.slice(
			handler.indexOf("try {"),
			handler.indexOf("catch"),
		);
		const catchBlock = handler.slice(
			handler.indexOf("catch"),
			handler.indexOf("finally"),
		);

		expect(tryBlock).toContain("clearBirthdayDraft(childId, birthday)");
		expect(catchBlock).not.toContain("clearBirthdayDraft");
	});
});
