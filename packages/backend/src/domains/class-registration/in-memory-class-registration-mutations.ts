import { AppError } from "@festival/common";
import {
	appendInMemoryTransition,
	assertInMemoryNotCheckoutBlocked,
	assertInMemoryOwner,
	buildInMemoryRegistrationRecord,
	type InMemoryRegistrationStore,
	requireInMemoryRecord,
	saveInMemoryDetails,
} from "./in-memory-class-registration-helpers.js";
import {
	assertValidClassRegistrationTransition,
	isActiveClassRegistrationState,
	isTerminalClassRegistrationState,
} from "./state-machine.js";
import type {
	ChangeDraftClassInput,
	ClassRegistrationMutationResult,
	ConfirmVerifiedPaymentInput,
	CreateDraftRegistrationInput,
	DiscardDraftInput,
	SubmitDraftToWaitlistInput,
} from "./types.js";

export function assertInMemoryNoDuplicate(
	store: InMemoryRegistrationStore,
	organizationId: string,
	festivalId: string,
	festivalClassId: string,
	childId: string,
	excludeId?: string,
): void {
	for (const row of store.records.values()) {
		if (
			row.id !== excludeId &&
			row.organizationId === organizationId &&
			row.festivalId === festivalId &&
			row.festivalClassId === festivalClassId &&
			row.childId === childId &&
			isActiveClassRegistrationState(row.state)
		) {
			throw new AppError(
				"An active registration already exists for this performer and class.",
				409,
			);
		}
	}
}

export function createInMemoryDraft(
	store: InMemoryRegistrationStore,
	input: CreateDraftRegistrationInput,
): ClassRegistrationMutationResult {
	assertValidClassRegistrationTransition(null, "draft");
	assertInMemoryOwner(input.actor, input.parentCustomerId);
	const cfg = store.classes.get(
		`${input.organizationId}:${input.festivalClassId}`,
	);
	if (!cfg) throw new AppError("Festival class not found.", 404);
	if (!cfg.collaborative) {
		throw new AppError(
			"Draft registrations are only allowed for classes whose subtype has Collaborative enabled.",
			409,
		);
	}
	assertInMemoryNoDuplicate(
		store,
		input.organizationId,
		input.festivalId,
		input.festivalClassId,
		input.childId,
	);
	const now = new Date().toISOString();
	const record = buildInMemoryRegistrationRecord({
		organizationId: input.organizationId,
		festivalId: input.festivalId,
		festivalClassId: input.festivalClassId,
		parentCustomerId: input.parentCustomerId,
		childId: input.childId,
		state: "draft",
		now,
	});
	store.records.set(record.id, record);
	if (input.details) saveInMemoryDetails(store, record, input.details, now);
	const transition = appendInMemoryTransition(
		store,
		record,
		null,
		"draft",
		input.actor,
	);
	return { registration: { ...record }, transition };
}

export async function changeInMemoryDraftClass(
	store: InMemoryRegistrationStore,
	input: ChangeDraftClassInput,
): Promise<ClassRegistrationMutationResult> {
	const record = requireInMemoryRecord(
		store,
		input.organizationId,
		input.registrationId,
	);
	assertInMemoryOwner(input.actor, record.parentCustomerId);
	if (record.state !== "draft") {
		throw new AppError("Only Draft registrations can change class.", 409);
	}
	await assertInMemoryNotCheckoutBlocked(store, record);
	const cfg = store.classes.get(
		`${input.organizationId}:${input.newFestivalClassId}`,
	);
	if (!cfg) throw new AppError("Festival class not found.", 404);
	if (!cfg.collaborative) {
		throw new AppError(
			"Draft registrations are only allowed for classes whose subtype has Collaborative enabled.",
			409,
		);
	}
	assertInMemoryNoDuplicate(
		store,
		record.organizationId,
		record.festivalId,
		input.newFestivalClassId,
		record.childId,
		record.id,
	);
	record.festivalClassId = input.newFestivalClassId;
	record.updatedAt = new Date().toISOString();
	return { registration: { ...record }, transition: null };
}

export async function submitInMemoryDraftToWaitlist(
	store: InMemoryRegistrationStore,
	input: SubmitDraftToWaitlistInput,
): Promise<ClassRegistrationMutationResult> {
	const record = requireInMemoryRecord(
		store,
		input.organizationId,
		input.registrationId,
	);
	assertInMemoryOwner(input.actor, record.parentCustomerId);
	assertValidClassRegistrationTransition(record.state, "waitlist");
	await assertInMemoryNotCheckoutBlocked(store, record);
	const now = new Date().toISOString();
	record.state = "waitlist";
	record.queuedAt = record.queuedAt ?? now;
	record.updatedAt = now;
	if (input.details) saveInMemoryDetails(store, record, input.details, now);
	const transition = appendInMemoryTransition(
		store,
		record,
		"draft",
		"waitlist",
		input.actor,
	);
	return { registration: { ...record }, transition };
}

export async function discardInMemoryDraft(
	store: InMemoryRegistrationStore,
	input: DiscardDraftInput,
): Promise<ClassRegistrationMutationResult> {
	const reason = input.reason?.trim() || null;
	if (input.actor.actorType === "admin" && !reason) {
		throw new AppError(
			"A reason is required for administrator draft cleanup.",
			400,
		);
	}
	const record = requireInMemoryRecord(
		store,
		input.organizationId,
		input.registrationId,
	);
	assertInMemoryOwner(input.actor, record.parentCustomerId);
	assertValidClassRegistrationTransition(record.state, "discarded");
	await assertInMemoryNotCheckoutBlocked(store, record);
	const now = new Date().toISOString();
	record.state = "discarded";
	record.discardedAt = now;
	record.updatedAt = now;
	const transition = appendInMemoryTransition(
		store,
		record,
		"draft",
		"discarded",
		input.actor,
		reason,
	);
	return { registration: { ...record }, transition };
}

