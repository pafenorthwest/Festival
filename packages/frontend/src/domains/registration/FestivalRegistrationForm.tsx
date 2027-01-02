import { createMemo, Show } from "solid-js";
import { Button } from "../../components/Button.js";
import { FestivalPieceEditor } from "../../components/FestivalPieceEditor.js";
import { FestivalRegistrationCartView } from "../../components/FestivalRegistrationCartView.js";
import { FestivalRegistrationContext } from "../../components/FestivalRegistrationContext.js";
import { FestivalRegistrationPerformanceOptions } from "../../components/FestivalRegistrationPerformanceOptions.js";
import {
	doesClassRequireConcerto,
	isInstrumentSelectionValid,
	normalizeMaxPieces,
} from "../../pages/festivalRegistrationHelpers.js";
import { AvailableOffersSection } from "./AvailableOffersSection.js";
import { ClassRegistrationSummarySidebar } from "./ClassRegistrationSummarySidebar.js";
import { EnsembleDraftPanel } from "./EnsembleDraftPanel.js";
import { EnsembleWorkspaceSection } from "./EnsembleWorkspaceSection.js";
import { FestivalClassResultsTable } from "./FestivalClassResultsTable.js";
import { RegistrationBlockersPanel } from "./RegistrationBlockersPanel.js";
import { collectRegistrationBlockers } from "./registrationBlockers.js";
import { SharedFormWaitlistControls } from "./SharedFormWaitlistControls.js";
import type {
	FestivalClassRegistrationPageProps,
	FestivalRegistrationPageState,
} from "./useFestivalRegistrationPage.js";

export interface RegistrationViewProps {
	page: FestivalClassRegistrationPageProps;
	state: FestivalRegistrationPageState;
}

export function FestivalRegistrationCartSection(props: RegistrationViewProps) {
	const { page, state } = props;
	return (
		<>
			<FestivalRegistrationCartView
				cart={state.cart}
				eligibility={state.eligibility}
				isSubmitting={state.isSubmittingCheckout()}
				error={state.checkoutError()}
				onSubmitCheckout={state.handleCartCheckout}
				canJoinWaitlist={state.canJoinCartWaitlist}
				onJoinWaitlist={state.openCartWaitlist}
				confirmRemoveItem={state.confirmCartLineRemoval}
				onRefreshCheckout={state.handleRefreshCheckout}
				onRestartCheckout={state.handleRestartCheckout}
				canRestoreCheckout={Boolean(state.checkoutRestartReference())}
				onRestoreCheckout={state.handleRestoreCheckout}
			/>
			<Show
				when={!state.cart.checkoutSubmission()}
				fallback={
					<p class="parent-note">
						Your selections are saved. Check the existing checkout before
						changing or adding registrations.
					</p>
				}
			>
				<p class="parent-note">
					Need to change a registration before payment? Remove it and register
					again.
				</p>
			</Show>
			<Button
				type="button"
				variant="secondary"
				onClick={() => page.app.navigate(state.registerPath())}
			>
				{state.cart.checkoutSubmission()
					? "Browse classes"
					: "Continue registration"}
			</Button>
		</>
	);
}

