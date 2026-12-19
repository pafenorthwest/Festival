import type {
	ClassRegistrationCapacitySummary,
	ClassRegistrationRecord,
	ClassRegistrationTransitionRecord,
	SchedulingEligibleRegistrationHandoff,
} from "@festival/common";
import type {
	ChangeDraftClassInput,
	ClassRegistrationDetailsRecord,
	ClassRegistrationMutationResult,
	ClassRegistrationRepository,
	ConfirmVerifiedPaymentInput,
	CreateDraftRegistrationInput,
	CreateWaitlistRegistrationInput,
	DiscardDraftInput,
	LinkCheckoutIntentInput,
	OfferWaitlistRegistrationInput,
	ReverseOfferInput,
	SubmitDraftToWaitlistInput,
	UpdateDraftDetailsInput,
	WithdrawRegistrationInput,
} from "./types.js";

/** Orchestrates canonical class registration lifecycle operations and queries. */
export class ClassRegistrationService {
	constructor(private readonly repository: ClassRegistrationRepository) {}

	findById(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationRecord | null> {
		return this.repository.findById(organizationId, registrationId);
	}

	findActiveByChildAndClass(
		organizationId: string,
		festivalId: string,
		festivalClassId: string,
		childId: string,
	): Promise<ClassRegistrationRecord | null> {
		return this.repository.findActiveByChildAndClass(
			organizationId,
			festivalId,
			festivalClassId,
			childId,
		);
	}

	listByClass(
		organizationId: string,
		festivalClassId: string,
	): Promise<ClassRegistrationRecord[]> {
		return this.repository.listByClass(organizationId, festivalClassId);
	}

	listByParent(
		organizationId: string,
		parentCustomerId: string,
		festivalId?: string,
	): Promise<ClassRegistrationRecord[]> {
		return this.repository.listByParent(
			organizationId,
			parentCustomerId,
			festivalId,
		);
	}

	listByOrganization(
		organizationId: string,
		festivalId?: string,
	): Promise<ClassRegistrationRecord[]> {
		return (
			this.repository.listByOrganization?.(organizationId, festivalId) ??
			Promise.resolve([])
		);
	}

	listTransitions(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationTransitionRecord[]> {
		return this.repository.listTransitions(organizationId, registrationId);
	}

	findDetailsByRegistrationId(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationDetailsRecord | null> {
		return this.repository.findDetailsByRegistrationId(
			organizationId,
			registrationId,
		);
	}

	getCapacitySummary(
		organizationId: string,
		festivalClassId: string,
	): Promise<ClassRegistrationCapacitySummary | null> {
		return this.repository.getCapacitySummary(organizationId, festivalClassId);
	}

	countRegisteredByClass(
		organizationId: string,
		festivalId: string,
	): Promise<Record<string, number>> {
		return this.repository.countRegisteredByClass(organizationId, festivalId);
	}

	listSchedulingEligibleRegistrations(
		organizationId: string,
		festivalId: string,
		festivalClassId?: string,
	): Promise<SchedulingEligibleRegistrationHandoff[]> {
		return this.repository.listSchedulingEligibleRegistrations(
			organizationId,
			festivalId,
			festivalClassId,
		);
	}

	createDraft(
		input: CreateDraftRegistrationInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.createDraft(input);
	}

	changeDraftClass(
		input: ChangeDraftClassInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.changeDraftClass(input);
	}

	updateDraftDetails(
		input: UpdateDraftDetailsInput,
	): Promise<ClassRegistrationDetailsRecord> {
		return this.repository.updateDraftDetails(input);
	}

	submitDraftToWaitlist(
		input: SubmitDraftToWaitlistInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.submitDraftToWaitlist(input);
	}

	discardDraft(
		input: DiscardDraftInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.discardDraft(input);
	}

	createWaitlistRegistration(
		input: CreateWaitlistRegistrationInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.createWaitlistRegistration(input);
	}

	offerWaitlistRegistration(
		input: OfferWaitlistRegistrationInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.offerWaitlistRegistration(input);
	}

	reverseOffer(
		input: ReverseOfferInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.reverseOffer(input);
	}

	withdraw(
		input: WithdrawRegistrationInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.withdraw(input);
	}

	confirmVerifiedPayment(
		input: ConfirmVerifiedPaymentInput,
	): Promise<ClassRegistrationMutationResult> {
		return this.repository.confirmVerifiedPayment(input);
	}

	linkCheckoutIntent(
		input: LinkCheckoutIntentInput,
	): Promise<ClassRegistrationRecord> {
		return this.repository.linkCheckoutIntent(input);
	}
}
