import { createSignal, For, Show } from "solid-js";
import type { FestivalAppController } from "../app/useFestivalAppController.js";
import { AccessDeniedPanel } from "../components/AccessDeniedPanel.js";
import { AdminBlockingDraftsPanel } from "../components/AdminBlockingDraftsPanel.js";
import { Button } from "../components/Button.js";
import {
	CreateFestivalForm,
	FestivalDetailsSection,
	FestivalRegistrationWindowEditor,
	OrganizationTimezoneErrorBanner,
} from "../components/FestivalRegistrationWindowEditor.js";
import { useCatalogRepertoire } from "../domains/catalog/CatalogRepertoireContext.js";
import {
	createFestivalClassSubtype,
	listFestivalClassSubtypes,
	setPrimaryFestival,
	updateAdminClassSubtype,
	updateFestivalRegistrationWindow,
} from "../lib/api.js";
import {
	buildFestivalAdminClassesPath,
	buildFestivalAdminPath,
} from "../lib/routes.js";
import {
	formatAdminFestivalWindow,
	resolveAppOrganizationTimezone,
} from "./adminFestivalsHelpers.js";
import { useAdminFestivalSubtypes } from "./useAdminFestivalSubtypes.js";

export { updateFestivalRegistrationWindow };

interface AdminFestivalsPageProps {
	app: FestivalAppController;
}