export function FestivalRegistrationWorkspaceView(
	props: RegistrationViewProps,
) {
	const { page, state } = props;
	const workspaceBlockers = createMemo(() =>
		collectRegistrationBlockers({
			view: "workspace",
			hasPendingCheckout: state.isRegistrationBlocked(),
			hasActiveCartCheckoutSubmission: Boolean(state.cart.checkoutSubmission()),
			childId: state.selectedChildId(),
			hasValidAgeSnapshot: state.selectedChild()?.hasCurrentValidAgeSnapshot,
			divisionId: state.selectedDivisionId(),
			teacherId: state.selectedTeacherId(),
			eligibilityLoading: state.classOptionEligibility.isEvaluating(),
			eligibilityError: state.classOptionEligibility.error(),
			workspaceClasses: state.selectedTeacherId()
				? state
						.eligibleClasses()
						.filter((cls) => !state.isWaitlistConfirmed(cls.id))
						.map((cls) => ({
							classId: cls.id,
							className: cls.displayName,
							info: state.classOptionEligibility.getOption(cls.id),
							isWaitlist: state.classOptionEligibility.isWaitlist(cls.id),
							isRegistrationOpen: cls.isRegistrationOpen,
							isPurchased: state.isPurchased(cls.id),
							inCart: state.cart.hasItem(state.selectedChildId(), cls.id),
						}))
				: undefined,
		}),
	);
	return (
		<>
			<AvailableOffersSection
				offers={state.availableOffers()}
				isInCart={(childId, classId) => state.cart.hasItem(childId, classId)}
				isBlocked={state.isRegistrationBlocked()}
				onCompleteOffer={state.startOfferCompletion}
			/>
			<FestivalRegistrationContext page={page} state={state} />
			<RegistrationBlockersPanel
				blockers={workspaceBlockers()}
				onRetryEligibility={() => void state.classOptionEligibility.recheck()}
			/>
			<Show when={state.selectedTeacherId()}>
				<div class="parent-section-heading">
					<h2>
						Classes for {state.selectedChild()?.displayName ?? "your performer"}
					</h2>
					<p class="muted">
						{state.selectedDivisionName()} · {state.eligibleClasses().length}{" "}
						classes
					</p>
				</div>
				<Show when={state.options.classesLoading()}>
					<p role="status">Loading classes…</p>
				</Show>
				<Show when={state.eligibleClasses().length > 0}>
					<FestivalClassResultsTable page={page} state={state} />
				</Show>
				<Show
					when={
						!state.options.classesLoading() &&
						!state.options.classesError() &&
						state.eligibleClasses().length === 0
					}
				>
					<section class="parent-panel">
						<p>No age-appropriate classes are available for this selection.</p>
					</section>
				</Show>
			</Show>
			<p class="parent-note">
				Class availability is checked again at checkout. Adding a class does not
				reserve a place.
			</p>
			<EnsembleWorkspaceSection page={page} state={state} />
		</>
	);
}

