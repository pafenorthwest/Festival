import {
	SCHEDULE_ASSIGNMENT_CSV_HEADERS,
	type ScheduleDryRunResult,
	type ScheduleValidationIssue,
	type ScheduleVersionStatus,
	type ScheduleVersionSummary,
} from "@festival/common";
import { For, Show } from "solid-js";
import { Button } from "../components/Button.js";

function formatTimestamp(iso: string | null): string {
	if (!iso) return "—";
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return iso;
	return date.toLocaleString(undefined, {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		timeZoneName: "short",
	});
}

function statusBadgeClass(status: ScheduleVersionStatus): string {
	if (status === "published") return "badge-active";
	if (status === "superseded") return "badge-neutral";
	return "badge-warning";
}

function DryRunIssuesTable(props: {
	issues: readonly ScheduleValidationIssue[];
}) {
	return (
		<div class="table-scroll" data-testid="dry-run-issues-table">
			<table class="data-table">
				<thead>
					<tr>
						<th>Row</th>
						<th>Registration ID</th>
						<th>Field</th>
						<th>Message</th>
					</tr>
				</thead>
				<tbody>
					<For each={props.issues}>
						{(issue) => (
							<tr>
								<td>{issue.rowNumber}</td>
								<td>{issue.registrationId ?? "—"}</td>
								<td>{issue.field}</td>
								<td>{issue.message}</td>
							</tr>
						)}
					</For>
				</tbody>
			</table>
		</div>
	);
}

export function DryRunValidationReport(props: {
	result: ScheduleDryRunResult;
}) {
	return (
		<div class="flow-panel" data-testid="dry-run-summary">
			<p>
				<span
					class={`badge ${props.result.valid ? "badge-active" : "badge-rejected"}`}
				>
					{props.result.valid ? "Valid" : "Invalid"}
				</span>{" "}
				Total rows: {props.result.totalRows} · Valid rows:{" "}
				{props.result.validRowCount} · Issues: {props.result.issues.length}
			</p>
			<Show when={props.result.issues.length > 0}>
				<DryRunIssuesTable issues={props.result.issues} />
			</Show>
		</div>
	);
}

export function EligibleRosterExportPanel(props: {
	isExporting: boolean;
	exportStatus: string | null;
	exportError: string | null;
	onDownload: () => void;
}) {
	return (
		<section class="panel flow-panel" aria-labelledby="roster-export-h3">
			<h3 id="roster-export-h3">1. Eligible Roster Export</h3>
			<p class="muted">
				Exports registered Solo &amp; Concerto entries only. Ensembles are
				excluded, and no birth dates or payment data are included.
			</p>
			<div>
				<Button
					type="button"
					variant="secondary"
					disabled={props.isExporting}
					data-testid="download-eligible-roster-btn"
					onClick={() => props.onDownload()}
				>
					{props.isExporting ? "Downloading…" : "Download Eligible Roster CSV"}
				</Button>
			</div>
			<Show when={props.exportStatus}>
				<p class="banner status-banner" role="status">
					{props.exportStatus}
				</p>
			</Show>
			<Show when={props.exportError}>
				<p class="banner error-banner" role="alert">
					{props.exportError}
				</p>
			</Show>
		</section>
	);
}

