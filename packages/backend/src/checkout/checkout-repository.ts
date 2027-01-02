import {
	AppError,
	type ClassRegistrationMetadata,
	type ClassRegistrationSnapshot,
	type FestivalClassConfiguration,
	type RepertoirePiece,
} from "@festival/common";
import {
	type BlockingCheckoutState,
	type CheckoutCartRecord,
	type CheckoutIntentRecord,
	type CheckoutIntentType,
	type CheckoutRepository,
	type ClassCheckoutClaim,
	type CompleteRecoveryCheckoutParams,
	type CreateCheckoutIntentInput,
	isAbandonedCartCleared,
} from "../domains/class-checkout/index.js";
import { PENDING_CLASS_CHECKOUT_LIMIT } from "../domains/class-checkout/pending-checkout-queries.js";
import type { PendingClassCheckoutCandidates } from "../domains/class-checkout/pending-checkout-types.js";
import type { ClassRegistrationRepository } from "../domains/class-registration/index.js";
import type { EnsembleRegistrationRepository } from "../domains/ensemble-registration/index.js";
import { withInMemoryCapacityLock } from "../repo/in-memory-capacity-lock.js";
import type { InMemoryClassCheckoutExecutionRepository } from "./class-checkout-execution.js";
import { withInMemoryCheckoutAdmissionLock } from "./in-memory-checkout-admission-lock.js";
import {
	attachInMemoryCart,
	createInMemoryCheckoutIntent,
	getInMemoryMetadataByEntitlementId,
	type InMemoryCheckoutStore,
	insertInMemoryMetadata,
	linkInMemoryMetadataToEntitlement,
	listInMemoryCheckoutSnapshots,
	listInMemoryMetadataByEntitlementIds,
	restoreInMemoryMetadataLinks,
	snapshotInMemoryMetadataLinks,
	updateInMemoryMetadata,
} from "./in-memory-checkout-helpers.js";
import {
	createInMemoryClassExecutionsRepo,
	findInMemoryIntentByCorrelation,
	findInMemoryIntentById,
	findInMemoryIntentByKey,
	getInMemoryCart,
	getInMemoryClassCheckoutReplayState,
	getInMemoryOutcome,
	hasInMemoryProcessingIntent,
	markInMemoryCheckoutStarted,
	markInMemoryFailed,
} from "./in-memory-checkout-query-helpers.js";

export * from "../domains/class-checkout/checkout-types.js";

type AttachInMemoryCartInput = Omit<
	CheckoutCartRecord,
	"reference" | "createdAtIso" | "status"
> & {
	intentId: string;
	capacityCheck?: () => Promise<AppError | null>;
	executionClaim?: ClassCheckoutClaim;
};

type InsertInMemoryMetadataParams = {
	id: string;
	organizationId: string;
	festivalId: string;
	checkoutIntentId: string;
	checkoutIntentLineId?: string | null;
	teacherMembershipId: string;
	accompanistMembershipId: string | null;
	repertoireJson: RepertoirePiece[];
	repertoireSnapshotPieces?: RepertoirePiece[];
	registrationSnapshot?: ClassRegistrationSnapshot | null;
};

export class InMemoryCheckoutRepository implements CheckoutRepository {
	readonly classExecutions: InMemoryClassCheckoutExecutionRepository;
	private readonly carts = new Map<string, CheckoutCartRecord>();
	private readonly intents = new Map<string, CheckoutIntentRecord>();
	private readonly registrationMetadata = new Map<
		string,
		ClassRegistrationMetadata
	>();
	private hasClassCheckoutPaymentEvidence = (_intent: CheckoutIntentRecord) =>
		false;
	private classRegistrations?: ClassRegistrationRepository;
	private ensembleRegistrations?: EnsembleRegistrationRepository;
	private findFestivalClass?: (
		organizationId: string,
		festivalId: string,
		festivalClassId: string,
	) =>
		| Promise<FestivalClassConfiguration | null>
		| FestivalClassConfiguration
		| null;

