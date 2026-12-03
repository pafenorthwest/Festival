import { randomUUID } from "node:crypto";
import {
	assertExecutionFingerprint,
	assertSafeExecutionSnapshot,
	type ClassCheckoutClaim,
	type ClassCheckoutEvidence,
	type ClassCheckoutExecution,
	type ClassCheckoutExecutionEvent,
	copyStorefrontBinding,
	executionClaimMatches,
	type FindUnissuedInvalidCartRestartInput,
	type InMemoryClassCheckoutRestartLookup,
	isBlockingExecution,
	type PrepareClassCheckoutExecution,
	type ResolveClassCheckoutExecution,
	type RestartUnissuedInvalidCartInput,
	resolvedExecution,
	type TransitionClassCheckoutExecution,
	type UnissuedCartReplacementInput,
	unissuedInvalidCartRestartDecision,
} from "../domains/class-checkout/index.js";

export interface InMemoryExecutionStore {
	records: Map<string, ClassCheckoutExecution>;
	history: ClassCheckoutExecutionEvent[];
	now: () => Date;
	isTerminal: (org: string, intentId: string) => boolean;
	abandonIntent: (org: string, intentId: string) => void;
	hasOtherActive: (
		org: string,
		customer: string,
		intent: string,
		nowIso: string,
	) => boolean;
	intentExpiry: (org: string, intentId: string) => string | null;
	restartLookup?: InMemoryClassCheckoutRestartLookup;
	blocks: (value: ClassCheckoutExecution) => boolean;
	appendEvent: (
		value: ClassCheckoutExecution,
		eventType: string,
		evidence?: ClassCheckoutEvidence,
		id?: string,
	) => void;
}

export function execKey(org: string, intent: string): string {
	return JSON.stringify([org, intent]);
}

export function claimInMemoryExecution(
	store: InMemoryExecutionStore,
	input: {
		organizationId: string;
		intentId: string;
		owner: string;
		leaseMs?: number;
		allowCompleted?: boolean;
	},
): ClassCheckoutExecution | null {
	const value = store.records.get(
		execKey(input.organizationId, input.intentId),
	);
	const now = store.now();
	const nowIso = now.toISOString();
	if (
		!value ||
		store.isTerminal(input.organizationId, input.intentId) ||
		store.hasOtherActive(
			input.organizationId,
			value.customerId,
			input.intentId,
			nowIso,
		) ||
		[...store.records.values()].some(
			(other) =>
				other.intentId !== value.intentId &&
				other.organizationId === value.organizationId &&
				other.customerId === value.customerId &&
				store.blocks(other),
		) ||
		value.state === "recovery_required" ||
		(value.state === "completed" &&
			!(input.allowCompleted && value.checkpoint === "attached")) ||
		value.state === "rejected" ||
		(value.leaseExpiresAtIso && value.leaseExpiresAtIso > nowIso) ||
		(value.state === "running" && value.checkpoint === "create_dispatched")
	) {
		return null;
	}
	value.state = "running";
	value.generation++;
	value.leaseOwner = input.owner;
	value.leaseExpiresAtIso = new Date(
		now.getTime() + Math.max(1, input.leaseMs ?? 30_000),
	).toISOString();
	value.updatedAtIso = nowIso;
	store.appendEvent(value, "claimed");
	return structuredClone(value);
}

