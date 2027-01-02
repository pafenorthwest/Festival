import {
	createEmptySchedulePublishImpact,
	type ScheduleDryRunResult,
	type ScheduleValidationIssue,
	type ScheduleVersionSummary,
	type ScheduleVersionsResponse,
} from "@festival/common";
import {
	createEffect,
	createResource,
	createSignal,
	on,
	onCleanup,
	Show,
	untrack,
} from "solid-js";
import type { FestivalAppController } from "../app/useFestivalAppController.js";
import { AccessDeniedPanel } from "../components/AccessDeniedPanel.js";
import {
	downloadEligibleRosterCsv,
	getAdminFestival,
	listScheduleVersions,
	publishScheduleDraft,
	ScheduleValidationApiError,
	stageAndValidateScheduleCsv,
} from "../lib/api.js";
import { readSafeResource } from "../lib/readSafeResource.js";
import {
	AssignmentCsvImportPanel,
	EligibleRosterExportPanel,
	PublishedVersionHistoryPanel,
	PublishSchedulePanel,
} from "./FestivalAdminSchedulingPanels.js";
import { triggerCsvBrowserDownload } from "./RegistrationReportPanel.js";

function resolveErrorMessage(err: unknown, fallback: string): string {
	return err instanceof Error && err.message ? err.message : fallback;
}