	constructor(
		private readonly now: () => Date = () => new Date(),
		classRegistrations?: ClassRegistrationRepository,
	) {
		this.classRegistrations = classRegistrations;
		this.classExecutions = createInMemoryClassExecutionsRepo(
			() => this.store(),
			now,
		);
	}

	private store(): InMemoryCheckoutStore {
		return {
			carts: this.carts,
			intents: this.intents,
			registrationMetadata: this.registrationMetadata,
			classExecutions: this.classExecutions,
			classRegistrations: this.classRegistrations,
			ensembleRegistrations: this.ensembleRegistrations,
			findFestivalClass: this.findFestivalClass,
			now: this.now,
			hasPaymentEvidence: (intent) =>
				this.hasClassCheckoutPaymentEvidence(intent),
		};
	}

	setClassRegistrationRepository(
		repo: ClassRegistrationRepository | undefined,
	): void {
		this.classRegistrations = repo;
	}

	setEnsembleRegistrationRepository(
		repo: EnsembleRegistrationRepository | undefined,
		findFestivalClass?: (
			organizationId: string,
			festivalId: string,
			festivalClassId: string,
		) =>
			| Promise<FestivalClassConfiguration | null>
			| FestivalClassConfiguration
			| null,
	): void {
		this.ensembleRegistrations = repo;
		this.findFestivalClass = findFestivalClass;
	}

	getBlockingCheckoutStateForRegistration(
		organizationId: string,
		registrationId: string,
		checkoutIntentId: string | null,
	): BlockingCheckoutState {
		const nowMs = this.now().getTime();
		for (const intent of this.intents.values()) {
			if (
				intent.organizationId !== organizationId ||
				intent.status === "approved"
			)
				continue;
			const matchesRegistration =
				(checkoutIntentId !== null && intent.id === checkoutIntentId) ||
				Boolean(
					intent.lines?.some(
						(line) => line.classRegistrationId === registrationId,
					),
				);
			if (!matchesRegistration) continue;
			const execution = this.classExecutions.getSnapshot(
				organizationId,
				intent.id,
			);
			if (isAbandonedCartCleared(intent.status, execution)) continue;
			if (
				intent.status === "superseded" &&
				!intent.cartReference &&
				execution &&
				execution.checkpoint !== "attached" &&
				[
					"checkout_restarted_unissued",
					"abandoned_unknown",
					"checkout_abandoned",
				].includes(execution.resultCode ?? "")
			)
				continue;
			if (
				intent.status === "needs_review" ||
				Boolean(intent.cartReference) ||
				Boolean(execution && execution.checkpoint !== "prepared") ||
				(["creating", "ready", "checkout_started"].includes(intent.status) &&
					Date.parse(intent.expiresAtIso) > nowMs &&
					execution?.state !== "rejected")
			) {
				return intent.status === "needs_review" ||
					this.hasClassCheckoutPaymentEvidence(intent)
					? "needs_review_or_paid"
					: "open_checkout";
			}
		}
		return "none";
	}

	hasBlockingCheckoutForRegistration(
		organizationId: string,
		registrationId: string,
		checkoutIntentId: string | null,
	): boolean {
		return (
			this.getBlockingCheckoutStateForRegistration(
				organizationId,
				registrationId,
				checkoutIntentId,
			) !== "none"
		);
	}

	setClassCheckoutPaymentEvidenceLookup(
		lookup: (intent: CheckoutIntentRecord) => boolean,
	) {
		this.hasClassCheckoutPaymentEvidence = lookup;
	}

	async findIntentByKey(input: {
		organizationId: string;
		customerId: string;
		sessionId: string;
		idempotencyKey: string;
	}) {
		return findInMemoryIntentByKey(this.store(), input);
	}