export function transitionInMemoryExecution(
	store: InMemoryExecutionStore,
	input: TransitionClassCheckoutExecution,
): boolean {
	const value = store.records.get(
		execKey(input.claim.organizationId, input.claim.intentId),
	);
	if (
		!value ||
		!executionClaimMatches(value, input.claim, store.now().toISOString())
	) {
		return false;
	}
	if (input.state === "rejected" && value.checkpoint !== "prepared") {
		throw new Error(
			"An externally dispatched checkout requires audited recovery.",
		);
	}
	if (input.checkpoint) value.checkpoint = input.checkpoint;
	if (input.state) value.state = input.state;
	if (input.shopifyCartId) value.shopifyCartId = input.shopifyCartId;
	if (input.storefrontBinding !== undefined) {
		value.storefrontBinding = input.storefrontBinding
			? copyStorefrontBinding(input.storefrontBinding)
			: null;
	}
	if (input.resultCode !== undefined) value.resultCode = input.resultCode;
	if (input.releaseLease || (input.state && input.state !== "running")) {
		value.leaseOwner = null;
		value.leaseExpiresAtIso = null;
	}
	if (input.state === "recovery_required") {
		value.recoveryRecordedAtIso ??= store.now().toISOString();
	}
	value.updatedAtIso = store.now().toISOString();
	if (input.state === "rejected") {
		store.abandonIntent(value.organizationId, value.intentId);
	}
	store.appendEvent(
		value,
		input.eventType ?? input.checkpoint ?? input.state ?? "transition",
		input.evidence,
	);
	return true;
}

export function reapInMemoryExpiredExecutions(
	store: InMemoryExecutionStore,
	org: string,
	intent?: string,
): number {
	let count = 0;
	const now = store.now().toISOString();
	for (const value of store.records.values()) {
		if (
			value.organizationId === org &&
			(!intent || value.intentId === intent) &&
			value.state === "running" &&
			value.leaseExpiresAtIso &&
			value.leaseExpiresAtIso <= now
		) {
			value.state =
				value.checkpoint === "create_dispatched"
					? "recovery_required"
					: "retryable";
			value.resultCode =
				value.state === "recovery_required"
					? "checkout_creation_unknown"
					: null;
			if (value.state === "recovery_required") {
				value.recoveryRecordedAtIso ??= now;
			}
			value.leaseOwner = null;
			value.leaseExpiresAtIso = null;
			value.updatedAtIso = now;
			store.appendEvent(value, "lease_expired", { stage: value.checkpoint });
			count++;
		}
	}
	return count;
}

export function resolveInMemoryExecution(
	store: InMemoryExecutionStore,
	input: ResolveClassCheckoutExecution,
): ClassCheckoutExecution | null {
	if (store.isTerminal(input.organizationId, input.intentId)) return null;
	const value = store.records.get(
		execKey(input.organizationId, input.intentId),
	);
	if (!value) return null;
	const next = resolvedExecution(value, input);
	if (!next) return null;
	if (input.action === "abandon") {
		store.abandonIntent(input.organizationId, input.intentId);
	}
	next.updatedAtIso = store.now().toISOString();
	store.records.set(execKey(input.organizationId, input.intentId), next);
	store.appendEvent(next, "resolved", {
		actorId: input.actorId,
		message: input.reason,
		resolution: input.action,
		shopifyCartId: input.shopifyCartId,
	});
	return structuredClone(next);
}

export function restartDecisionInMemory(
	store: InMemoryExecutionStore,
	input: RestartUnissuedInvalidCartInput,
) {
	const value = store.records.get(
		execKey(input.organizationId, input.intentId),
	);
	const intent = store.restartLookup?.intent(input);
	if (
		!value ||
		value.customerId !== input.customerId ||
		!intent ||
		intent.paymentObserved
	) {
		return null;
	}
	const events = store.history.filter(
		(event) =>
			event.organizationId === input.organizationId &&
			event.intentId === input.intentId,
	);
	const decision = unissuedInvalidCartRestartDecision(
		value,
		intent.status,
		events,
		{ expiresAtIso: intent.expiresAtIso, nowIso: store.now().toISOString() },
	);
	return decision &&
		(value.checkpoint === "attached"
			? Boolean(intent.cartReference)
			: !intent.cartReference)
		? { value, decision }
		: null;
}

