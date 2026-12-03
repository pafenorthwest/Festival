import {
	type FestivalSummary,
	formatReportAccompanist,
	type RegistrationReportResponse,
	type RegistrationReportRole,
	SCHEDULE_NOT_YET_AVAILABLE,
} from "@festival/common";
import {
	createMemo,
	createSignal,
	For,
	onCleanup,
	onMount,
	Show,
} from "solid-js";
import type { FestivalAppController } from "../app/useFestivalAppController.js";
import { Button } from "../components/Button.js";
import { ConfirmActionDialog } from "../components/ConfirmActionDialog.js";
import { CUSTOMER_HELP_TEXT, HelpTooltip } from "../components/HelpTooltip.js";
import { useOptionalCustomerIdentity } from "../domains/customer/CustomerIdentityContext.js";
import {
	discardCustomerClassRegistration,
	downloadCustomerRegistrationReportCsv,
	getCustomerRegistrationReport,
	getPublicDivisions,
	getPublicOrganizationLanding,
	listCustomerClassRegistrations,
	withdrawCustomerClassRegistration,
} from "../lib/api.js";
import { CustomerAccountPageLayout } from "./CustomerAccountPageLayout.js";
import { PurchasedRegistrationEditHelp } from "./PurchasedRegistrationEditHelp.js";
import { PurchasedRegistrationEditor } from "./PurchasedRegistrationEditor.js";
import {
	buildCompleteOfferHref,
	buildRegistrationActionCopy,
	buildResumeDraftHref,
	canDiscardRegistration,
	canEditPurchasedRegistration,
	canWithdrawRegistration,
	formatPurchasedCutoff,
	getRegistrationCanonicalState,
	getRegistrationId,
	groupPurchasedRegistrations,
	hasBlockingCheckout,
	isVisibleFamilyRegistration,
	purchasedRegistrationReadOnlyReason,
	type RegistrationLifecycleItem,
} from "./PurchasedRegistrationHelpers.js";
import {
	RegistrationReportControls,
	RegistrationReportPanel,
	triggerCsvBrowserDownload,
} from "./RegistrationReportPanel.js";

type PendingLifecycleAction = {
	action: "withdraw" | "discard";
	registration: RegistrationLifecycleItem;
};

function formatPaidAt(paidAtIso: string | null): string {
	if (!paidAtIso) return "Payment date unavailable";
	return new Date(paidAtIso).toLocaleString(undefined, {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		timeZoneName: "short",
	});
}