	async listPendingClassCheckouts(
		organizationId: string,
		customerId: string,
	): Promise<PendingClassCheckoutCandidates> {
		const candidates: PendingClassCheckoutCandidates["candidates"] = [];
		for (const intent of this.intents.values()) {
			if (
				intent.organizationId !== organizationId ||
				intent.customerId !== customerId ||
				intent.intentType !== "class_entry" ||
				intent.status === "approved"
			)
				continue;
			const execution = await this.classExecutions.get(
				organizationId,
				intent.id,
			);
			if (isAbandonedCartCleared(intent.status, execution)) continue;
			if (
				intent.status === "superseded" &&
				!intent.cartReference &&
				execution &&
				execution.checkpoint !== "attached" &&
				[
					"checkout_restarted_unissued",
					"abandoned_unknown",
					"checkout_abandoned",
				].includes(execution.resultCode ?? "")
			)
				continue;
			if (
				intent.cartReference ||
				(execution && execution.checkpoint !== "prepared") ||
				(["creating", "ready", "checkout_started"].includes(intent.status) &&
					Date.parse(intent.expiresAtIso) > this.now().getTime() &&
					execution?.state !== "rejected")
			) {
				candidates.push({
					intent: structuredClone(intent),
					execution,
					cart: structuredClone(
						(intent.cartReference && this.carts.get(intent.cartReference)) ||
							null,
					),
				});
			}
		}
		candidates.sort((a, b) =>
			b.intent.createdAtIso.localeCompare(a.intent.createdAtIso),
		);
		return {
			candidates: candidates.slice(0, PENDING_CLASS_CHECKOUT_LIMIT),
			complete: candidates.length <= PENDING_CLASS_CHECKOUT_LIMIT,
		};
	}

	async getOutcome(input: {
		organizationId: string;
		customerId: string;
		sessionId: string;
		idempotencyKey: string;
	}) {
		return getInMemoryOutcome(this.store(), input);
	}

	async createIntent(record: CreateCheckoutIntentInput) {
		const hasRegistrationLines = Boolean(
			record.lines?.some((line) => Boolean(line.classRegistrationId?.trim())),
		);
		const runCreate = () =>
			withInMemoryCheckoutAdmissionLock(
				record.organizationId,
				record.customerId,
				async () => createInMemoryCheckoutIntent(this.store(), record),
			);
		if (hasRegistrationLines && this.classRegistrations) {
			return withInMemoryCapacityLock(runCreate);
		}
		return runCreate();
	}

	async attachCart(input: AttachInMemoryCartInput) {
		return withInMemoryCapacityLock(async () =>
			attachInMemoryCart(this.store(), input),
		);
	}

	async markIntentReady(input: AttachInMemoryCartInput) {
		return this.attachCart(input);
	}

	async markCheckoutStarted(intentId: string) {
		markInMemoryCheckoutStarted(this.store(), intentId);
	}

	markRecoveryCheckoutStarted(params: CompleteRecoveryCheckoutParams): void {
		const intent = this.intents.get(params.intentId);
		const cart = intent?.cartReference
			? this.carts.get(intent.cartReference)
			: undefined;
		const now = Date.parse(params.nowIso);
		if (
			intent?.status !== "ready" ||
			intent.intentType !== "membership" ||
			intent.organizationId !== params.organizationId ||
			intent.customerId !== params.customerId ||
			intent.sessionId !== params.sessionId ||
			intent.idempotencyKey !== `recovery:${params.recoveryRequestId}` ||
			Date.parse(intent.expiresAtIso) <= now ||
			cart?.status !== "ready" ||
			cart.organizationId !== params.organizationId ||
			cart.customerId !== params.customerId ||
			cart.sessionId !== params.sessionId ||
			Date.parse(cart.expiresAtIso) <= now
		) {
			throw new AppError("Recovery checkout is no longer ready.", 409);
		}
		markInMemoryCheckoutStarted(this.store(), params.intentId);
	}

	async markFailed(intentId: string, organizationId?: string) {
		return markInMemoryFailed(this.store(), intentId, organizationId);
	}

	async markIntentFailed(input: {
		organizationId?: string;
		intentId: string;
		failureCode?: string;
		failureMessage?: string;
	}) {
		await this.markFailed(input.intentId, input.organizationId);
	}

	async getCart(
		reference: string,
		organizationId: string,
		customerId: string,
		nowIso: string,
	) {
		return getInMemoryCart(
			this.store(),
			reference,
			organizationId,
			customerId,
			nowIso,
		);
	}

