import {
	formatReportAccompanist,
	REGISTRATION_REPORT_CSV_HEADERS,
	type RegistrationReportResponse,
	type RegistrationReportRole,
	type RegistrationReportRow,
} from "@festival/common";
import { createSignal, For, Show } from "solid-js";
import { Button } from "../components/Button.js";

const ROLE_LABELS: Record<RegistrationReportRole, string> = {
	parent: "Parent",
	teacher: "Teacher",
	accompanist: "Accompanist",
};

function formatLifecycleTimestamp(iso: string): string {
	return new Date(iso).toLocaleString(undefined, {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		timeZoneName: "short",
	});
}

export function triggerCsvBrowserDownload(
	csvText: string,
	filename: string,
): void {
	if (
		typeof document === "undefined" ||
		typeof URL === "undefined" ||
		typeof URL.createObjectURL !== "function"
	) {
		return;
	}
	const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	try {
		const anchor = document.createElement("a");
		anchor.href = url;
		anchor.download = filename;
		anchor.click();
	} finally {
		if (typeof URL.revokeObjectURL === "function") {
			URL.revokeObjectURL(url);
		}
	}
}

export function RegistrationReportControls(props: {
	activeRole: RegistrationReportRole;
	availableRoles: readonly RegistrationReportRole[];
	exporting?: boolean;
	exportError?: string;
	onRoleChange: (role: RegistrationReportRole) => void;
	onDownloadCsv: () => void;
}) {
	return (
		<div
			class="registration-report-controls"
			data-testid="registration-report-controls"
		>
			<Show when={props.availableRoles.length > 1}>
				<div
					class="registration-report-role-tabs"
					role="tablist"
					aria-label="Registration report role"
					data-testid="registration-report-role-switcher"
				>
					<For each={props.availableRoles}>
						{(role) => {
							const active = () => props.activeRole === role;
							return (
								<Button
									type="button"
									variant={active() ? "primary" : "secondary"}
									role="tab"
									aria-selected={active()}
									aria-pressed={active()}
									data-testid={`report-role-tab-${role}`}
									onClick={() => props.onRoleChange(role)}
								>
									{ROLE_LABELS[role]}
								</Button>
							);
						}}
					</For>
				</div>
			</Show>
			<div class="registration-report-export">
				<Button
					type="button"
					variant="secondary"
					disabled={props.exporting}
					data-testid="download-registration-report-csv"
					onClick={() => props.onDownloadCsv()}
				>
					{props.exporting ? "Downloading…" : "Download CSV"}
				</Button>
				<Show when={props.exportError}>
					<p
						class="error-text small-copy"
						role="alert"
						data-testid="registration-report-export-error"
					>
						{props.exportError}
					</p>
				</Show>
			</div>
		</div>
	);
}

function RegistrationReportRowDetails(props: { row: RegistrationReportRow }) {
	const timestamps = () => {
		const entries: Array<{ label: string; value: string }> = [];
		if (props.row.registeredAt) {
			entries.push({
				label: "Registered",
				value: formatLifecycleTimestamp(props.row.registeredAt),
			});
		}
		if (props.row.withdrawnAt) {
			entries.push({
				label: "Withdrawn",
				value: formatLifecycleTimestamp(props.row.withdrawnAt),
			});
		}
		if (props.row.offeredAt) {
			entries.push({
				label: "Offered",
				value: formatLifecycleTimestamp(props.row.offeredAt),
			});
		}
		if (props.row.queuedAt) {
			entries.push({
				label: "Queued",
				value: formatLifecycleTimestamp(props.row.queuedAt),
			});
		}
		return entries;
	};

	return (
		<div
			class="registration-report-details"
			data-testid={`report-row-details-${props.row.registrationId}`}
		>
			<Show when={props.row.teacherName}>
				<p class="small-copy">
					<strong>Teacher:</strong> {props.row.teacherName}
				</p>
			</Show>
			<div class="small-copy">
				<strong>Repertoire:</strong>
				<Show
					when={props.row.repertoireSummary.length > 0}
					fallback={<span class="muted"> None recorded</span>}
				>
					<ul>
						<For each={props.row.repertoireSummary}>
							{(piece) => <li>{piece}</li>}
						</For>
					</ul>
				</Show>
			</div>
			<Show when={timestamps().length > 0}>
				<div class="small-copy">
					<For each={timestamps()}>
						{(entry) => (
							<p class="muted">
								<strong>{entry.label}:</strong> {entry.value}
							</p>
						)}
					</For>
				</div>
			</Show>
		</div>
	);
}

