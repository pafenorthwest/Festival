import { createMemo, Show } from "solid-js";
import { Button } from "../../components/Button.js";
import {
	formatTotalDuration,
	isInstrumentSelectionValid,
} from "../../pages/festivalRegistrationHelpers.js";
import { RegistrationBlockersPanel } from "./RegistrationBlockersPanel.js";
import { collectRegistrationBlockers } from "./registrationBlockers.js";
import { SharedFormWaitlistControls } from "./SharedFormWaitlistControls.js";
import type { FestivalRegistrationPageState } from "./useFestivalRegistrationPage.js";

export function ClassRegistrationSummarySidebar(props: {
	state: FestivalRegistrationPageState;
	cls: NonNullable<ReturnType<FestivalRegistrationPageState["selectedClass"]>>;
}) {
	const { state, cls } = props;
	const isOffer = () => Boolean(state.completingOffer());
	const isWaitlistMode = () =>
		!isOffer() &&
		(state.capacityChanged() ||
			state.classOptionEligibility.isWaitlist(cls.id));
	const classBlockers = createMemo(() =>
		collectRegistrationBlockers({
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
				!isOffer() && state.classOptionEligibility.isEvaluating(),
			eligibilityError: isOffer() ? null : state.classOptionEligibility.error(),
			selectedClassName: cls.displayName,
			selectedClassEligibility: state.classOptionEligibility.getOption(cls.id),
			isSelectedClassWaitlist: state.classOptionEligibility.isWaitlist(cls.id),
			isSelectedClassOpen: cls.isRegistrationOpen,
			isSelectedClassPurchased: state.isPurchased(cls.id),
			isSelectedClassInCart: state.cart.hasItem(
				state.selectedChildId(),
				cls.id,
			),
			isOfferCompletion: isOffer(),
			capacityChanged: state.capacityChanged(),
		}),
	);
	return (
		<aside class="parent-side-summary parent-panel">
			<p class="parent-eyebrow">Registration summary</p>
			<h2>{state.selectedChild()?.displayName}</h2>
			<Show when={isOffer()}>
				<p class="parent-note" data-testid="offer-completion-banner">
					Completing waitlist offer — performer and class are fixed for this
					registration.
				</p>
			</Show>
			<dl class="parent-summary">
				<dt>Class</dt>
				<dd>{cls.displayName}</dd>
				<dt>Division</dt>
				<dd>{state.selectedDivisionName()}</dd>
				<dt>Teacher</dt>
				<dd>{state.selectedTeacher()?.name}</dd>
				<dt>Pieces saved</dt>
				<dd>
					{state.pieces().length} of {cls.maximumPerformancePieces}
				</dd>
				<dt>Total duration</dt>
				<dd>{formatTotalDuration(state.pieces())}</dd>
				<dt>Class fee</dt>
				<dd>${cls.price}</dd>
			</dl>
			<RegistrationBlockersPanel
				blockers={classBlockers()}
				onRetryEligibility={() => void state.classOptionEligibility.recheck()}
			/>
			<Show when={state.checkoutError()}>
				<p class="field-error" role="alert">
					{state.checkoutError()}
				</p>
			</Show>
			<Show
				when={!isWaitlistMode()}
				fallback={
					<SharedFormWaitlistControls
						initialProfile={state.sessionProfile()}
						draft={state.waitlistDraft(state.selectedChildId(), cls.id)}
						onDraftChange={(d) =>
							state.setWaitlistDraft(state.selectedChildId(), cls.id, d)
						}
						disabled={
							state.isRegistrationBlocked() ||
							!state.localSelectionValid() ||
							state.pieceDirty()
						}
						isSubmitting={state.sharedFormWaitlist.isSubmitting()}
						error={state.sharedFormWaitlist.error()}
						successMessage={state.sharedFormWaitlist.success()}
						onSubmit={state.sharedFormWaitlist.submit}
					/>
				}
			>
				<Button
					type="button"
					disabled={
						state.isRegistrationBlocked() ||
						!state.localSelectionValid() ||
						state.pieceDirty() ||
						state.isAdding() ||
						Boolean(state.cart.checkoutSubmission()) ||
						state.cart.hasItem(state.selectedChildId(), cls.id) ||
						(!isOffer() && state.isPurchased(cls.id))
					}
					onClick={() => void state.handleAddToCart()}
				>
					{state.isAdding() ? "Checking eligibility…" : "Add to Cart"}
				</Button>
			</Show>
			<p class="muted">
				At least one saved piece is required. An empty next-piece form can be
				skipped.
			</p>
		</aside>
	);
}
