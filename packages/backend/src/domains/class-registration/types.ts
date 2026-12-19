import type {
	ClassRegistrationActorType,
	ClassRegistrationCapacitySummary,
	ClassRegistrationRecord,
	ClassRegistrationSnapshot,
	ClassRegistrationState,
	ClassRegistrationTransitionRecord,
	RepertoirePiece,
	SchedulingEligibleRegistrationHandoff,
} from "@festival/common";

export type {
	ClassRegistrationActorType,
	ClassRegistrationCapacitySummary,
	ClassRegistrationRecord,
	ClassRegistrationState,
	ClassRegistrationTransitionRecord,
	SchedulingEligibleRegistrationHandoff,
};

export interface ClassRegistrationActor {
	actorType: ClassRegistrationActorType;
	actorId: string;
}

export interface ClassRegistrationDetailsInput {
	teacherMembershipId: string;
	accompanistMembershipId?: string | null;
	repertoireJson: RepertoirePiece[];
	registrationSnapshot?: ClassRegistrationSnapshot | null;
}

export interface ClassRegistrationDetailsRecord {
	id: string;
	organizationId: string;
	festivalId: string;
	classRegistrationId: string;
	checkoutIntentId: string | null;
	checkoutIntentLineId: string | null;
	teacherMembershipId: string;
	accompanistMembershipId: string | null;
	repertoireJson: RepertoirePiece[];
	registrationSnapshot: ClassRegistrationSnapshot | null;
	createdAt: string;
}

export interface CreateDraftRegistrationInput {
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	parentCustomerId: string;
	childId: string;
	actor: ClassRegistrationActor;
	details?: ClassRegistrationDetailsInput;
	metadata?: Record<string, unknown>;
}

export interface ChangeDraftClassInput {
	organizationId: string;
	registrationId: string;
	newFestivalClassId: string;
	actor: ClassRegistrationActor;
	metadata?: Record<string, unknown>;
}

export interface UpdateDraftDetailsInput {
	organizationId: string;
	registrationId: string;
	actor: ClassRegistrationActor;
	details: ClassRegistrationDetailsInput;
}

export interface SubmitDraftToWaitlistInput {
	organizationId: string;
	registrationId: string;
	actor: ClassRegistrationActor;
	details?: ClassRegistrationDetailsInput;
	metadata?: Record<string, unknown>;
}

export interface DiscardDraftInput {
	organizationId: string;
	registrationId: string;
	actor: ClassRegistrationActor;
	reason?: string | null;
	metadata?: Record<string, unknown>;
}

export interface CreateWaitlistRegistrationInput {
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	parentCustomerId: string;
	childId: string;
	actor: ClassRegistrationActor;
	details?: ClassRegistrationDetailsInput;
	metadata?: Record<string, unknown>;
}

export interface OfferWaitlistRegistrationInput {
	organizationId: string;
	registrationId: string;
	actor: ClassRegistrationActor;
	reason?: string | null;
	metadata?: Record<string, unknown>;
}

export interface ReverseOfferInput {
	organizationId: string;
	registrationId: string;
	actor: ClassRegistrationActor;
	reason?: string | null;
	metadata?: Record<string, unknown>;
}

export interface WithdrawRegistrationInput {
	organizationId: string;
	registrationId: string;
	actor: ClassRegistrationActor;
	reason?: string | null;
	metadata?: Record<string, unknown>;
}

export interface ConfirmVerifiedPaymentInput {
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	parentCustomerId: string;
	childId: string;
	registrationId?: string | null;
	checkoutIntentId?: string | null;
	checkoutIntentLineId?: string | null;
	shopifyOrderGid: string;
	shopifyOrderLineGid: string;
	paidAmountCents: number;
	paidCurrencyCode: string;
	admittedCartReference?: string | null;
	actor: ClassRegistrationActor;
	details?: ClassRegistrationDetailsInput;
	metadata?: Record<string, unknown>;
}

export interface LinkCheckoutIntentInput {
	organizationId: string;
	registrationId: string;
	checkoutIntentId: string;
	checkoutIntentLineId?: string | null;
}

export interface ClassRegistrationMutationResult {
	registration: ClassRegistrationRecord;
	transition: ClassRegistrationTransitionRecord | null;
	idempotent?: boolean;
}

export interface ClassRegistrationRepository {
	ensureReady(): Promise<void>;
	findById(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationRecord | null>;
	findActiveByChildAndClass(
		organizationId: string,
		festivalId: string,
		festivalClassId: string,
		childId: string,
	): Promise<ClassRegistrationRecord | null>;
	listByClass(
		organizationId: string,
		festivalClassId: string,
	): Promise<ClassRegistrationRecord[]>;
	listByParent(
		organizationId: string,
		parentCustomerId: string,
		festivalId?: string,
	): Promise<ClassRegistrationRecord[]>;
	listByOrganization?(
		organizationId: string,
		festivalId?: string,
	): Promise<ClassRegistrationRecord[]>;
	listTransitions(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationTransitionRecord[]>;
	findDetailsByRegistrationId(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationDetailsRecord | null>;
	getCapacitySummary(
		organizationId: string,
		festivalClassId: string,
	): Promise<ClassRegistrationCapacitySummary | null>;
	countRegisteredByClass(
		organizationId: string,
		festivalId: string,
	): Promise<Record<string, number>>;
	listSchedulingEligibleRegistrations(
		organizationId: string,
		festivalId: string,
		festivalClassId?: string,
	): Promise<SchedulingEligibleRegistrationHandoff[]>;
	createDraft(
		input: CreateDraftRegistrationInput,
	): Promise<ClassRegistrationMutationResult>;
	changeDraftClass(
		input: ChangeDraftClassInput,
	): Promise<ClassRegistrationMutationResult>;
	updateDraftDetails(
		input: UpdateDraftDetailsInput,
	): Promise<ClassRegistrationDetailsRecord>;
	submitDraftToWaitlist(
		input: SubmitDraftToWaitlistInput,
	): Promise<ClassRegistrationMutationResult>;
	discardDraft(
		input: DiscardDraftInput,
	): Promise<ClassRegistrationMutationResult>;
	createWaitlistRegistration(
		input: CreateWaitlistRegistrationInput,
	): Promise<ClassRegistrationMutationResult>;
	offerWaitlistRegistration(
		input: OfferWaitlistRegistrationInput,
	): Promise<ClassRegistrationMutationResult>;
	reverseOffer(
		input: ReverseOfferInput,
	): Promise<ClassRegistrationMutationResult>;
	withdraw(
		input: WithdrawRegistrationInput,
	): Promise<ClassRegistrationMutationResult>;
	confirmVerifiedPayment(
		input: ConfirmVerifiedPaymentInput,
	): Promise<ClassRegistrationMutationResult>;
	linkCheckoutIntent(
		input: LinkCheckoutIntentInput,
	): Promise<ClassRegistrationRecord>;
}
