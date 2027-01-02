import type {
	ClassRegistrationCapacitySummary,
	ClassRegistrationRecord,
	ClassRegistrationTransitionRecord,
	SchedulingEligibleRegistrationHandoff,
} from "@festival/common";
import { sql } from "bun";
import {
	defaultPostgresSchemaName,
	initializePostgresSchema,
	postgresSchemaName,
} from "../../infra/s09-infra.js";
import {
	changeDraftClassTx,
	createDraftTx,
	discardDraftTx,
	submitDraftToWaitlistTx,
	updateDraftDetailsTx,
} from "./postgres-class-registration-draft-queries.js";
import {
	createWaitlistRegistrationTx,
	linkCheckoutIntentTx,
	offerWaitlistRegistrationTx,
	reverseOfferTx,
	withdrawRegistrationTx,
} from "./postgres-class-registration-lifecycle-queries.js";
import { confirmVerifiedPaymentTx } from "./postgres-class-registration-payment-queries.js";
import {
	queryActiveClassRegistrationByChild,
	queryClassRegistrationById,
	queryClassRegistrationCapacitySummary,
	queryClassRegistrationDetails,
	queryClassRegistrationsByClass,
	queryClassRegistrationsByParent,
	queryClassRegistrationTransitions,
	queryRegisteredCountsByClass,
	querySchedulingEligibleRegistrations,
} from "./postgres-class-registration-read-queries.js";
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

export class PostgresClassRegistrationRepository
	implements ClassRegistrationRepository
{
	private readonly schema: string;

	constructor(schemaName = defaultPostgresSchemaName()) {
		this.schema = postgresSchemaName(schemaName);
	}

	async ensureReady(): Promise<void> {
		await initializePostgresSchema(this.schema);
	}

	findById(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationRecord | null> {
		return queryClassRegistrationById(
			sql,
			this.schema,
			organizationId,
			registrationId,
		);
	}

	findActiveByChildAndClass(
		organizationId: string,
		festivalId: string,
		festivalClassId: string,
		childId: string,
	): Promise<ClassRegistrationRecord | null> {
		return queryActiveClassRegistrationByChild(
			sql,
			this.schema,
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
		return queryClassRegistrationsByClass(
			sql,
			this.schema,
			organizationId,
			festivalClassId,
		);
	}

	listByParent(
		organizationId: string,
		parentCustomerId: string,
		festivalId?: string,
	): Promise<ClassRegistrationRecord[]> {
		return queryClassRegistrationsByParent(
			sql,
			this.schema,
			organizationId,
			parentCustomerId,
			festivalId,
		);
	}

	listTransitions(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationTransitionRecord[]> {
		return queryClassRegistrationTransitions(
			sql,
			this.schema,
			organizationId,
			registrationId,
		);
	}

	findDetailsByRegistrationId(
		organizationId: string,
		registrationId: string,
	): Promise<ClassRegistrationDetailsRecord | null> {
		return queryClassRegistrationDetails(
			sql,
			this.schema,
			organizationId,
			registrationId,
		);
	}

	getCapacitySummary(
		organizationId: string,
		festivalClassId: string,
	): Promise<ClassRegistrationCapacitySummary | null> {
		return queryClassRegistrationCapacitySummary(
			sql,
			this.schema,
			organizationId,
			festivalClassId,
		);
	}

	countRegisteredByClass(
		organizationId: string,
		festivalId: string,
	): Promise<Record<string, number>> {
		return queryRegisteredCountsByClass(
			sql,
			this.schema,
			organizationId,
			festivalId,
		);
	}

	listSchedulingEligibleRegistrations(
		organizationId: string,
		festivalId: string,
		festivalClassId?: string,
	): Promise<SchedulingEligibleRegistrationHandoff[]> {
		return querySchedulingEligibleRegistrations(
			sql,
			this.schema,
			organizationId,
			festivalId,
			festivalClassId,
		);
	}

	createDraft(
		input: CreateDraftRegistrationInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) => createDraftTx(tx, this.schema, input));
	}

	changeDraftClass(
		input: ChangeDraftClassInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) => changeDraftClassTx(tx, this.schema, input));
	}

	updateDraftDetails(
		input: UpdateDraftDetailsInput,
	): Promise<ClassRegistrationDetailsRecord> {
		return sql.begin((tx) => updateDraftDetailsTx(tx, this.schema, input));
	}

	submitDraftToWaitlist(
		input: SubmitDraftToWaitlistInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) => submitDraftToWaitlistTx(tx, this.schema, input));
	}

	discardDraft(
		input: DiscardDraftInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) => discardDraftTx(tx, this.schema, input));
	}

	createWaitlistRegistration(
		input: CreateWaitlistRegistrationInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) =>
			createWaitlistRegistrationTx(tx, this.schema, input),
		);
	}

	offerWaitlistRegistration(
		input: OfferWaitlistRegistrationInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) =>
			offerWaitlistRegistrationTx(tx, this.schema, input),
		);
	}

	reverseOffer(
		input: ReverseOfferInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) => reverseOfferTx(tx, this.schema, input));
	}

	withdraw(
		input: WithdrawRegistrationInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) => withdrawRegistrationTx(tx, this.schema, input));
	}

	confirmVerifiedPayment(
		input: ConfirmVerifiedPaymentInput,
	): Promise<ClassRegistrationMutationResult> {
		return sql.begin((tx) => confirmVerifiedPaymentTx(tx, this.schema, input));
	}

	linkCheckoutIntent(
		input: LinkCheckoutIntentInput,
	): Promise<ClassRegistrationRecord> {
		return sql.begin((tx) => linkCheckoutIntentTx(tx, this.schema, input));
	}
}