export function AdminFestivalsPage(props: AdminFestivalsPageProps) {
	const catalog = useCatalogRepertoire();
	const {
		classSubtypesByFestival,
		selectedFestivalSlug,
		selectFestival,
		subtypeDraft,
		setSubtypeDraft,
		requiredSubtypeDraft,
		setRequiredSubtypeDraft,
		collaborativeDraft,
		setCollaborativeDraft,
		editingSubtypeId,
		editingRequiredSubtypeId,
		setEditingRequiredSubtypeId,
		editingCollaborative,
		setEditingCollaborative,
		blockingDraftsSubtype,
		setBlockingDraftsSubtype,
		subtypeError,
		isLoadingSubtypes,
		isCreatingSubtype,
		isUpdatingSubtype,
		currentSubtypes,
		getRequiredSubtypeName,
		startEditing,
		cancelEditing,
		saveSubtypePrerequisite,
		createSubtype,
	} = useAdminFestivalSubtypes(
		() => props.app,
		() => catalog.festivals(),
		{
			listFestivalClassSubtypes,
			createFestivalClassSubtype,
			updateAdminClassSubtype,
		},
	);
	const [editingWindowSlug, setEditingWindowSlug] = createSignal<string | null>(
		null,
	);
	const currentSlug = () => (props.app.route() as { slug: string }).slug;
	const orgTimezone = () => resolveAppOrganizationTimezone(props.app);
	const orgLoadError = () =>
		orgTimezone() ? "" : (props.app.organizationError?.() ?? "");
	const getToken = async () =>
		(await props.app.firebaseUser()?.getIdToken()) ?? null;

	async function handleSetPrimary(shortName: string, name: string) {
		const current = catalog.festivals().find((item) => item.isPrimary);
		if (
			!confirm(
				`Make ${name} primary instead of ${current?.name ?? "the current Festival"}?`,
			)
		)
			return;
		const user = props.app.firebaseUser();
		if (!user) return;
		props.app.setIsBusy(true);
		try {
			await setPrimaryFestival(
				await user.getIdToken(),
				currentSlug(),
				shortName,
			);
			location.reload();
		} finally {
			props.app.setIsBusy(false);
		}
	}

	return (
		<Show
			when={props.app.isAdminMember()}
			fallback={
				<AccessDeniedPanel message="Only Admin members can manage festivals." />
			}
		>
			<section class="panel flow-panel">
				<header class="admin-page-header">
					<div>
						<h2>Festivals</h2>
						<p>Festival dates for this organization.</p>
					</div>
				</header>
				<OrganizationTimezoneErrorBanner
					error={orgLoadError()}
					isRetrying={Boolean(props.app.isOrganizationLoading?.())}
					onRetry={() =>
						void props.app.loadOrganization(currentSlug()).catch(() => {})
					}
				/>
				<div class="festival-list">
					<For each={catalog.festivals()}>
						{(festival) => {
							const hasClassSubtypes = () =>
								(classSubtypesByFestival()[festival.shortName] ?? []).length >
								0;
							const dashboardPath = () =>
								buildFestivalAdminPath(currentSlug(), festival.shortName);
							const classesPath = () =>
								buildFestivalAdminClassesPath(
									currentSlug(),
									festival.shortName,
								);
							const windowSummary = () =>
								festival.registrationOpensAt && festival.registrationClosesAt
									? formatAdminFestivalWindow(
											festival,
											orgTimezone(),
											orgLoadError(),
										)
									: "Registration window not set (Closed)";
							return (
								<article class="festival-row">
									<FestivalDetailsSection
										festival={festival}
										windowSummary={windowSummary()}
									/>
									<div class="festival-row-actions">
										<Button
											type="button"
											data-preload-path={dashboardPath()}
											onClick={() => props.app.navigate(dashboardPath())}
										>
											Festival dashboard
										</Button>
										<Button
											type="button"
											variant="secondary"
											disabled={!orgTimezone()}
											onClick={() => setEditingWindowSlug(festival.shortName)}
										>
											Registration window
										</Button>
										<Button
											type="button"
											class="festival-classes-button"
											disabled={!hasClassSubtypes()}
											title={
												hasClassSubtypes()
													? undefined
													: "Create class subtypes first"
											}
											aria-describedby={
												hasClassSubtypes()
													? undefined
													: `class-subtypes-required-${festival.shortName}`
											}
											data-preload-path={classesPath()}
											onClick={() => props.app.navigate(classesPath())}
										>
											<span aria-hidden="true">🎓</span> Classes
										</Button>
										<Show when={!hasClassSubtypes()}>
											<span
												id={`class-subtypes-required-${festival.shortName}`}
												class="sr-only"
											>
												Create class subtypes first
											</span>
										</Show>
										<Show when={!festival.isPrimary}>
											<Button
												type="button"
												disabled={props.app.isBusy()}
												onClick={() =>
													void handleSetPrimary(
														festival.shortName,
														festival.name,
													)
												}
											>
												Make primary
											</Button>
										</Show>
									</div>
									<Show when={editingWindowSlug() === festival.shortName}>
										<FestivalRegistrationWindowEditor
											festival={festival}
											slug={currentSlug()}
											timezone={orgTimezone()}
											getIdToken={getToken}
											onSaved={(updated) => {
												catalog.setFestivals((current) =>
													current.map((item) =>
														item.shortName === festival.shortName
															? updated
															: item,
													),
												);
												setEditingWindowSlug(null);
											}}
											onCancel={() => setEditingWindowSlug(null)}
										/>
									</Show>
								</article>
							);
						}}
					</For>
				</div>
				<CreateFestivalForm
					draft={catalog.festivalDraft()}
					hasNameError={catalog.hasFestivalNameError()}
					showNameValidation={catalog.shouldShowFestivalNameValidation()}
					nameValidationMessage={catalog.festivalNameValidationMessage()}
					isBusy={props.app.isBusy()}
					timezone={orgTimezone()}
					onUpdateDraft={catalog.setFestivalDraft}
					onTouchName={() => catalog.setFestivalNameTouched(true)}
					onSubmit={catalog.handleCreateFestival}
				/>
				<section
					class="festival-subtypes-card"
					aria-labelledby="class-subtypes-heading"
				>
					<h3 id="class-subtypes-heading">Class subtypes</h3>
					<p class="muted">
						Select a festival before viewing or creating its class subtypes.
					</p>
					<label class="field">
						<span>Festival</span>
						<select
							value={selectedFestivalSlug()}
							onChange={(e) => selectFestival(e.currentTarget.value)}
						>
							<option value="">Select a festival</option>
							<For each={catalog.festivals()}>
								{(f) => <option value={f.shortName}>{f.name}</option>}
							</For>
						</select>
					</label>
					<Show when={selectedFestivalSlug()}>
						<label class="field">
							<span>New class subtype</span>
							<input
								type="text"
								maxLength={100}
								value={subtypeDraft()}
								onInput={(e) => setSubtypeDraft(e.currentTarget.value)}
								disabled={isCreatingSubtype()}
							/>
						</label>
						<label class="field">
							<span>Requires Subtype</span>
							<select
								value={requiredSubtypeDraft()}
								onChange={(e) => setRequiredSubtypeDraft(e.currentTarget.value)}
								disabled={isCreatingSubtype()}
							>
								<option value="">None (no prerequisite)</option>
								<For each={currentSubtypes()}>
									{(s) => <option value={s.id}>{s.displayName}</option>}
								</For>
							</select>
						</label>
						<label class="field checkbox-field">
							<input
								type="checkbox"
								data-testid="subtype-collaborative-checkbox"
								checked={collaborativeDraft()}
								onChange={(e) => setCollaborativeDraft(e.currentTarget.checked)}
								disabled={isCreatingSubtype()}
							/>
							<span>Collaborative</span>
						</label>
						<Button
							type="button"
							disabled={isCreatingSubtype() || isLoadingSubtypes()}
							onClick={() => void createSubtype()}
						>
							Create class subtype
						</Button>
						<Show when={isLoadingSubtypes()}>
							<p class="muted" role="status">
								Loading class subtypes...
							</p>
						</Show>
						<Show when={!isLoadingSubtypes()}>
							<ul class="festival-subtype-list">
								<For each={currentSubtypes()}>
									{(subtype) => (
										<li>
											<Show
												when={editingSubtypeId() === subtype.id}
												fallback={
													<div class="festival-subtype-item">
														<span>
															{subtype.displayName}
															{subtype.requiredSubtypeId
																? ` (requires: ${getRequiredSubtypeName(subtype.requiredSubtypeId)})`
																: ""}
															{subtype.collaborative ? " [Collaborative]" : ""}
														</span>
														<Button
															type="button"
															variant="secondary"
															disabled={
																isUpdatingSubtype() || isCreatingSubtype()
															}
															onClick={() => startEditing(subtype)}
														>
															Edit
														</Button>
													</div>
												}
											>
												<div class="festival-subtype-edit-form">
													<span>{subtype.displayName}</span>
													<label class="field">
														<span>Requires Subtype</span>
														<select
															value={editingRequiredSubtypeId()}
															onChange={(e) =>
																setEditingRequiredSubtypeId(
																	e.currentTarget.value,
																)
															}
															disabled={isUpdatingSubtype()}
														>
															<option value="">None (no prerequisite)</option>
															<For
																each={currentSubtypes().filter(
																	(option) => option.id !== subtype.id,
																)}
															>
																{(option) => (
																	<option value={option.id}>
																		{option.displayName}
																	</option>
																)}
															</For>
														</select>
													</label>
													<label class="field checkbox-field">
														<input
															type="checkbox"
															data-testid="edit-subtype-collaborative-checkbox"
															checked={editingCollaborative()}
															onChange={(e) =>
																setEditingCollaborative(e.currentTarget.checked)
															}
															disabled={isUpdatingSubtype()}
														/>
														<span>Collaborative</span>
													</label>
													<div class="festival-subtype-edit-actions">
														<Button
															type="button"
															disabled={isUpdatingSubtype()}
															onClick={() =>
																void saveSubtypePrerequisite(subtype.id)
															}
														>
															Save
														</Button>
														<Button
															type="button"
															variant="secondary"
															disabled={isUpdatingSubtype()}
															onClick={() => cancelEditing()}
														>
															Cancel
														</Button>
													</div>
												</div>
											</Show>
										</li>
									)}
								</For>
							</ul>
							<Show when={currentSubtypes().length === 0}>
								<p class="muted">No class subtypes yet.</p>
							</Show>
						</Show>
					</Show>
					<Show when={subtypeError()}>
						<p class="field-error" role="alert">
							{subtypeError()}
						</p>
					</Show>
					<Show when={blockingDraftsSubtype()}>
						{(target) => (
							<AdminBlockingDraftsPanel
								slug={currentSlug()}
								subtypeId={target().id}
								subtypeName={target().name}
								festivals={catalog.festivals()}
								getIdToken={getToken}
								onClose={() => setBlockingDraftsSubtype(null)}
							/>
						)}
					</Show>
				</section>
			</section>
		</Show>
	);
}