export async function applyUnissuedRestartInMemory(
	store: InMemoryExecutionStore,
	input: RestartUnissuedInvalidCartInput,
): Promise<{ replacementKey: string } | null> {
	const candidate = restartDecisionInMemory(store, input);
	if (!candidate) return null;
	const snapshot = candidate.value.requestSnapshot as {
		festivalShortName?: string;
	};
	if (
		snapshot?.festivalShortName &&
		(await store.restartLookup?.hasNewerCheckout(
			{ ...input, festivalShortName: snapshot.festivalShortName },
			candidate.decision === "restartable"
				? ""
				: candidate.decision.replacementKey,
		))
	)
		return null;
	const originalKey = store.restartLookup?.intent(input)?.idempotencyKey;
	if (
		originalKey &&
		isUnissuedReplacementBlockedInMemory(store, {
			...input,
			replacementKey: originalKey,
		})
	)
		return null;
	if (candidate.decision !== "restartable") {
		return store.restartLookup?.replacementClosed(
			input,
			candidate.decision.replacementKey,
		)
			? null
			: candidate.decision;
	}
	const { value } = candidate;
	const replacementKey = randomUUID();
	store.abandonIntent(input.organizationId, input.intentId);
	value.generation++;
	value.state = "rejected";
	value.resultCode =
		value.checkpoint === "attached"
			? "checkout_restarted_expired"
			: "checkout_restarted_unissued";
	value.leaseOwner = null;
	value.leaseExpiresAtIso = null;
	value.updatedAtIso = store.now().toISOString();
	store.appendEvent(
		value,
		"customer_restarted_unissued",
		{ actorId: input.customerId, code: value.resultCode },
		replacementKey,
	);
	return { replacementKey };
}

export async function findUnissuedRestartInMemory(
	store: InMemoryExecutionStore,
	input: FindUnissuedInvalidCartRestartInput,
): Promise<ClassCheckoutExecution | null> {
	for (const value of [...store.records.values()].reverse()) {
		const snapshot = value.requestSnapshot as { festivalShortName?: string };
		if (
			value.organizationId !== input.organizationId ||
			value.customerId !== input.customerId ||
			snapshot?.festivalShortName?.toLowerCase() !==
				input.festivalShortName.toLowerCase()
		) {
			continue;
		}
		const candidateInput = { ...input, intentId: value.intentId };
		const candidate = restartDecisionInMemory(store, candidateInput);
		const originalKey =
			store.restartLookup?.intent(candidateInput)?.idempotencyKey;
		if (
			originalKey &&
			isUnissuedReplacementBlockedInMemory(store, {
				...input,
				replacementKey: originalKey,
			})
		)
			continue;
		if (
			candidate &&
			(candidate.decision === "restartable" ||
				(!store.restartLookup?.replacementClosed(
					candidateInput,
					candidate.decision.replacementKey,
				) &&
					!(await store.restartLookup?.hasNewerCheckout(
						candidateInput,
						candidate.decision.replacementKey,
					))))
		) {
			return structuredClone(value);
		}
	}
	return null;
}

export function isUnissuedReplacementBlockedInMemory(
	store: InMemoryExecutionStore,
	input: UnissuedCartReplacementInput,
): boolean {
	let key = input.replacementKey;
	const visited = new Set<string>();
	while (!visited.has(key)) {
		visited.add(key);
		const event = store.history.find(
			(e) =>
				e.organizationId === input.organizationId &&
				e.id === key &&
				e.eventType === "customer_restarted_unissued",
		);
		if (!event) return false;
		const value = store.records.get(
			execKey(input.organizationId, event.intentId),
		);
		if (!value || value.customerId !== input.customerId) return true;
		const intent = store.restartLookup?.intent({
			...input,
			intentId: event.intentId,
		});
		const candidate = restartDecisionInMemory(store, {
			...input,
			intentId: event.intentId,
		});
		if (
			!intent ||
			!candidate ||
			candidate.decision === "restartable" ||
			candidate.decision.replacementKey !== key
		)
			return true;
		key = intent.idempotencyKey;
	}
	return true;
}