	async findIntentByCorrelation(organizationId: string, correlationId: string) {
		return findInMemoryIntentByCorrelation(
			this.store(),
			organizationId,
			correlationId,
		);
	}

	async findIntentByCorrelationId(
		organizationId: string,
		correlationId: string,
	) {
		return this.findIntentByCorrelation(organizationId, correlationId);
	}

	async findIntentById(organizationId: string, intentId: string) {
		return findInMemoryIntentById(this.store(), organizationId, intentId);
	}

	async getClassCheckoutReplayState(organizationId: string, intentId: string) {
		return getInMemoryClassCheckoutReplayState(
			this.store(),
			organizationId,
			intentId,
		);
	}

	async hasProcessingIntent(
		organizationId: string,
		customerId: string,
		nowIso: string,
		intentType: CheckoutIntentType = "class_entry",
	) {
		return hasInMemoryProcessingIntent(
			this.store(),
			organizationId,
			customerId,
			nowIso,
			intentType,
		);
	}

	async resolveIntent(
		intentId: string,
		resolution: "approved" | "rejected" | "needs_review",
		organizationId?: string,
	) {
		const intent = this.intents.get(intentId);
		if (!intent) return;
		if (
			organizationId !== undefined &&
			intent.organizationId !== organizationId
		) {
			return;
		}
		const isActiveOrReview =
			intent.status === "creating" ||
			intent.status === "ready" ||
			intent.status === "checkout_started" ||
			intent.status === "needs_review";
		const isLatePaymentRecovery =
			(resolution === "approved" || resolution === "needs_review") &&
			(intent.status === "failed" ||
				intent.status === "expired" ||
				intent.status === "superseded");
		if (!isActiveOrReview && !isLatePaymentRecovery) return;
		intent.status = resolution;
	}

	async listCheckoutRegistrationSnapshots(
		organizationId: string,
		intentId: string,
	) {
		return listInMemoryCheckoutSnapshots(
			this.store(),
			organizationId,
			intentId,
		);
	}

	async insertRegistrationMetadata(
		params: InsertInMemoryMetadataParams,
	): Promise<ClassRegistrationMetadata> {
		return insertInMemoryMetadata(this.store(), params);
	}

	async linkRegistrationMetadataToEntitlement(params: {
		checkoutIntentId?: string;
		checkoutIntentLineId?: string;
		classEntitlementId: string;
		tx?: { unsafe(sql: string, params?: unknown[]): Promise<unknown> };
	}): Promise<void> {
		linkInMemoryMetadataToEntitlement(this.store(), params);
	}

	snapshotRegistrationMetadataEntitlementLinks(input: {
		checkoutIntentIds: string[];
		checkoutIntentLineIds: string[];
	}): Map<string, string | null> {
		return snapshotInMemoryMetadataLinks(this.store(), input);
	}

	restoreRegistrationMetadataEntitlementLinks(
		snapshot: Map<string, string | null>,
	): void {
		restoreInMemoryMetadataLinks(this.store(), snapshot);
	}

	async getRegistrationMetadataByEntitlementId(
		organizationId: string,
		classEntitlementId: string,
	): Promise<ClassRegistrationMetadata | null> {
		return getInMemoryMetadataByEntitlementId(
			this.store(),
			organizationId,
			classEntitlementId,
		);
	}

	async listRegistrationMetadataByEntitlementIds(
		organizationId: string,
		classEntitlementIds: readonly string[],
	): Promise<Map<string, ClassRegistrationMetadata>> {
		return listInMemoryMetadataByEntitlementIds(
			this.store(),
			organizationId,
			classEntitlementIds,
		);
	}

	async updateRegistrationMetadata(
		registrationMetadataId: string,
		organizationId: string,
		input: {
			accompanistMembershipId?: string | null;
			pieces: RepertoirePiece[];
		},
	): Promise<ClassRegistrationMetadata> {
		return updateInMemoryMetadata(
			this.store(),
			registrationMetadataId,
			organizationId,
			input,
		);
	}
}