export function AssignmentCsvImportPanel(props: {
	timezoneLabel: string;
	csvText: string;
	isValidating: boolean;
	validationError: string | null;
	dryRun: ScheduleDryRunResult | null;
	onFileSelected: (file: File | undefined) => void;
	onCsvTextChange: (value: string) => void;
	onRunDryRun: () => void;
}) {
	return (
		<section class="panel flow-panel" aria-labelledby="csv-dry-run-h3">
			<h3 id="csv-dry-run-h3">2. Assignment CSV Import &amp; Dry Run</h3>
			<p class="muted">
				Required headers:{" "}
				<code>{SCHEDULE_ASSIGNMENT_CSV_HEADERS.join(",")}</code>. Use local
				festival time such as <code>2026-05-02 09:30</code> (
				{props.timezoneLabel}).
			</p>
			<label class="field">
				<span>Upload assignment CSV file</span>
				<input
					type="file"
					accept=".csv,text/csv"
					data-testid="schedule-csv-file-input"
					onChange={(e) => props.onFileSelected(e.currentTarget.files?.[0])}
				/>
			</label>
			<label class="field">
				<span>Or paste assignment CSV text</span>
				<textarea
					rows={6}
					placeholder="Registration ID,Section Start,Room&#10;reg-101,2026-05-02 09:30,Recital Hall"
					data-testid="schedule-csv-textarea"
					value={props.csvText}
					onInput={(e) => props.onCsvTextChange(e.currentTarget.value)}
				/>
			</label>
			<div>
				<Button
					type="button"
					disabled={props.isValidating || !props.csvText.trim()}
					data-testid="run-dry-run-btn"
					onClick={() => props.onRunDryRun()}
				>
					{props.isValidating ? "Validating…" : "Run Dry-Run Validation"}
				</Button>
			</div>
			<Show when={props.validationError}>
				<p class="banner error-banner" role="alert">
					{props.validationError}
				</p>
			</Show>
			<Show when={props.dryRun}>
				{(result) => <DryRunValidationReport result={result()} />}
			</Show>
		</section>
	);
}

export function PublishSchedulePanel(props: {
	canPublish: boolean;
	isPublishing: boolean;
	publishStatus: string | null;
	publishError: string | null;
	onPublish: () => void;
}) {
	return (
		<section class="panel flow-panel" aria-labelledby="publish-h3">
			<h3 id="publish-h3">3. Explicit Publication</h3>
			<p class="muted">
				Publishing re-validates all staged assignments atomically and supersedes
				any previously published schedule version.
			</p>
			<div>
				<Button
					type="button"
					disabled={!props.canPublish}
					data-testid="publish-schedule-btn"
					onClick={() => props.onPublish()}
				>
					{props.isPublishing ? "Publishing…" : "Publish Schedule Version"}
				</Button>
			</div>
			<Show when={props.publishStatus}>
				<p class="banner status-banner" role="status">
					{props.publishStatus}
				</p>
			</Show>
			<Show when={props.publishError}>
				<p class="banner error-banner" role="alert">
					{props.publishError}
				</p>
			</Show>
		</section>
	);
}

function VersionHistoryTable(props: {
	versions: readonly ScheduleVersionSummary[];
	isLoading: boolean;
}) {
	return (
		<Show
			when={!props.isLoading}
			fallback={<p class="muted">Loading schedule versions…</p>}
		>
			<Show
				when={props.versions.length > 0}
				fallback={
					<p class="muted">
						No schedule versions yet. Run a dry-run validation and publish to
						create version 1.
					</p>
				}
			>
				<div class="table-scroll" data-testid="schedule-versions-table">
					<table class="data-table">
						<thead>
							<tr>
								<th>Version</th>
								<th>Status</th>
								<th>Assignments</th>
								<th>Source File</th>
								<th>Published</th>
								<th>Superseded</th>
							</tr>
						</thead>
						<tbody>
							<For each={props.versions}>
								{(version) => (
									<tr>
										<td>v{version.versionNumber}</td>
										<td>
											<span class={`badge ${statusBadgeClass(version.status)}`}>
												{version.status}
											</span>
										</td>
										<td>{version.assignmentCount}</td>
										<td>{version.sourceFilename ?? "Pasted CSV"}</td>
										<td>{formatTimestamp(version.publishedAt)}</td>
										<td>{formatTimestamp(version.supersededAt)}</td>
									</tr>
								)}
							</For>
						</tbody>
					</table>
				</div>
			</Show>
		</Show>
	);
}

export function PublishedVersionHistoryPanel(props: {
	versions: readonly ScheduleVersionSummary[];
	isLoading: boolean;
	error: string | null;
	onRetry: () => void;
}) {
	return (
		<section class="panel flow-panel" aria-labelledby="history-h3">
			<h3 id="history-h3">4. Published Version History</h3>
			<Show when={props.error}>
				<div class="banner error-banner" role="alert">
					<p>{props.error}</p>
					<Button type="button" onClick={() => props.onRetry()}>
						Try again
					</Button>
				</div>
			</Show>
			<VersionHistoryTable
				versions={props.versions}
				isLoading={props.isLoading}
			/>
		</section>
	);
}