export function recordApplicationExpiryInMemory(
	store: InMemoryExecutionStore,
	input: {
		organizationId: string;
		intentId: string;
		expectedGeneration: number;
	},
): ClassCheckoutExecution | null {
	const value = store.records.get(
		execKey(input.organizationId, input.intentId),
	);
	const now = store.now().toISOString();
	const expires = store.intentExpiry(input.organizationId, input.intentId);
	if (
		!value ||
		value.generation !== input.expectedGeneration ||
		store.isTerminal(input.organizationId, input.intentId) ||
		!expires ||
		expires > now
	) {
		return null;
	}
	if (value.state === "recovery_required") return structuredClone(value);
	if (
		!["ready", "retryable", "completed"].includes(value.state) ||
		!["attached", "remote_cart_known"].includes(value.checkpoint)
	) {
		return null;
	}
	value.generation++;
	value.state = "recovery_required";
	value.resultCode = "checkout_expired";
	value.recoveryRecordedAtIso ??= now;
	value.leaseOwner = null;
	value.leaseExpiresAtIso = null;
	value.updatedAtIso = now;
	store.appendEvent(value, "application_checkout_expired", {
		stage: value.checkpoint,
		code: "checkout_expired",
	});
	return structuredClone(value);
}

export function shouldExecutionBlock(
	store: Pick<InMemoryExecutionStore, "isTerminal" | "intentExpiry" | "now">,
	value: ClassCheckoutExecution,
): boolean {
	if (store.isTerminal(value.organizationId, value.intentId)) return false;
	if (isBlockingExecution(value)) return true;
	const expires = store.intentExpiry(value.organizationId, value.intentId);
	return (
		value.checkpoint === "attached" &&
		["ready", "retryable", "completed", "running"].includes(value.state) &&
		Boolean(expires && expires <= store.now().toISOString())
	);
}

export function markInMemoryAttached(
	store: InMemoryExecutionStore,
	claim: ClassCheckoutClaim,
): boolean {
	const value = store.records.get(
		execKey(claim.organizationId, claim.intentId),
	);
	if (
		!value ||
		!executionClaimMatches(value, claim, store.now().toISOString())
	) {
		return false;
	}
	value.checkpoint = "attached";
	value.updatedAtIso = store.now().toISOString();
	store.appendEvent(value, "cart_attached");
	return true;
}

export function prepareInMemoryExecution(
	store: InMemoryExecutionStore,
	input: PrepareClassCheckoutExecution,
): ClassCheckoutExecution {
	assertSafeExecutionSnapshot(input.requestSnapshot);
	const existing = store.records.get(
		execKey(input.organizationId, input.intentId),
	);
	if (existing) {
		assertExecutionFingerprint(existing, input.fingerprint);
		return structuredClone(existing);
	}
	const now = store.now().toISOString();
	const value: ClassCheckoutExecution = {
		...structuredClone(input),
		storefrontBinding: null,
		state: "ready",
		checkpoint: "prepared",
		generation: 0,
		leaseOwner: null,
		leaseExpiresAtIso: null,
		shopifyCartId: null,
		resultCode: null,
		recoveryReference: randomUUID(),
		recoveryRecordedAtIso: null,
		createdAtIso: now,
		updatedAtIso: now,
	};
	store.records.set(execKey(input.organizationId, input.intentId), value);
	store.appendEvent(value, "prepared");
	return structuredClone(value);
}

export function observeInMemoryPayment(
	store: InMemoryExecutionStore,
	input: {
		organizationId: string;
		intentId: string;
		shopifyOrderGid: string;
		approved: boolean;
	},
): void {
	const value = store.records.get(
		execKey(input.organizationId, input.intentId),
	);
	if (!value) return;
	value.generation++;
	value.leaseOwner = null;
	value.leaseExpiresAtIso = null;
	if (input.approved) value.state = "completed";
	else if (value.state !== "rejected") {
		value.state = "recovery_required";
		value.recoveryRecordedAtIso ??= store.now().toISOString();
		value.resultCode = "paid_order_requires_review";
	}
	value.updatedAtIso = store.now().toISOString();
	store.appendEvent(value, "paid_order_observed", {
		shopifyOrderGid: input.shopifyOrderGid,
	});
}