function generateClientKey(prefix: string): string {
	if (
		typeof crypto !== "undefined" &&
		typeof crypto.randomUUID === "function"
	) {
		return `${prefix}-${crypto.randomUUID()}`;
	}
	return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function extractIssuesFromError(
	err: unknown,
): ScheduleValidationIssue[] | null {
	if (err instanceof ScheduleValidationApiError) return err.issues;
	if (
		typeof err === "object" &&
		err !== null &&
		"issues" in err &&
		Array.isArray((err as { issues?: unknown }).issues)
	) {
		return (err as { issues: ScheduleValidationIssue[] }).issues;
	}
	return null;
}

export function FestivalAdminSchedulingPage(props: {
	app: FestivalAppController;
	slug: string;
	festivalSlug: string;
}) {
	const [festival] = createResource(
		() => {
			const user = props.app.firebaseUser();
			return props.app.isAdminMember() && user
				? ([props.slug, props.festivalSlug, user] as const)
				: null;
		},
		async ([slug, festivalSlug, user]) =>
			getAdminFestival(await user.getIdToken(), slug, festivalSlug),
	);
	const readyFestival = () =>
		festival.loading ? undefined : readSafeResource(festival);

	const [versionsData, setVersionsData] =
		createSignal<ScheduleVersionsResponse | null>(null);
	const [isLoadingVersions, setIsLoadingVersions] = createSignal(false);
	const [versionsError, setVersionsError] = createSignal<string | null>(null);

	const [isExporting, setIsExporting] = createSignal(false);
	const [exportError, setExportError] = createSignal<string | null>(null);
	const [exportStatus, setExportStatus] = createSignal<string | null>(null);

	const [csvText, setCsvText] = createSignal("");
	const [sourceFilename, setSourceFilename] = createSignal<string | null>(null);
	const [isValidating, setIsValidating] = createSignal(false);
	const [validationError, setValidationError] = createSignal<string | null>(
		null,
	);
	const [activeDraft, setActiveDraft] =
		createSignal<ScheduleVersionSummary | null>(null);
	const [dryRun, setDryRun] = createSignal<ScheduleDryRunResult | null>(null);
	const [publishIdempotencyKey, setPublishIdempotencyKey] = createSignal<
		string | null
	>(null);

	const [isPublishing, setIsPublishing] = createSignal(false);
	const [publishError, setPublishError] = createSignal<string | null>(null);
	const [publishStatus, setPublishStatus] = createSignal<string | null>(null);
	const [publishedDraftId, setPublishedDraftId] = createSignal<string | null>(
		null,
	);
	const [confirmRemovals, setConfirmRemovals] = createSignal(false);

	let loadRequestId = 0;
	let routeGeneration = 0;
	onCleanup(() => {
		loadRequestId += 1;
		routeGeneration += 1;
	});

	function clearDryRunState() {
		setActiveDraft(null);
		setDryRun(null);
		setPublishIdempotencyKey(null);
		setValidationError(null);
		setPublishError(null);
		setPublishStatus(null);
		setPublishedDraftId(null);
		setConfirmRemovals(false);
	}

	async function loadVersions() {
		const user = props.app.firebaseUser();
		if (!user) return;
		const { slug, festivalSlug } = props;
		const requestId = ++loadRequestId;
		setIsLoadingVersions(true);
		setVersionsError(null);
		try {
			const token = await user.getIdToken();
			if (requestId !== loadRequestId) return;
			const response = await listScheduleVersions(token, slug, festivalSlug);
			if (requestId !== loadRequestId) return;
			setVersionsData(response);
		} catch (err) {
			if (requestId !== loadRequestId) return;
			setVersionsError(
				resolveErrorMessage(err, "Could not load schedule version history."),
			);
		} finally {
			if (requestId === loadRequestId) setIsLoadingVersions(false);
		}
	}

	createEffect(
		on(
			() => [props.slug, props.festivalSlug] as const,
			() => {
				loadRequestId += 1;
				routeGeneration += 1;
				setVersionsData(null);
				setVersionsError(null);
				setExportError(null);
				setExportStatus(null);
				setCsvText("");
				setSourceFilename(null);
				setIsValidating(false);
				setIsPublishing(false);
				clearDryRunState();
			},
			{ defer: true },
		),
	);

	createEffect(() => {
		if (readyFestival()) untrack(() => void loadVersions());
	});

	async function handleDownloadRoster() {
		const user = props.app.firebaseUser();
		if (!user) return;
		setIsExporting(true);
		setExportError(null);
		setExportStatus(null);
		try {
			const token = await user.getIdToken();
			const result = await downloadEligibleRosterCsv(
				token,
				props.slug,
				props.festivalSlug,
			);
			triggerCsvBrowserDownload(result.csv, result.filename);
			setExportStatus(`Downloaded ${result.filename}.`);
		} catch (err) {
			setExportError(
				resolveErrorMessage(err, "Could not download eligible roster CSV."),
			);
		} finally {
			setIsExporting(false);
		}
	}

	async function handleFileSelected(file: File | undefined) {
		if (!file) return;
		clearDryRunState();
		setSourceFilename(file.name);
		try {
			setCsvText(await file.text());
		} catch (err) {
			setValidationError(
				resolveErrorMessage(err, "Could not read selected CSV file."),
			);
		}
	}

	async function handleDryRun() {
		const user = props.app.firebaseUser();
		if (!user) return;
		const generation = routeGeneration;
		const { slug, festivalSlug } = props;
		setIsValidating(true);
		setValidationError(null);
		setPublishError(null);
		setPublishStatus(null);
		setPublishedDraftId(null);
		setConfirmRemovals(false);
		try {
			const token = await user.getIdToken();
			if (generation !== routeGeneration) return;
			const result = await stageAndValidateScheduleCsv({
				idToken: token,
				slug,
				festivalShortName: festivalSlug,
				csvText: csvText(),
				sourceFilename: sourceFilename(),
				idempotencyKey: generateClientKey("draft"),
			});
			if (generation !== routeGeneration) return;
			setActiveDraft(result.draft);
			setDryRun(result.dryRun);
			setPublishIdempotencyKey(
				result.draft ? generateClientKey(`publish-${result.draft.id}`) : null,
			);
		} catch (err) {
			if (generation !== routeGeneration) return;
			setActiveDraft(null);
			setDryRun(null);
			setPublishIdempotencyKey(null);
			setValidationError(
				resolveErrorMessage(err, "Could not run dry-run validation."),
			);
		} finally {
			if (generation === routeGeneration) setIsValidating(false);
		}
	}

	const pendingRemovedCount = () => {
		const result = dryRun();
		return result?.valid ? result.impact.removedCount : 0;
	};

	const canPublish = () => {
		const result = dryRun();
		const draft = activeDraft();
		const removedCount = result?.impact.removedCount ?? 0;
		const removalsConfirmed = removedCount === 0 || confirmRemovals();
		return Boolean(
			result &&
				draft &&
				result.valid &&
				result.validRowCount > 0 &&
				removalsConfirmed &&
				publishedDraftId() !== draft.id &&
				!isPublishing() &&
				!isValidating(),
		);
	};

	async function handlePublish() {
		const user = props.app.firebaseUser();
		const draft = activeDraft();
		const currentDryRun = dryRun();
		if (!user || !draft || !currentDryRun || !canPublish()) return;
		const generation = routeGeneration;
		const { slug, festivalSlug } = props;
		setIsPublishing(true);
		setPublishError(null);
		setPublishStatus(null);
		try {
			const token = await user.getIdToken();
			if (generation !== routeGeneration) return;
			const published = await publishScheduleDraft(
				token,
				slug,
				festivalSlug,
				draft.id,
				publishIdempotencyKey() ?? undefined,
				currentDryRun.impact.removedCount,
			);
			if (generation !== routeGeneration) return;
			setPublishedDraftId(draft.id);
			setPublishStatus(
				`Published schedule version v${published.versionNumber} (${published.assignmentCount} assignments).`,
			);
			await loadVersions();
		} catch (err) {
			if (generation !== routeGeneration) return;
			const issues = extractIssuesFromError(err);
			if (issues && issues.length > 0) {
				setDryRun((prev) =>
					prev
						? { ...prev, valid: false, issues }
						: {
								versionId: draft.id,
								versionNumber: draft.versionNumber,
								valid: false,
								totalRows: issues.length,
								validRowCount: 0,
								issues,
								impact: createEmptySchedulePublishImpact(),
							},
				);
			}
			setPublishError(
				resolveErrorMessage(err, "Could not publish schedule version."),
			);
		} finally {
			if (generation === routeGeneration) setIsPublishing(false);
		}
	}

	const timezoneLabel = () => versionsData()?.timezone ?? "festival timezone";

	return (
		<Show
			when={props.app.isAdminMember()}
			fallback={
				<AccessDeniedPanel message="Only Admin members can manage festival scheduling." />
			}
		>
			<Show when={festival.loading}>
				<section class="panel">
					<p class="muted">Loading festival scheduling.</p>
				</section>
			</Show>
			<Show when={festival.error}>
				<section class="panel">
					<p role="alert">Festival not found.</p>
				</section>
			</Show>
			<Show when={readyFestival()}>
				<section class="panel flow-panel">
					<header class="admin-page-header">
						<div>
							<h2>{readyFestival()?.festival.name} scheduling</h2>
							<p>
								Export eligible Solo &amp; Concerto rosters, dry-run assignment
								CSVs, and publish schedule versions.
							</p>
						</div>
					</header>

					<EligibleRosterExportPanel
						isExporting={isExporting()}
						exportStatus={exportStatus()}
						exportError={exportError()}
						onDownload={() => void handleDownloadRoster()}
					/>

					<AssignmentCsvImportPanel
						timezone={versionsData()?.timezone}
						timezoneLabel={timezoneLabel()}
						csvText={csvText()}
						isValidating={isValidating()}
						validationError={validationError()}
						dryRun={dryRun()}
						onFileSelected={(file) => void handleFileSelected(file)}
						onCsvTextChange={(value) => {
							setCsvText(value);
							clearDryRunState();
						}}
						onRunDryRun={() => void handleDryRun()}
					/>

					<PublishSchedulePanel
						canPublish={canPublish()}
						isPublishing={isPublishing()}
						removedCount={pendingRemovedCount()}
						confirmRemovals={confirmRemovals()}
						onConfirmRemovalsChange={setConfirmRemovals}
						publishStatus={publishStatus()}
						publishError={publishError()}
						onPublish={() => void handlePublish()}
					/>

					<PublishedVersionHistoryPanel
						versions={versionsData()?.versions ?? []}
						isLoading={isLoadingVersions()}
						error={versionsError()}
						onRetry={() => void loadVersions()}
					/>
				</section>
			</Show>
		</Show>
	);
}
