import { afterEach, describe, expect, it } from "bun:test";
import {
	ACCOMPANIST_NOT_ASSIGNED,
	type RegistrationReportResponse,
	type RegistrationReportRole,
	type RegistrationReportRow,
	SCHEDULE_NOT_YET_AVAILABLE,
} from "@festival/common";
import { createComponent } from "solid-js";
import {
	allEls,
	apiMocks,
	type DNode,
	dom,
	flush,
	installBrowserStubs,
	mountInBoundary,
	resetHarness,
	sampleFestival,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const CustomerAccountClassesPage = await dom(
	"pages/CustomerAccountClassesPage.tsx",
	"CustomerAccountClassesPage",
);

const origDocument = globalThis.document;

afterEach(() => {
	globalThis.document = origDocument;
	resetHarness();
});

const byTestId = (root: DNode, id: string) =>
	allEls(root).find((el) => el.props["data-testid"] === id);
const mustByTestId = (root: DNode, id: string): DNode => {
	const found = byTestId(root, id);
	if (!found) throw new Error(`Expected element with data-testid="${id}"`);
	return found;
};

function fireClick(node: DNode | undefined): void {
	if (!node) throw new Error("Expected clickable element");
	(node.props.onClick as () => void)();
}

function fireChange(node: DNode | undefined, value: string): void {
	if (!node) throw new Error("Expected select element");
	(node.props.onChange as (e: { currentTarget: { value: string } }) => void)({
		currentTarget: { value },
	});
}

function setupBrowserAndSession(): void {
	installBrowserStubs("/org/pafe/account/classes");
	Object.assign(globalThis.window, {
		setInterval: globalThis.setInterval,
		clearInterval: globalThis.clearInterval,
	});
	globalThis.document = Object.assign(new EventTarget(), {
		createElement: () => ({ href: "", download: "", click: () => undefined }),
	}) as unknown as Document;
	apiMocks.getCustomerSession = async () => ({
		session: {
			authenticated: true,
			csrfToken: "csrf-report-test",
			customerId: "cust-1",
			email: "multi@example.com",
			name: "Jordan Lee",
		},
	});
	apiMocks.getPublicOrganizationLanding = async () => ({
		festivals: [
			sampleFestival,
			{
				...sampleFestival,
				id: "fest-2",
				shortName: "fall-2026",
				name: "Fall Festival 2026",
			},
		],
	});
	apiMocks.getPublicDivisions = async () => ({
		divisions: [
			{ id: "div-piano", displayName: "Piano" },
			{ id: "div-strings", displayName: "Strings" },
		],
	});
}

function makeReportRow(
	overrides: Partial<RegistrationReportRow> = {},
): RegistrationReportRow {
	return {
		registrationId: "reg-1",
		festivalId: "fest-1",
		festivalShortName: "spring-2026",
		festivalName: "Spring Festival 2026",
		divisionId: "div-piano",
		divisionName: "Piano",
		classId: "cls-1",
		className: "Junior Piano Solo",
		studentName: "Alex Chen",
		state: "registered",
		statusLabel: "Registered",
		accompanistName: null,
		teacherName: "Dr. Clara Schumann",
		classTime: SCHEDULE_NOT_YET_AVAILABLE,
		room: SCHEDULE_NOT_YET_AVAILABLE,
		isCollaborativeDraft: false,
		repertoireSummary: ["Sonatina in C · Clementi · 4:00"],
		queuedAt: null,
		offeredAt: null,
		registeredAt: "2026-03-01T12:00:00Z",
		withdrawnAt: null,
		...overrides,
	};
}

function makeParentRegistrationItem(
	id: string,
	state: "registered" | "draft" = "registered",
) {
	return {
		registrationId: id,
		state,
		entitlement: {
			id,
			childId: "child-1",
			festivalId: "fest-1",
			festivalShortName: "spring-2026",
			festivalClassId: "cls-1",
			status: state === "registered" ? "confirmed" : "waitlisted",
			createdAt: "2026-03-01T00:00:00Z",
			updatedAt: "2026-03-01T00:00:00Z",
		},
		festivalClass: {
			id: "cls-1",
			festivalId: "fest-1",
			displayName: state === "draft" ? "Piano Duet" : "Junior Piano Solo",
			classSubtypeId: state === "draft" ? "duet" : "solo",
			divisionId: "div-piano",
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
			teacherName: "Dr. Clara Schumann",
			accompanistMembershipId: null,
			repertoireJson: [],
			repertoireItems: [],
		},
		paidAtIso: state === "registered" ? "2026-03-01T12:00:00Z" : null,
		metadataEditCutoffIso: "2027-04-10T00:00:00Z",
		canEditMetadata: state === "registered",
	};
}

describe("My Registrations role-specific reports and CSV export", () => {
	it("shows role switcher for multi-role user, switches views, renders all 7 columns, toggles details, and keeps drafts/actions Parent-only", async () => {
		setupBrowserAndSession();
		const reportsByRole: Record<
			RegistrationReportRole,
			RegistrationReportResponse
		> = {
			parent: {
				role: "parent",
				availableRoles: ["parent", "teacher", "accompanist"],
				festivalShortName: null,
				rows: [
					makeReportRow({
						registrationId: "reg-parent-1",
						studentName: "Alex Chen",
						accompanistName: null,
					}),
					makeReportRow({
						registrationId: "reg-draft-1",
						studentName: "Alex Chen",
						className: "Piano Duet",
						state: "draft",
						statusLabel: "Collaborative Draft",
						isCollaborativeDraft: true,
						accompanistName: "Pat Accompanist",
						registeredAt: null,
					}),
				],
			},
			teacher: {
				role: "teacher",
				availableRoles: ["parent", "teacher", "accompanist"],
				festivalShortName: null,
				rows: [
					makeReportRow({
						registrationId: "reg-teacher-1",
						studentName: "Maya Lin",
						divisionName: "Strings",
						className: "Violin Concerto",
						accompanistName: "Morgan Keys",
						teacherName: "Jordan Lee",
						repertoireSummary: ["Violin Concerto · Mendelssohn · I · 9:00"],
					}),
				],
			},
			accompanist: {
				role: "accompanist",
				availableRoles: ["parent", "teacher", "accompanist"],
				festivalShortName: null,
				rows: [
					makeReportRow({
						registrationId: "reg-acc-1",
						studentName: "Noah Park",
						divisionName: "Strings",
						className: "Cello Solo",
						accompanistName: "Jordan Lee",
						teacherName: "Prof. Bach",
					}),
				],
			},
		};

		const requestedReports: Array<{
			role?: RegistrationReportRole;
			festivalShortName?: string;
		}> = [];
		apiMocks.listCustomerClassRegistrations = async () => ({
			registrations: [
				makeParentRegistrationItem("reg-parent-1", "registered"),
				makeParentRegistrationItem("reg-draft-1", "draft"),
			],
		});
		apiMocks.getCustomerRegistrationReport = async (
			_slug: string,
			options?: { role?: RegistrationReportRole; festivalShortName?: string },
		) => {
			requestedReports.push(options ?? {});
			return reportsByRole[options?.role ?? "parent"];
		};

		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(CustomerAccountClassesPage, { slug: "pafe" }),
		);

		try {
			await flush();
			expect(boundaryErrors).toEqual([]);

			// Role switcher visible with all 3 roles
			const switcher = mustByTestId(root, "registration-report-role-switcher");
			expect(switcher.props.role).toBe("tablist");
			const parentTab = mustByTestId(root, "report-role-tab-parent");
			const teacherTab = mustByTestId(root, "report-role-tab-teacher");
			const accTab = mustByTestId(root, "report-role-tab-accompanist");
			expect(parentTab.props["aria-selected"]).toBe(true);
			expect(teacherTab.props["aria-selected"]).toBe(false);

			// Exact 7 report headers + Details column
			const table = mustByTestId(root, "registration-report-table");
			const headers = allEls(table)
				.filter((el) => el.tag === "th")
				.map((th) => textOf(th).trim());
			expect(headers).toEqual([
				"Student",
				"Division",
				"Class",
				"Status",
				"Accompanist",
				"Class time",
				"Room",
				"Details",
			]);

			// Parent view shows Collaborative Draft, Not assigned, and Not yet available
			const parentRow = mustByTestId(root, "report-row-reg-parent-1");
			const parentCells = allEls(parentRow)
				.filter((el) => el.tag === "td")
				.map((td) => textOf(td).trim());
			expect(parentCells.slice(0, 7)).toEqual([
				"Alex Chen",
				"Piano",
				"Junior Piano Solo",
				"Registered",
				ACCOMPANIST_NOT_ASSIGNED,
				SCHEDULE_NOT_YET_AVAILABLE,
				SCHEDULE_NOT_YET_AVAILABLE,
			]);
			expect(textOf(mustByTestId(root, "report-row-reg-draft-1"))).toContain(
				"Collaborative Draft",
			);
			// Parent mutation buttons exist in Parent view
			expect(byTestId(root, "withdraw-registration-button")).toBeDefined();
			expect(byTestId(root, "discard-draft-button")).toBeDefined();

			// Expandable details toggle open and closed
			expect(byTestId(root, "report-row-details-reg-parent-1")).toBeUndefined();
			const detailsBtn = mustByTestId(
				root,
				"report-row-details-toggle-reg-parent-1",
			);
			expect(textOf(detailsBtn)).toBe("Details");
			fireClick(detailsBtn);
			const detailsPanel = mustByTestId(
				root,
				"report-row-details-reg-parent-1",
			);
			expect(textOf(detailsPanel)).toContain("Dr. Clara Schumann");
			expect(textOf(detailsPanel)).toContain("Sonatina in C · Clementi · 4:00");
			expect(textOf(detailsBtn)).toBe("Hide details");
			fireClick(detailsBtn);
			expect(byTestId(root, "report-row-details-reg-parent-1")).toBeUndefined();

			// Switch to Teacher view: Collaborative Draft and parent actions disappear
			fireClick(teacherTab);
			await flush();
			expect(teacherTab.props["aria-selected"]).toBe(true);
			expect(parentTab.props["aria-selected"]).toBe(false);
			expect(textOf(mustByTestId(root, "report-row-reg-teacher-1"))).toContain(
				"Maya Lin",
			);
			expect(byTestId(root, "report-row-reg-draft-1")).toBeUndefined();
			expect(byTestId(root, "withdraw-registration-button")).toBeUndefined();
			expect(byTestId(root, "discard-draft-button")).toBeUndefined();
			expect(
				allEls(root)
					.filter((el) => el.tag === "button")
					.map((b) => textOf(b).trim()),
			).not.toContain("Edit");

			// Switch to Accompanist view: read-only, no parent actions
			fireClick(accTab);
			await flush();
			expect(accTab.props["aria-selected"]).toBe(true);
			expect(textOf(mustByTestId(root, "report-row-reg-acc-1"))).toContain(
				"Noah Park",
			);
			expect(byTestId(root, "withdraw-registration-button")).toBeUndefined();
			expect(byTestId(root, "discard-draft-button")).toBeUndefined();
			expect(requestedReports.map((r) => r.role)).toEqual([
				undefined,
				"teacher",
				"accompanist",
			]);
		} finally {
			dispose();
		}
	});

	it("hides role switcher tabs for a single-role user", async () => {
		setupBrowserAndSession();
		apiMocks.listCustomerClassRegistrations = async () => ({
			registrations: [],
		});
		apiMocks.getCustomerRegistrationReport = async () => ({
			role: "teacher",
			availableRoles: ["teacher"],
			festivalShortName: null,
			rows: [
				makeReportRow({
					registrationId: "reg-only-teacher",
					studentName: "Sam Rivera",
				}),
			],
		});

		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(CustomerAccountClassesPage, { slug: "pafe" }),
		);

		try {
			await flush();
			expect(boundaryErrors).toEqual([]);
			expect(
				byTestId(root, "registration-report-role-switcher"),
			).toBeUndefined();
			expect(
				textOf(mustByTestId(root, "report-row-reg-only-teacher")),
			).toContain("Sam Rivera");
			expect(byTestId(root, "download-registration-report-csv")).toBeDefined();
		} finally {
			dispose();
		}
	});

	it("downloads CSV with the active role and selected festival filter", async () => {
		setupBrowserAndSession();
		const csvCalls: Array<{
			slug: string;
			options?: { role?: RegistrationReportRole; festivalShortName?: string };
		}> = [];
		apiMocks.listCustomerClassRegistrations = async () => ({
			registrations: [makeParentRegistrationItem("reg-1", "registered")],
		});
		apiMocks.getCustomerRegistrationReport = async (
			_slug: string,
			options?: { role?: RegistrationReportRole; festivalShortName?: string },
		) => ({
			role: options?.role ?? "parent",
			availableRoles: ["parent", "teacher"],
			festivalShortName: options?.festivalShortName ?? null,
			rows: [
				makeReportRow({
					registrationId: "reg-1",
					festivalId: "fest-1",
					festivalShortName: "spring-2026",
				}),
			],
		});
		apiMocks.downloadCustomerRegistrationReportCsv = async (
			slug: string,
			options?: { role?: RegistrationReportRole; festivalShortName?: string },
		) => {
			csvCalls.push({ slug, options });
			return {
				csvText:
					"Student,Division,Class,Status,Accompanist,Class time,Room\r\nAlex Chen,Piano,Junior Piano Solo,Registered,Not assigned,Not yet available,Not yet available\r\n",
				filename: `my-registrations-${options?.role ?? "parent"}-${options?.festivalShortName ?? "all"}.csv`,
			};
		};

		const { root, boundaryErrors, dispose } = mountInBoundary(() =>
			createComponent(CustomerAccountClassesPage, { slug: "pafe" }),
		);

		try {
			await flush();
			expect(boundaryErrors).toEqual([]);

			// Switch to teacher role and select Spring Festival 2026
			fireClick(mustByTestId(root, "report-role-tab-teacher"));
			await flush();
			const select = allEls(root).find(
				(el) => el.props.id === "purchased-festival-filter",
			);
			fireChange(select, "fest-1");
			await flush();

			fireClick(mustByTestId(root, "download-registration-report-csv"));
			await flush();
			expect(csvCalls).toEqual([
				{
					slug: "pafe",
					options: { role: "teacher", festivalShortName: "spring-2026" },
				},
			]);
		} finally {
			dispose();
		}
	});
});
