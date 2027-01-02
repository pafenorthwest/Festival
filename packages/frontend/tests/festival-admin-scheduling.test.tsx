import { afterEach, describe, expect, it } from "bun:test";
import {
	createEmptySchedulePublishImpact,
	type ScheduleDryRunResult,
	type ScheduleVersionSummary,
	type ScheduleVersionsResponse,
} from "@festival/common";
import { createComponent } from "solid-js";
import {
	ScheduleValidationApiError,
	stageAndValidateScheduleCsv,
} from "../src/lib/api/scheduling.js";
import {
	buildFestivalAdminSchedulingPath,
	parseRoute,
} from "../src/lib/routes.js";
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
	sampleFestival,
	textOf,
} from "./helpers/solidUniversalHarness.js";

const FestivalAdminSchedulingPage = await dom(
	"pages/FestivalAdminSchedulingPage.tsx",
	"FestivalAdminSchedulingPage",
);

const origDocument = globalThis.document;
const origFetch = globalThis.fetch;
const origCreateObjectURL = URL.createObjectURL;
const origRevokeObjectURL = URL.revokeObjectURL;

afterEach(() => {
	globalThis.document = origDocument;
	globalThis.fetch = origFetch;
	URL.createObjectURL = origCreateObjectURL;
	URL.revokeObjectURL = origRevokeObjectURL;
	resetHarness();
});

const byTestId = (root: DNode, id: string) =>
	allEls(root).find((el) => el.props["data-testid"] === id);

const mustByTestId = (root: DNode, id: string): DNode => {
	const found = byTestId(root, id);
	if (!found) throw new Error(`Expected element with data-testid="${id}"`);
	return found;
};

function fireClick(node: DNode): void {
	(node.props.onClick as () => void)();
}

function fireInput(node: DNode, value: string): void {
	(node.props.onInput as (e: { currentTarget: { value: string } }) => void)({
		currentTarget: { value },
	});
}

function fireCheckboxChange(node: DNode, checked: boolean): void {
	(node.props.onChange as (e: { currentTarget: { checked: boolean } }) => void)(
		{
			currentTarget: { checked },
		},
	);
}

function makeVersion(
	overrides: Partial<ScheduleVersionSummary> = {},
): ScheduleVersionSummary {
	return {
		id: "ver-1",
		organizationId: "org-1",
		festivalId: "fest-1",
		versionNumber: 1,
		status: "draft",
		sourceFilename: "assignments.csv",
		assignmentCount: 0,
		stagedRowCount: 2,
		createdByUid: "admin-1",
		publishedByUid: null,
		createdAt: "2026-04-01T12:00:00Z",
		updatedAt: "2026-04-01T12:00:00Z",
		publishedAt: null,
		supersededAt: null,
		...overrides,
	};
}

function setupAdminPage(options?: {
	isAdmin?: boolean;
	versions?: ScheduleVersionSummary[];
}) {
	const path = buildFestivalAdminSchedulingPath("pafe", "spring-2026");
	installBrowserStubs(path);
	const user = fakeUser("admin-1", "admin@example.com", "tok-admin");
	const app = makeController(
		{
			kind: "festival-admin-scheduling",
			slug: "pafe",
			festivalSlug: "spring-2026",
		},
		user,
	);
	if (options?.isAdmin === false) {
		(app as unknown as { isAdminMember: () => boolean }).isAdminMember = () =>
			false;
	}

	apiMocks.getAdminFestival = async () => ({
		festival: sampleFestival,
	});
	apiMocks.listScheduleVersions =
		async (): Promise<ScheduleVersionsResponse> => ({
			festivalId: "fest-1",
			festivalShortName: "spring-2026",
			timezone: "America/Los_Angeles",
			activePublishedVersionId:
				options?.versions?.find((v) => v.status === "published")?.id ?? null,
			versions: options?.versions ?? [],
		});

	const mounted = mountInBoundary(() =>
		createComponent(FestivalAdminSchedulingPage, {
			app,
			slug: "pafe",
			festivalSlug: "spring-2026",
		}),
	);
	return { ...mounted, app };
}