interface InMemoryAllocationSnapshot {
	capacityAtAllocation: number | null;
	placedCountBeforeAllocation: number;
	now: string;
}

function getInMemoryAllocationSnapshot(
	store: InMemoryRegistrationStore,
	organizationId: string,
	festivalClassId: string,
): InMemoryAllocationSnapshot {
	const cfg = store.classes.get(`${organizationId}:${festivalClassId}`);
	let placedCountBeforeAllocation = 0;
	for (const row of store.records.values()) {
		if (
			row.organizationId === organizationId &&
			row.festivalClassId === festivalClassId &&
			row.state === "registered"
		) {
			placedCountBeforeAllocation += 1;
		}
	}
	return {
		capacityAtAllocation: cfg ? cfg.capacity : null,
		placedCountBeforeAllocation,
		now: new Date().toISOString(),
	};
}

function confirmExistingInMemoryRegistration(
	store: InMemoryRegistrationStore,
	input: ConfirmVerifiedPaymentInput & { registrationId: string },
	allocation: InMemoryAllocationSnapshot,
): ClassRegistrationMutationResult {
	const record = requireInMemoryRecord(
		store,
		input.organizationId,
		input.registrationId,
	);
	if (isTerminalClassRegistrationState(record.state)) {
		throw new AppError(
			`Cannot confirm verified payment for terminal registration state '${record.state}': manual payment review required.`,
			409,
		);
	}
	const prior = record.state;
	assertValidClassRegistrationTransition(prior, "registered");
	record.state = "registered";
	record.registeredAt = allocation.now;
	record.checkoutIntentId = input.checkoutIntentId ?? record.checkoutIntentId;
	record.checkoutIntentLineId =
		input.checkoutIntentLineId ?? record.checkoutIntentLineId;
	record.shopifyOrderGid = input.shopifyOrderGid;
	record.shopifyOrderLineGid = input.shopifyOrderLineGid;
	record.paidAmountCents = input.paidAmountCents;
	record.paidCurrencyCode = input.paidCurrencyCode;
	record.admittedCartReference =
		input.admittedCartReference ?? record.admittedCartReference;
	record.capacityAtAllocation = allocation.capacityAtAllocation;
	record.placedCountBeforeAllocation = allocation.placedCountBeforeAllocation;
	record.updatedAt = allocation.now;
	if (input.details) {
		saveInMemoryDetails(store, record, input.details, allocation.now);
	}
	const transition = appendInMemoryTransition(
		store,
		record,
		prior,
		"registered",
		input.actor,
	);
	return { registration: { ...record }, transition };
}

function createRegisteredInMemoryRecord(
	store: InMemoryRegistrationStore,
	input: ConfirmVerifiedPaymentInput,
	allocation: InMemoryAllocationSnapshot,
): ClassRegistrationMutationResult {
	assertValidClassRegistrationTransition(null, "registered");
	assertInMemoryNoDuplicate(
		store,
		input.organizationId,
		input.festivalId,
		input.festivalClassId,
		input.childId,
	);
	const record = buildInMemoryRegistrationRecord({
		organizationId: input.organizationId,
		festivalId: input.festivalId,
		festivalClassId: input.festivalClassId,
		parentCustomerId: input.parentCustomerId,
		childId: input.childId,
		state: "registered",
		now: allocation.now,
	});
	record.registeredAt = allocation.now;
	record.checkoutIntentId = input.checkoutIntentId ?? null;
	record.checkoutIntentLineId = input.checkoutIntentLineId ?? null;
	record.shopifyOrderGid = input.shopifyOrderGid;
	record.shopifyOrderLineGid = input.shopifyOrderLineGid;
	record.paidAmountCents = input.paidAmountCents;
	record.paidCurrencyCode = input.paidCurrencyCode;
	record.admittedCartReference = input.admittedCartReference ?? null;
	record.capacityAtAllocation = allocation.capacityAtAllocation;
	record.placedCountBeforeAllocation = allocation.placedCountBeforeAllocation;
	store.records.set(record.id, record);
	if (input.details) {
		saveInMemoryDetails(store, record, input.details, allocation.now);
	}
	const transition = appendInMemoryTransition(
		store,
		record,
		null,
		"registered",
		input.actor,
	);
	return { registration: { ...record }, transition };
}

export function confirmInMemoryVerifiedPayment(
	store: InMemoryRegistrationStore,
	input: ConfirmVerifiedPaymentInput,
): ClassRegistrationMutationResult {
	for (const existing of store.records.values()) {
		if (
			existing.organizationId === input.organizationId &&
			existing.shopifyOrderLineGid === input.shopifyOrderLineGid
		) {
			return {
				registration: { ...existing },
				transition: null,
				idempotent: true,
			};
		}
	}
	const allocation = getInMemoryAllocationSnapshot(
		store,
		input.organizationId,
		input.festivalClassId,
	);
	if (input.registrationId) {
		return confirmExistingInMemoryRegistration(
			store,
			{ ...input, registrationId: input.registrationId },
			allocation,
		);
	}
	return createRegisteredInMemoryRecord(store, input, allocation);
}