function pieceDuration(seconds: number): string {
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function RegistrationStatusBadge(props: {
	registration: RegistrationLifecycleItem;
}) {
	const state = () => getRegistrationCanonicalState(props.registration);
	return (
		<>
			<Show when={state() === "registered"}>
				<span class="badge badge-success" data-testid="placed-confirmed-badge">
					Placed / Confirmed
				</span>
			</Show>
			<Show when={state() === "waitlist"}>
				<Show
					when={props.registration.paidAtIso}
					fallback={
						<span class="badge badge-neutral" data-testid="waitlist-badge">
							Waitlist
						</span>
					}
				>
					<span class="inline-help-row">
						<span
							class="badge badge-neutral"
							data-testid="paid-waitlisted-badge"
						>
							Waitlisted (Paid)
						</span>
						<HelpTooltip
							id={`paid-waitlisted-help-${props.registration.entitlement.id}`}
							label="About Waitlisted (Paid) status"
							text={CUSTOMER_HELP_TEXT.paidWaitlist}
						/>
					</span>
				</Show>
			</Show>
			<Show when={state() === "available_for_registration"}>
				<span
					class="badge badge-warning"
					data-testid="available-for-registration-badge"
				>
					Available for registration
				</span>
			</Show>
			<Show when={state() === "withdrawn"}>
				<span class="badge badge-inactive" data-testid="withdrawn-badge">
					Withdrawn
				</span>
			</Show>
			<Show when={state() === "draft"}>
				<span class="badge badge-neutral" data-testid="draft-badge">
					Draft
				</span>
			</Show>
		</>
	);
}

function RegistrationRowActions(props: {
	slug: string;
	registration: RegistrationLifecycleItem;
	festivalShortName: string;
	canEdit: boolean;
	nowMs: number;
	orgTimezone?: string;
	onSelect: (id: string) => void;
	onAction: (
		action: "withdraw" | "discard",
		reg: RegistrationLifecycleItem,
	) => void;
}) {
	const state = () => getRegistrationCanonicalState(props.registration);
	const regId = () => getRegistrationId(props.registration);
	const blocked = () => hasBlockingCheckout(props.registration);
	const lifecycleAction = (): "withdraw" | "discard" | null =>
		canWithdrawRegistration(props.registration)
			? "withdraw"
			: canDiscardRegistration(props.registration)
				? "discard"
				: null;

	return (
		<div class="registration-row-actions">
			<Show
				when={
					state() === "available_for_registration" && props.festivalShortName
				}
			>
				<a
					class="button"
					data-testid="complete-registration-link"
					href={buildCompleteOfferHref(
						props.slug,
						props.festivalShortName,
						props.registration.entitlement.festivalClassId,
						regId(),
					)}
				>
					Complete registration
				</a>
			</Show>
			<Show when={state() === "draft" && props.festivalShortName}>
				<a
					class="button secondary-button"
					data-testid="resume-draft-link"
					href={buildResumeDraftHref(
						props.slug,
						props.festivalShortName,
						props.registration.entitlement.festivalClassId,
					)}
				>
					Resume
				</a>
			</Show>
			<Show when={state() !== "draft"}>
				<Show
					when={props.canEdit}
					fallback={
						<>
							<Button
								type="button"
								variant="secondary"
								onClick={() => props.onSelect(regId())}
							>
								View details
							</Button>
							<span class="muted small-copy">
								{purchasedRegistrationReadOnlyReason(
									props.registration,
									props.nowMs,
								)}
							</span>
						</>
					}
				>
					<div class="registration-edit-action">
						<Button
							type="button"
							variant="secondary"
							onClick={() => props.onSelect(regId())}
						>
							Edit
						</Button>
						<Show when={state() === "registered"}>
							<PurchasedRegistrationEditHelp
								id={`registration-${props.registration.entitlement.id}-edit-help`}
							/>
						</Show>
					</div>
					<Show when={state() === "registered"}>
						<span class="muted small-copy">
							Edits close{" "}
							{formatPurchasedCutoff(
								props.registration.metadataEditCutoffIso,
								props.orgTimezone,
							)}
						</span>
					</Show>
				</Show>
			</Show>
			<Show when={lifecycleAction()}>
				{(action) => (
					<>
						<Button
							type="button"
							variant="secondary"
							disabled={blocked()}
							data-testid={
								action() === "discard"
									? "discard-draft-button"
									: "withdraw-registration-button"
							}
							onClick={() => props.onAction(action(), props.registration)}
						>
							{action() === "discard" ? "Discard draft" : "Withdraw"}
						</Button>
						<Show when={blocked()}>
							<span class="muted small-copy">
								{
									buildRegistrationActionCopy(action(), props.registration)
										.blockingMessage
								}
							</span>
						</Show>
					</>
				)}
			</Show>
		</div>
	);
}

export function CustomerAccountClassesPage(props: {
	slug: string;
	app?: FestivalAppController;
}) {
	const customerIdentity = useOptionalCustomerIdentity();
	const [registrations, setRegistrations] = createSignal<
		RegistrationLifecycleItem[]
	>([]);
	const [festivals, setFestivals] = createSignal<FestivalSummary[]>([]);
	const [divisions, setDivisions] = createSignal(new Map<string, string>());
	const [festivalFilter, setFestivalFilter] = createSignal("");
	const [selectedId, setSelectedId] = createSignal("");
	const [pendingAction, setPendingAction] =
		createSignal<PendingLifecycleAction | null>(null);
	const [actionBusy, setActionBusy] = createSignal(false);
	const [actionError, setActionError] = createSignal("");
	const [loading, setLoading] = createSignal(true);
	const [error, setError] = createSignal("");
	const [contextError, setContextError] = createSignal("");
	const [notice, setNotice] = createSignal("");
	const [now, setNow] = createSignal(Date.now());
	const [activeRole, setActiveRole] =
		createSignal<RegistrationReportRole>("parent");
	const [report, setReport] = createSignal<RegistrationReportResponse | null>(
		null,
	);
	const [knownAvailableRoles, setKnownAvailableRoles] = createSignal<
		readonly RegistrationReportRole[]
	>(["parent"]);
	const [knownReportFestivals, setKnownReportFestivals] = createSignal<
		Record<string, { name: string; shortName: string }>
	>({});
	const [reportLoading, setReportLoading] = createSignal(false);
	const [reportError, setReportError] = createSignal("");
	const [exportingCsv, setExportingCsv] = createSignal(false);
	const [exportError, setExportError] = createSignal("");
	let reportRequestSeq = 0;

	const festivalById = createMemo(
		() => new Map(festivals().map((f) => [f.id, f])),
	);
	const availableRoles = createMemo<readonly RegistrationReportRole[]>(
		() => report()?.availableRoles ?? knownAvailableRoles(),
	);
	const reportRowById = createMemo(
		() =>
			new Map((report()?.rows ?? []).map((row) => [row.registrationId, row])),
	);
	const festivalChoices = createMemo(() => [
		...new Set([
			...registrations().map((reg) => reg.entitlement.festivalId),
			...Object.keys(knownReportFestivals()),
			...(report()?.rows ?? []).map((row) => row.festivalId),
		]),
	]);
	const resolveFestivalShortName = (festivalId: string) =>
		festivalId
			? (festivalById().get(festivalId)?.shortName ??
				report()?.rows.find((row) => row.festivalId === festivalId)
					?.festivalShortName ??
				knownReportFestivals()[festivalId]?.shortName)
			: undefined;
	const festivalNameForId = (id: string) =>
		festivalById().get(id)?.name ??
		report()?.rows.find((row) => row.festivalId === id)?.festivalName ??
		knownReportFestivals()[id]?.name ??
		"Festival details unavailable";
	const groups = createMemo(() =>
		groupPurchasedRegistrations(registrations(), festivalFilter()),
	);
	const activeRegistration = () =>
		registrations().find((reg) => getRegistrationId(reg) === selectedId());
	const divisionName = (reg: RegistrationLifecycleItem) =>
		divisions().get(reg.festivalClass?.divisionId ?? "") ??
		"Division details unavailable";
	const festivalShortNameFor = (reg: RegistrationLifecycleItem) =>
		festivalById().get(reg.entitlement.festivalId)?.shortName ??
		reg.entitlement.festivalShortName ??
		"";
	const canEdit = (reg: RegistrationLifecycleItem) =>
		festivalById().has(reg.entitlement.festivalId) &&
		canEditPurchasedRegistration(reg, now());

	onMount(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1000);
		onCleanup(() => window.clearInterval(timer));
	});

	async function reloadRegistrations() {
		const response = await listCustomerClassRegistrations(props.slug);
		setRegistrations(
			(response.registrations as RegistrationLifecycleItem[]).filter(
				isVisibleFamilyRegistration,
			),
		);
		if (customerIdentity?.pendingCheckout.ownerSlug() === props.slug) {
			void customerIdentity.pendingCheckout.refresh();
		}
	}

	async function reloadReport(
		role?: RegistrationReportRole,
		festivalShortName = resolveFestivalShortName(festivalFilter()),
	) {
		const requestId = ++reportRequestSeq;
		setReportLoading(true);
		setReportError("");
		try {
			const next = await getCustomerRegistrationReport(props.slug, {
				role,
				festivalShortName,
			});
			if (requestId !== reportRequestSeq) return;
			setReport(next);
			setKnownAvailableRoles(next.availableRoles);
			if (next.rows.length > 0) {
				setKnownReportFestivals((prev) => {
					const updated = { ...prev };
					for (const row of next.rows) {
						updated[row.festivalId] = {
							name: row.festivalName,
							shortName: row.festivalShortName,
						};
					}
					return updated;
				});
			}
			if (next.role !== activeRole()) setActiveRole(next.role);
		} catch (cause) {
			if (requestId !== reportRequestSeq) return;
			setReportError(
				cause instanceof Error
					? cause.message
					: "Registration report could not be loaded.",
			);
		} finally {
			if (requestId === reportRequestSeq) {
				setReportLoading(false);
			}
		}
	}

	async function loadClasses() {
		setLoading(true);
		setError("");
		setContextError("");
		const results = await Promise.allSettled([
			reloadRegistrations(),
			getPublicOrganizationLanding(props.slug).then((r) =>
				setFestivals(r.festivals),
			),
			getPublicDivisions(props.slug).then((r) =>
				setDivisions(new Map(r.divisions.map((d) => [d.id, d.displayName]))),
			),
			reloadReport(undefined, resolveFestivalShortName(festivalFilter())),
		]);
		if (results[0].status === "rejected" && !report())
			setError("Purchased classes could not be loaded. Please try again.");
		if (results[1].status === "rejected" || results[2].status === "rejected")
			setContextError(
				"Some festival details could not be loaded. Refresh to retry; your purchased classes are still shown.",
			);
		setLoading(false);
	}

	function handleRoleChange(nextRole: RegistrationReportRole) {
		if (nextRole === activeRole()) return;
		setActiveRole(nextRole);
		setExportError("");
		void reloadReport(nextRole, resolveFestivalShortName(festivalFilter()));
	}

	function handleFestivalFilterChange(nextId: string) {
		setFestivalFilter(nextId);
		setExportError("");
		void reloadReport(activeRole(), resolveFestivalShortName(nextId));
	}

	async function handleDownloadCsv() {
		if (exportingCsv()) return;
		setExportingCsv(true);
		setExportError("");
		try {
			const { csvText, filename } = await downloadCustomerRegistrationReportCsv(
				props.slug,
				{
					role: activeRole(),
					festivalShortName: resolveFestivalShortName(festivalFilter()),
				},
			);
			triggerCsvBrowserDownload(csvText, filename);
		} catch (cause) {
			setExportError(
				cause instanceof Error
					? cause.message
					: "CSV export failed. Please try again.",
			);
		} finally {
			setExportingCsv(false);
		}
	}

	function openConfirmAction(
		action: "withdraw" | "discard",
		registration: RegistrationLifecycleItem,
	) {
		setActionError("");
		setPendingAction({ action, registration });
	}

	async function confirmPendingAction(csrfToken: string) {
		const current = pendingAction();
		if (!current || actionBusy()) return;
		setActionBusy(true);
		setActionError("");
		const regId = getRegistrationId(current.registration);
		try {
			if (current.action === "discard") {
				await discardCustomerClassRegistration(
					props.slug,
					regId,
					{},
					csrfToken,
				);
				setNotice("Draft registration discarded.");
			} else {
				await withdrawCustomerClassRegistration(
					props.slug,
					regId,
					{},
					csrfToken,
				);
				setNotice("Registration withdrawn.");
			}
			setPendingAction(null);
			await reloadRegistrations();
			void reloadReport(
				activeRole(),
				resolveFestivalShortName(festivalFilter()),
			);
		} catch (cause) {
			setActionError(
				cause instanceof Error
					? cause.message
					: "Action could not be completed. Please try again.",
			);
			try {
				await reloadRegistrations();
			} catch {
				/* Keep the action error visible if refresh also fails. */
			}
		} finally {
			setActionBusy(false);
		}
	}

	return (
		<CustomerAccountPageLayout
			slug={props.slug}
			onAuthenticated={() => void loadClasses()}
		>
			{(session) => (
				<div class="purchased-registrations" aria-live="polite">
					<Show
						when={activeRegistration()}
						fallback={
							<>
								<header class="parent-page-heading">
									<p class="eyebrow">Your family’s class registrations</p>
									<h1>My Registrations</h1>
									<p class="muted">
										Manage waitlists, available offers, drafts, and confirmed
										classes.
									</p>
								</header>
								<Show when={notice()}>
									<p class="parent-note" role="status">
										{notice()}
									</p>
								</Show>
								<Show when={loading()}>
									<p role="status">Loading your purchased classes…</p>
								</Show>
								<Show when={error()}>
									<p class="error-text" role="alert">
										{error()}
									</p>
								</Show>
								<Show when={contextError()}>
									<p class="parent-note" role="status">
										{contextError()}
									</p>
								</Show>
								<Show when={error() || contextError()}>
									<Button
										type="button"
										variant="secondary"
										onClick={() => void loadClasses()}
									>
										Refresh registrations
									</Button>
								</Show>
								<Show when={!loading()}>
									<RegistrationReportControls
										activeRole={activeRole()}
										availableRoles={availableRoles()}
										exporting={exportingCsv()}
										exportError={exportError()}
										onRoleChange={handleRoleChange}
										onDownloadCsv={() => void handleDownloadCsv()}
									/>
								</Show>
								<Show when={festivalChoices().length > 0}>
									<div class="purchased-registration-filters">
										<label class="field" for="purchased-festival-filter">
											<span>Festival</span>
											<select
												id="purchased-festival-filter"
												value={festivalFilter()}
												onChange={(e) =>
													handleFestivalFilterChange(e.currentTarget.value)
												}
											>
												<option value="">All festivals</option>
												<For each={festivalChoices()}>
													{(id) => (
														<option value={id}>{festivalNameForId(id)}</option>
													)}
												</For>
											</select>
										</label>
									</div>
								</Show>
								<Show
									when={
										!loading() &&
										(report() || reportError() || activeRole() !== "parent")
									}
								>
									<RegistrationReportPanel
										report={report()?.role === activeRole() ? report() : null}
										activeRole={activeRole()}
										availableRoles={availableRoles()}
										loading={reportLoading()}
										error={reportError()}
										hideControls={true}
										onRoleChange={handleRoleChange}
										onDownloadCsv={() => void handleDownloadCsv()}
									/>
								</Show>
								<Show
									when={
										activeRole() === "parent" &&
										!loading() &&
										!error() &&
										registrations().length === 0 &&
										!(report()?.rows.length ?? 0)
									}
								>
									<p>No purchased classes found.</p>
								</Show>
								<Show
									when={activeRole() === "parent" && registrations().length > 0}
								>
									<For each={groups()}>
										{(group) => (
											<details class="registration-group panel" open>
												<summary>
													<strong>{group.name}</strong>
													<span class="muted">
														{group.registrations.length} registration
														{group.registrations.length === 1 ? "" : "s"}
													</span>
												</summary>
												<div class="registration-group-content">
													<For each={group.registrations}>
														{(registration) => (
															<article class="registration-row">
																<div class="registration-row-main">
																	<p class="eyebrow">
																		{festivalById().get(
																			registration.entitlement.festivalId,
																		)?.name ??
																			"Festival details unavailable"}{" "}
																		· {divisionName(registration)}
																	</p>
																	<div class="parent-inline">
																		<h2>
																			{registration.festivalClass
																				?.displayName ?? "Festival Class"}
																		</h2>
																		<RegistrationStatusBadge
																			registration={registration}
																		/>
																	</div>
																	<p>
																		Teacher:{" "}
																		{registration.metadata?.teacherName ??
																			"Historical name unavailable"}
																	</p>
																	<Show when={registration.festivalClass}>
																		<p class="muted">
																			Ages{" "}
																			{registration.festivalClass?.minimumAge}–
																			{registration.festivalClass?.maximumAge}
																		</p>
																	</Show>
																	<Show
																		when={
																			registration.metadata?.repertoireJson
																				.length
																		}
																		fallback={
																			<p class="muted">
																				Repertoire details unavailable
																			</p>
																		}
																	>
																		<For
																			each={
																				registration.metadata?.repertoireJson
																			}
																		>
																			{(piece) => (
																				<p class="muted">
																					{piece.title} · {piece.composer}
																					{piece.movement
																						? ` · ${piece.movement}`
																						: ""}{" "}
																					·{" "}
																					{pieceDuration(piece.durationSeconds)}
																				</p>
																			)}
																		</For>
																	</Show>
																	<p class="muted">
																		Accompanist:{" "}
																		{reportRowById().has(
																			getRegistrationId(registration),
																		)
																			? formatReportAccompanist(
																					reportRowById().get(
																						getRegistrationId(registration),
																					)?.accompanistName,
																				)
																			: registration.metadata
																						?.accompanistMembershipId
																				? "Registered accompanist"
																				: "Not assigned"}
																	</p>
																	<p class="muted">
																		Class time:{" "}
																		{reportRowById().get(
																			getRegistrationId(registration),
																		)?.classTime ?? SCHEDULE_NOT_YET_AVAILABLE}
																	</p>
																	<p class="muted">
																		Room:{" "}
																		{reportRowById().get(
																			getRegistrationId(registration),
																		)?.room ?? SCHEDULE_NOT_YET_AVAILABLE}
																	</p>
																	<p class="muted small-copy">
																		{formatPaidAt(registration.paidAtIso)}
																	</p>
																</div>
																<RegistrationRowActions
																	slug={props.slug}
																	registration={registration}
																	festivalShortName={festivalShortNameFor(
																		registration,
																	)}
																	canEdit={canEdit(registration)}
																	nowMs={now()}
																	orgTimezone={
																		props.app?.organization()?.timezone
																	}
																	onSelect={setSelectedId}
																	onAction={openConfirmAction}
																/>
															</article>
														)}
													</For>
												</div>
											</details>
										)}
									</For>
								</Show>
							</>
						}
					>
						{(registration) => (
							<PurchasedRegistrationEditor
								slug={props.slug}
								registration={registration()}
								festival={festivalById().get(
									registration().entitlement.festivalId,
								)}
								divisionName={divisionName(registration())}
								csrfToken={session.csrfToken}
								onClose={() => setSelectedId("")}
								onRefresh={() => reloadRegistrations().catch(() => {})}
								onSaved={async () => {
									try {
										await reloadRegistrations();
										void reloadReport(
											activeRole(),
											resolveFestivalShortName(festivalFilter()),
										);
										setNotice("Registration details saved.");
									} catch {
										setNotice(
											"Registration details were saved. Refresh to see the updated list.",
										);
									}
									setSelectedId("");
								}}
							/>
						)}
					</Show>
					<Show when={pendingAction()}>
						{(current) => {
							const copy = buildRegistrationActionCopy(
								current().action,
								current().registration,
							);
							return (
								<ConfirmActionDialog
									open={true}
									title={copy.title}
									description={copy.description}
									note={copy.note}
									confirmLabel={copy.confirmLabel}
									busy={actionBusy()}
									error={actionError()}
									details={[
										{
											label: "Class",
											value:
												current().registration.festivalClass?.displayName ??
												"Festival Class",
										},
										{
											label: "Performer",
											value:
												current().registration.child?.name ??
												"Performer name unavailable",
										},
									]}
									onCancel={() => {
										if (actionBusy()) return;
										setPendingAction(null);
										setActionError("");
									}}
									onConfirm={() => void confirmPendingAction(session.csrfToken)}
								/>
							);
						}}
					</Show>
				</div>
			)}
		</CustomerAccountPageLayout>
	);
}