describe("FestivalAdminSchedulingPage", () => {
	it("parses and builds the festival admin scheduling route", () => {
		const path = buildFestivalAdminSchedulingPath("pafe", "spring-2026");
		expect(path).toBe("/org/pafe/festival/spring-2026/admin/scheduling");
		expect(parseRoute(path)).toEqual({
			kind: "festival-admin-scheduling",
			slug: "pafe",
			festivalSlug: "spring-2026",
		});
	});

	it("renders AccessDeniedPanel for non-admin members", async () => {
		const { root, dispose } = setupAdminPage({ isAdmin: false });
		await flush();
		expect(textOf(root)).toContain(
			"Only Admin members can manage festival scheduling.",
		);
		expect(byTestId(root, "download-eligible-roster-btn")).toBeUndefined();
		dispose();
	});

	it("allows admin to download eligible roster CSV", async () => {
		let downloadedHref = "";
		let downloadedFilename = "";
		let clicked = false;
		URL.createObjectURL = () => "blob:eligible-roster";
		URL.revokeObjectURL = () => undefined;
		globalThis.document = Object.assign(new EventTarget(), {
			createElement: () => ({
				set href(val: string) {
					downloadedHref = val;
				},
				set download(val: string) {
					downloadedFilename = val;
				},
				click: () => {
					clicked = true;
				},
			}),
		}) as unknown as Document;

		let requestedArgs: unknown[] = [];
		apiMocks.downloadEligibleRosterCsv = async (...args: unknown[]) => {
			requestedArgs = args;
			return {
				csv: "Registration ID,Student\r\nreg-1,Alex Chen\r\n",
				filename: "spring-2026-eligible-roster.csv",
			};
		};

		const { root, dispose } = setupAdminPage();
		await flush();

		expect(
			allEls(root).some(
				(el) =>
					el.tag === "button" &&
					el.props["data-preload-path"] ===
						"/org/pafe/festival/spring-2026/admin",
			),
		).toBe(false);
		const btn = mustByTestId(root, "download-eligible-roster-btn");
		fireClick(btn);
		await flush();

		expect(requestedArgs).toEqual(["tok-admin", "pafe", "spring-2026"]);
		expect(clicked).toBe(true);
		expect(downloadedHref).toBe("blob:eligible-roster");
		expect(downloadedFilename).toBe("spring-2026-eligible-roster.csv");
		expect(textOf(root)).toContain(
			"Downloaded spring-2026-eligible-roster.csv.",
		);
		dispose();
	});

	it("displays row-level errors and keeps Publish disabled for invalid dry-run", async () => {
		const invalidDryRun: ScheduleDryRunResult = {
			versionId: "ver-bad",
			versionNumber: 1,
			valid: false,
			totalRows: 2,
			validRowCount: 1,
			issues: [
				{
					rowNumber: 3,
					registrationId: "reg-ens",
					field: "registrationId",
					code: "ensemble_excluded",
					message:
						"Ensemble registrations are excluded from Solo & Concerto scheduling.",
				},
			],
			impact: createEmptySchedulePublishImpact(1),
		};
		apiMocks.stageAndValidateScheduleCsv = async () => ({
			draft: makeVersion({ id: "ver-bad" }),
			dryRun: invalidDryRun,
		});

		const { root, dispose } = setupAdminPage();
		await flush();

		const textarea = mustByTestId(root, "schedule-csv-textarea");
		fireInput(
			textarea,
			"Registration ID,Section Start,Room\nreg-1,2026-05-02 09:30,Recital Hall\nreg-ens,2026-05-02 10:00,Recital Hall",
		);
		fireClick(mustByTestId(root, "run-dry-run-btn"));
		await flush();

		const summary = mustByTestId(root, "dry-run-summary");
		expect(textOf(summary)).toContain("Invalid");
		expect(textOf(summary)).toContain("Issues: 1");

		const issuesTable = mustByTestId(root, "dry-run-issues-table");
		expect(textOf(issuesTable)).toContain("reg-ens");
		expect(textOf(issuesTable)).toContain(
			"Ensemble registrations are excluded",
		);

		const publishBtn = mustByTestId(root, "publish-schedule-btn");
		expect(publishBtn.props.disabled).toBe(true);
		dispose();
	});

	it("enables Publish on valid dry-run, publishes with idempotency key, and refreshes version history", async () => {
		const draft = makeVersion({ id: "ver-2", versionNumber: 2 });
		const validDryRun: ScheduleDryRunResult = {
			versionId: "ver-2",
			versionNumber: 2,
			valid: true,
			totalRows: 2,
			validRowCount: 2,
			issues: [],
			impact: createEmptySchedulePublishImpact(2),
		};
		const publishedVersion = makeVersion({
			id: "ver-2",
			versionNumber: 2,
			status: "published",
			assignmentCount: 2,
			publishedByUid: "admin-1",
			publishedAt: "2026-04-02T15:00:00Z",
		});

		let versionsList: ScheduleVersionSummary[] = [];
		let publishCall: unknown[] = [];

		apiMocks.stageAndValidateScheduleCsv = async () => ({
			draft,
			dryRun: validDryRun,
		});
		apiMocks.publishScheduleDraft = async (...args: unknown[]) => {
			publishCall = args;
			versionsList = [publishedVersion];
			return publishedVersion;
		};

		const { root, dispose } = setupAdminPage();
		apiMocks.listScheduleVersions =
			async (): Promise<ScheduleVersionsResponse> => ({
				festivalId: "fest-1",
				festivalShortName: "spring-2026",
				timezone: "America/Los_Angeles",
				activePublishedVersionId: versionsList[0]?.id ?? null,
				versions: versionsList,
			});
		await flush();

		const textarea = mustByTestId(root, "schedule-csv-textarea");
		fireInput(
			textarea,
			"Registration ID,Section Start,Room\nreg-1,2026-05-02 09:30,Recital Hall\nreg-2,2026-05-02 10:00,Recital Hall",
		);
		fireClick(mustByTestId(root, "run-dry-run-btn"));
		await flush();

		const publishBtn = mustByTestId(root, "publish-schedule-btn");
		expect(publishBtn.props.disabled).toBe(false);

		fireClick(publishBtn);
		await flush();

		expect(publishCall.slice(0, 4)).toEqual([
			"tok-admin",
			"pafe",
			"spring-2026",
			"ver-2",
		]);
		expect(typeof publishCall[4]).toBe("string");
		expect((publishCall[4] as string).startsWith("publish-ver-2-")).toBe(true);
		expect(textOf(root)).toContain(
			"Published schedule version v2 (2 assignments).",
		);

		const historyTable = mustByTestId(root, "schedule-versions-table");
		expect(textOf(historyTable)).toContain("v2");
		expect(textOf(historyTable)).toContain("published");
		expect(publishBtn.props.disabled).toBe(true);
		dispose();
	});

	it("surfaces 422 revalidation issues if publication fails after dry-run", async () => {
		const draft = makeVersion({ id: "ver-3", versionNumber: 3 });
		apiMocks.stageAndValidateScheduleCsv = async () => ({
			draft,
			dryRun: {
				versionId: "ver-3",
				versionNumber: 3,
				valid: true,
				totalRows: 1,
				validRowCount: 1,
				issues: [],
				impact: createEmptySchedulePublishImpact(1),
			},
		});
		apiMocks.publishScheduleDraft = async () => {
			throw new ScheduleValidationApiError(
				"Schedule validation failed.",
				422,
				"schedule_validation_failed",
				[
					{
						rowNumber: 2,
						registrationId: "reg-withdrawn",
						field: "registrationId",
						code: "ineligible_registration",
						message: "Registration is no longer eligible (withdrawn).",
					},
				],
			);
		};

		const { root, dispose } = setupAdminPage();
		await flush();

		fireInput(
			mustByTestId(root, "schedule-csv-textarea"),
			"Registration ID,Section Start,Room\nreg-withdrawn,2026-05-02 09:30,Recital Hall",
		);
		fireClick(mustByTestId(root, "run-dry-run-btn"));
		await flush();
		fireClick(mustByTestId(root, "publish-schedule-btn"));
		await flush();

		const issuesTable = mustByTestId(root, "dry-run-issues-table");
		expect(textOf(issuesTable)).toContain("reg-withdrawn");
		expect(textOf(issuesTable)).toContain("no longer eligible");
		expect(mustByTestId(root, "publish-schedule-btn").props.disabled).toBe(
			true,
		);
		dispose();
	});

	it("stages multi-chunk CSVs using chunked JSON requests without multipart/form-data", async () => {
		const lines = ["Registration ID,Section Start,Room"];
		for (let i = 1; i <= 250; i += 1) {
			lines.push(`reg-${i},2026-05-02 09:30,Recital Hall`);
		}
		const csvText = lines.join("\n");

		const calls: Array<{
			url: string;
			method: string;
			contentType: string | null;
			body: Record<string, unknown>;
		}> = [];

		globalThis.fetch = (async (
			input: string | URL | Request,
			init?: RequestInit,
		) => {
			const url = typeof input === "string" ? input : input.toString();
			const headers = new Headers(init?.headers);
			const rawBody = typeof init?.body === "string" ? init.body : "{}";
			const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
			calls.push({
				url,
				method: init?.method ?? "GET",
				contentType: headers.get("Content-Type"),
				body: parsedBody,
			});

			if (url.endsWith("/drafts")) {
				return new Response(
					JSON.stringify(makeVersion({ id: "ver-chunk", stagedRowCount: 200 })),
					{ status: 201, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.endsWith("/drafts/ver-chunk/rows")) {
				return new Response(
					JSON.stringify({ versionId: "ver-chunk", stagedRowCount: 250 }),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (url.endsWith("/drafts/ver-chunk/validate")) {
				return new Response(
					JSON.stringify({
						versionId: "ver-chunk",
						versionNumber: 1,
						valid: true,
						totalRows: 250,
						validRowCount: 250,
						issues: [],
						impact: createEmptySchedulePublishImpact(250),
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			throw new Error(`Unexpected fetch URL: ${url}`);
		}) as unknown as typeof fetch;

		const result = await stageAndValidateScheduleCsv({
			idToken: "tok-chunk",
			slug: "pafe",
			festivalShortName: "spring-2026",
			csvText,
			sourceFilename: "large.csv",
			idempotencyKey: "draft-chunk-1",
		});

		expect(calls).toHaveLength(3);
		expect(calls[0].url).toContain("/scheduling/drafts");
		expect(calls[0].contentType).toBe("application/json");
		expect((calls[0].body.rows as unknown[]).length).toBe(200);
		expect(calls[1].url).toContain("/scheduling/drafts/ver-chunk/rows");
		expect(calls[1].contentType).toBe("application/json");
		expect((calls[1].body.rows as unknown[]).length).toBe(50);
		expect(calls[2].url).toContain("/scheduling/drafts/ver-chunk/validate");
		expect(calls[2].contentType).toBe("application/json");
		expect(result.draft?.id).toBe("ver-chunk");
		expect(result.dryRun.valid).toBe(true);
		expect(result.dryRun.totalRows).toBe(250);
	});

	it("shows removed assignments preview, requires checkbox confirmation, and sends confirmRemovedCount on publish", async () => {
		const draft = makeVersion({ id: "ver-4", versionNumber: 4 });
		const removalDryRun: ScheduleDryRunResult = {
			versionId: "ver-4",
			versionNumber: 4,
			valid: true,
			totalRows: 1,
			validRowCount: 1,
			issues: [],
			impact: {
				activePublishedVersionNumber: 3,
				existingAssignmentCount: 2,
				addedCount: 0,
				updatedCount: 1,
				unchangedCount: 0,
				removedCount: 1,
				removedAssignments: [
					{
						registrationId: "reg-dropped",
						studentName: "Cara Dropped",
						className: "Solo Baroque",
						roomName: "Studio B",
						sectionStartLocal: "2026-07-10 10:15",
					},
				],
			},
		};
		const publishedVersion = makeVersion({
			id: "ver-4",
			versionNumber: 4,
			status: "published",
			assignmentCount: 1,
		});

		let publishCall: unknown[] = [];
		apiMocks.stageAndValidateScheduleCsv = async () => ({
			draft,
			dryRun: removalDryRun,
		});
		apiMocks.publishScheduleDraft = async (...args: unknown[]) => {
			publishCall = args;
			return publishedVersion;
		};

		const { root, dispose } = setupAdminPage({
			versions: [
				makeVersion({
					id: "ver-3",
					versionNumber: 3,
					status: "published",
					assignmentCount: 2,
				}),
			],
		});
		await flush();

		fireInput(
			mustByTestId(root, "schedule-csv-textarea"),
			"Registration ID,Section Start,Room\nreg-1,2026-07-10 09:30,Recital Hall",
		);
		fireClick(mustByTestId(root, "run-dry-run-btn"));
		await flush();

		const impactBox = mustByTestId(root, "dry-run-publish-impact");
		expect(textOf(impactBox)).toContain("Publish Impact vs. v3");
		expect(textOf(impactBox)).toContain("Removed: 1");

		const warning = mustByTestId(root, "publish-removal-warning");
		expect(textOf(warning)).toContain("remove 1 existing published assignment");

		const removedTable = mustByTestId(
			root,
			"dry-run-removed-assignments-table",
		);
		expect(textOf(removedTable)).toContain("Cara Dropped (reg-dropped)");
		expect(textOf(removedTable)).toContain("Solo Baroque");
		expect(textOf(removedTable)).toContain("Studio B");

		const publishBtn = mustByTestId(root, "publish-schedule-btn");
		expect(publishBtn.props.disabled).toBe(true);

		const checkbox = mustByTestId(root, "confirm-removals-checkbox");
		fireCheckboxChange(checkbox, true);
		await flush();
		expect(publishBtn.props.disabled).toBe(false);

		fireClick(publishBtn);
		await flush();

		expect(publishCall.slice(0, 4)).toEqual([
			"tok-admin",
			"pafe",
			"spring-2026",
			"ver-4",
		]);
		expect(publishCall[5]).toBe(1);
		dispose();
	});
});