export function FestivalRegistrationClassView(props: RegistrationViewProps) {
	const { page, state } = props;
	const classBlockers = createMemo(() => {
		const cls = state.selectedClass();
		if (!cls) return [];
		const isOffer = Boolean(state.completingOffer());
		return collectRegistrationBlockers({
			view: "class",
			hasPendingCheckout: state.isRegistrationBlocked(),
			hasActiveCartCheckoutSubmission: Boolean(state.cart.checkoutSubmission()),
			childId: state.selectedChildId(),
			hasValidAgeSnapshot: state.selectedChild()?.hasCurrentValidAgeSnapshot,
			divisionId: state.selectedDivisionId(),
			teacherId: state.selectedTeacherId(),
			instrumentsRequired: state.instruments().length > 0,
			instrumentValid: isInstrumentSelectionValid(
				state.instruments(),
				state.selectedInstrumentId(),
			),
			pieces: state.pieces(),
			pieceDraft: state.pieceDraft(),
			pieceDirty: state.pieceDirty(),
			maxPieces: cls.maximumPerformancePieces,
			performanceMinutes: cls.performanceMinutes,
			eligibilityLoading:
				!isOffer && state.classOptionEligibility.isEvaluating(),
			eligibilityError: isOffer ? null : state.classOptionEligibility.error(),
			selectedClassName: cls.displayName,
			selectedClassEligibility: state.classOptionEligibility.getOption(cls.id),
			isSelectedClassWaitlist: state.classOptionEligibility.isWaitlist(cls.id),
			isSelectedClassOpen: cls.isRegistrationOpen,
			isSelectedClassPurchased: state.isPurchased(cls.id),
			isSelectedClassInCart: state.cart.hasItem(
				state.selectedChildId(),
				cls.id,
			),
			isOfferCompletion: isOffer,
			capacityChanged: state.capacityChanged(),
		});
	});
	return (
		<>
			<Button
				type="button"
				variant={state.hasJoinedClassWaitlist() ? "primary" : "secondary"}
				class={
					state.hasJoinedClassWaitlist()
						? "registration-primary-action"
						: undefined
				}
				onClick={() => page.app.navigate(state.registerPath())}
			>
				Back to classes
			</Button>
			<Show when={state.options.classesLoading()}>
				<p role="status">Loading class details…</p>
			</Show>
			<Show
				when={state.options.classesError() || state.options.teachersError()}
			>
				<p class="field-error" role="alert">
					{state.options.classesError() || state.options.teachersError()}
				</p>
				<Button
					type="button"
					variant="secondary"
					onClick={state.options.retryOptions}
				>
					Retry registration options
				</Button>
			</Show>
			<Show
				when={state.selectedClass()}
				keyed
				fallback={
					<p class="parent-note">
						Choose a performer, division, teacher, and class in{" "}
						<a
							href={state.registerPath()}
							onClick={(event) => {
								event.preventDefault();
								page.app.navigate(state.registerPath());
							}}
						>
							Registration
						</a>{" "}
						to begin.
					</p>
				}
			>
				{(cls) => (
					<div class="parent-content-grid parent-class-registration-grid">
						<Show
							when={state.hasJoinedClassWaitlist()}
							fallback={
								<RegistrationBlockersPanel
									blockers={classBlockers()}
									onRetryEligibility={() =>
										void state.classOptionEligibility.recheck()
									}
								/>
							}
						>
							<section
								class="parent-panel registration-waitlist-success"
								data-testid="registration-waitlist-success"
								role="status"
								tabIndex={-1}
								ref={(notice) => {
									if (state.classWaitlistJustSubmitted()) {
										queueMicrotask(() => {
											if (notice.isConnected) notice.focus();
										});
									}
								}}
							>
								<span aria-hidden="true">✓</span>
								<strong>Waitlist registration successful</strong>
							</section>
						</Show>
						<div class="parent-class-registration-main">
							<fieldset
								class="parent-registration-controls"
								disabled={state.isAdding() || state.hasJoinedClassWaitlist()}
							>
								<FestivalRegistrationPerformanceOptions
									instruments={state.instruments()}
									accompanists={state.accompanists()}
									instrumentId={state.selectedInstrumentId()}
									accompanistId={state.selectedAccompanistId()}
									handlers={state.selectHandlers}
								/>
								<Show when={state.options.accompanistsError()}>
									<p class="field-error" role="alert">
										{state.options.accompanistsError()}
									</p>
									<Button
										type="button"
										variant="secondary"
										onClick={() => void state.options.loadAccompanists()}
									>
										Retry accompanists
									</Button>
								</Show>
								<FestivalPieceEditor
									pieces={state.pieces()}
									onChange={state.setPieces}
									draft={state.pieceDraft()}
									activeIndex={state.activePieceIndex()}
									onDraftChange={state.updatePieceDraft}
									maxPieces={normalizeMaxPieces(cls.maximumPerformancePieces)}
									performanceMinutes={cls.performanceMinutes}
									catalogScope={
										doesClassRequireConcerto(cls)
											? {
													organizationSlug: page.slug,
													festivalSlug: page.festivalSlug,
												}
											: undefined
									}
									onDirtyChange={state.setPieceDirty}
									readOnly={state.hasJoinedClassWaitlist()}
								/>
							</fieldset>
							<Show when={cls.collaborative && !state.completingOffer()}>
								<EnsembleDraftPanel page={page} state={state} cls={cls} />
							</Show>
							<Show
								when={
									!cls.collaborative &&
									state.isSharedWaitlistMode() &&
									!state.hasJoinedClassWaitlist()
								}
							>
								<SharedFormWaitlistControls
									initialProfile={state.sessionProfile()}
									draft={state.waitlistDraft(state.selectedChildId(), cls.id)}
									onDraftChange={(d) =>
										state.setWaitlistDraft(state.selectedChildId(), cls.id, d)
									}
									disabled={
										state.isRegistrationBlocked() ||
										state.classOptionEligibility.isEvaluating() ||
										Boolean(state.classOptionEligibility.error()) ||
										Boolean(
											state.classOptionEligibility.getOption(cls.id)
												?.waitlistRequiredPrerequisite,
										) ||
										!state.localSelectionValid() ||
										state.pieceDirty()
									}
									isSubmitting={state.sharedFormWaitlist.isSubmitting()}
									error={state.sharedFormWaitlist.error()}
									onSubmit={state.sharedFormWaitlist.submit}
								/>
							</Show>
						</div>
						<ClassRegistrationSummarySidebar state={state} cls={cls} />
					</div>
				)}
			</Show>
		</>
	);
}
