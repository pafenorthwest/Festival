import type { CheckoutIntentOutcome } from "../domains/class-checkout/index.js";
import {
	computeInMemoryIntentOutcome,
	createInMemoryCheckoutIntent,
	type InMemoryCheckoutStore,
} from "./in-memory-checkout-helpers.js";
import type {
	BeginRecoveryCartReplacementInput,
	RetireFailedRecoveryIntentInput,
} from "./recovery-cart-binding.js";

/** Atomically supersedes a stale ready recovery intent/cart and creates its replacement. */
export async function beginInMemoryRecoveryCartReplacement(
	store: InMemoryCheckoutStore,
	input: BeginRecoveryCartReplacementInput,
): Promise<CheckoutIntentOutcome> {
	const existing = [...store.intents.values()].find(
		(intent) =>
			intent.organizationId === input.organizationId &&
			intent.customerId === input.customerId &&
			intent.sessionId === input.sessionId &&
			intent.idempotencyKey === input.createInput.idempotencyKey,
	);
	if (!existing) {
		return createInMemoryCheckoutIntent(store, input.createInput);
	}
	if (
		existing.id === input.staleIntentId &&
		existing.status === "ready" &&
		existing.cartReference === input.staleCartReference
	) {
		const staleCart = store.carts.get(input.staleCartReference);
		if (staleCart && staleCart.organizationId === input.organizationId) {
			staleCart.status = "superseded";
		}
		existing.status = "superseded";
		existing.idempotencyKey = `${input.createInput.idempotencyKey}:superseded:${input.staleIntentId}`;
		return createInMemoryCheckoutIntent(store, input.createInput);
	}
	return computeInMemoryIntentOutcome(store, existing);
}

/** Retires an unattached creating recovery intent so the idempotency key can be retried. */
export function retireInMemoryFailedRecoveryIntent(
	store: InMemoryCheckoutStore,
	input: RetireFailedRecoveryIntentInput,
): void {
	const intent = store.intents.get(input.intentId);
	if (
		intent &&
		intent.organizationId === input.organizationId &&
		intent.status === "creating" &&
		intent.cartReference === null
	) {
		intent.status = "failed";
		intent.idempotencyKey = `${input.idempotencyKey}:failed:${input.intentId}`;
	}
}