export function RegistrationReportPanel(props: {
	report: RegistrationReportResponse | null;
	activeRole: RegistrationReportRole;
	availableRoles: readonly RegistrationReportRole[];
	loading?: boolean;
	error?: string;
	exporting?: boolean;
	exportError?: string;
	hideControls?: boolean;
	onRoleChange: (role: RegistrationReportRole) => void;
	onDownloadCsv: () => void;
}) {
	const [expandedIds, setExpandedIds] = createSignal<Set<string>>(new Set());
	const rows = () => props.report?.rows ?? [];

	function toggleRow(registrationId: string) {
		setExpandedIds((prev) => {
			const next = new Set(prev);
			if (next.has(registrationId)) next.delete(registrationId);
			else next.add(registrationId);
			return next;
		});
	}

	return (
		<section
			class="registration-report-panel panel"
			data-testid="registration-report-panel"
		>
			<Show when={!props.hideControls}>
				<RegistrationReportControls
					activeRole={props.activeRole}
					availableRoles={props.availableRoles}
					exporting={props.exporting}
					exportError={props.exportError}
					onRoleChange={props.onRoleChange}
					onDownloadCsv={props.onDownloadCsv}
				/>
			</Show>
			<Show when={props.loading}>
				<p role="status">Loading registration report…</p>
			</Show>
			<Show when={props.error}>
				<p class="error-text" role="alert">
					{props.error}
				</p>
			</Show>
			<Show when={!props.loading && !props.error && rows().length === 0}>
				<p class="muted" data-testid="registration-report-empty">
					No registrations found for this {ROLE_LABELS[props.activeRole]} view.
				</p>
			</Show>
			<Show when={!props.loading && !props.error && rows().length > 0}>
				<div class="table-scroll">
					<table
						class="registration-report-table"
						data-testid="registration-report-table"
					>
						<thead>
							<tr>
								<For each={REGISTRATION_REPORT_CSV_HEADERS}>
									{(header) => <th scope="col">{header}</th>}
								</For>
								<th scope="col">Details</th>
							</tr>
						</thead>
						<tbody>
							<For each={rows()}>
								{(row) => {
									const expanded = () => expandedIds().has(row.registrationId);
									return (
										<>
											<tr data-testid={`report-row-${row.registrationId}`}>
												<td>{row.studentName}</td>
												<td>{row.divisionName}</td>
												<td>{row.className}</td>
												<td>{row.statusLabel}</td>
												<td>{formatReportAccompanist(row.accompanistName)}</td>
												<td>{row.classTime}</td>
												<td>{row.room}</td>
												<td>
													<Button
														type="button"
														variant="secondary"
														aria-expanded={expanded()}
														data-testid={`report-row-details-toggle-${row.registrationId}`}
														onClick={() => toggleRow(row.registrationId)}
													>
														{expanded() ? "Hide details" : "Details"}
													</Button>
												</td>
											</tr>
											<Show when={expanded()}>
												<tr>
													<td colSpan={8}>
														<RegistrationReportRowDetails row={row} />
													</td>
												</tr>
											</Show>
										</>
									);
								}}
							</For>
						</tbody>
					</table>
				</div>
			</Show>
		</section>
	);
}
