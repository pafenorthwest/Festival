export { ClassRegistrationService } from "./class-registration-service.js";
export {
	type InMemoryBlockingCheckoutChecker,
	type InMemoryClassConfig,
	InMemoryClassRegistrationRepository,
	type InMemoryClassRegistrationRepositoryOptions,
	type InMemoryLockRunner,
} from "./in-memory-class-registration-repository.js";
export { PostgresClassRegistrationRepository } from "./postgres-class-registration-repository.js";
export {
	acquireClassCapacityLockTx,
	acquireClassRegistrationAdvisoryLocksTx,
	lockClassRegistrationTx,
} from "./postgres-class-registration-tx-helpers.js";
export {
	ALLOWED_CLASS_REGISTRATION_TRANSITIONS,
	assertValidClassRegistrationTransition,
	canTransitionClassRegistrationState,
	INITIAL_CLASS_REGISTRATION_STATES,
	isActiveClassRegistrationState,
	isSubmittedActiveClassRegistrationState,
	isTerminalClassRegistrationState,
} from "./state-machine.js";
export type {
	ChangeDraftClassInput,
	ClassRegistrationActor,
	ClassRegistrationActorType,
	ClassRegistrationCapacitySummary,
	ClassRegistrationDetailsInput,
	ClassRegistrationDetailsRecord,
	ClassRegistrationMutationResult,
	ClassRegistrationRecord,
	ClassRegistrationRepository,
	ClassRegistrationState,
	ClassRegistrationTransitionRecord,
	ConfirmVerifiedPaymentInput,
	CreateDraftRegistrationInput,
	CreateWaitlistRegistrationInput,
	DiscardDraftInput,
	LinkCheckoutIntentInput,
	OfferWaitlistRegistrationInput,
	ReverseOfferInput,
	SchedulingEligibleRegistrationHandoff,
	SubmitDraftToWaitlistInput,
	WithdrawRegistrationInput,
} from "./types.js";
