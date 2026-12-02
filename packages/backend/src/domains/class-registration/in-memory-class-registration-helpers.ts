import { randomUUID } from "node:crypto";
import {
	AppError,
	type ClassRegistrationRecord,
	type ClassRegistrationState,
	type ClassRegistrationTransitionRecord,
} from "@festival/common";
import type {
	ClassRegistrationActor,
	ClassRegistrationDetailsInput,
	ClassRegistrationDetailsRecord,
} from "./types.js";

export type InMemoryBlockingCheckoutChecker = (
	organizationId: string,
	registrationId: string,
	checkoutIntentId: string | null,
) => boolean | Promise<boolean>;

export type InMemoryLockRunner = <T>(work: () => Promise<T>) => Promise<T>;

export interface InMemoryClassRegistrationRepositoryOptions {
	hasBlockingCheckout?: InMemoryBlockingCheckoutChecker;
	withLock?: InMemoryLockRunner;
}

export interface InMemoryClassConfig {
	festivalId: string;
	capacity: number;
	collaborative: boolean;
}

export interface InMemoryRegistrationStore {
	records: Map<string, ClassRegistrationRecord>;
	transitions: Map<string, ClassRegistrationTransitionRecord[]>;
	details: Map<string, ClassRegistrationDetailsRecord>;
	classes: Map<string, InMemoryClassConfig>;
	blockingCheckouts: Set<string>;
	hasBlockingCheckout?: InMemoryBlockingCheckoutChecker;
	nextTransitionId(): string;
}

export function createInMemoryRegistrationStore(): InMemoryRegistrationStore {
	let seq = 0;
	return {
		records: new Map(),
		transitions: new Map(),
		details: new Map(),
		classes: new Map(),
		blockingCheckouts: new Set(),
		nextTransitionId() {
			seq += 1;
			return String(seq);
		},
	};
}

export function requireInMemoryRecord(
	store: InMemoryRegistrationStore,
	organizationId: string,
	registrationId: string,
): ClassRegistrationRecord {
	const record = store.records.get(registrationId);
	if (!record || record.organizationId !== organizationId) {
		throw new AppError("Class registration not found.", 404);
	}
	return record;
}

export function assertInMemoryOwner(
	actor: ClassRegistrationActor,
	parentCustomerId: string,
): void {
	if (actor.actorType === "parent" && actor.actorId !== parentCustomerId) {
		throw new AppError(
			"You are not authorized to modify this class registration.",
			403,
		);
	}
}

export async function assertInMemoryNotCheckoutBlocked(
	store: InMemoryRegistrationStore,
	record: Pick<
		ClassRegistrationRecord,
		"id" | "organizationId" | "checkoutIntentId"
	>,
): Promise<void> {
	const blocked =
		store.blockingCheckouts.has(record.id) ||
		Boolean(
			await store.hasBlockingCheckout?.(
				record.organizationId,
				record.id,
				record.checkoutIntentId,
			),
		);
	if (blocked) {
		throw new AppError(
			"Registration cannot be modified while an active checkout or unresolved payment exists.",
			409,
		);
	}
}

export function buildInMemoryRegistrationRecord(input: {
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	parentCustomerId: string;
	childId: string;
	state: ClassRegistrationState;
	now: string;
}): ClassRegistrationRecord {
	return {
		id: randomUUID(),
		organizationId: input.organizationId,
		festivalId: input.festivalId,
		festivalClassId: input.festivalClassId,
		parentCustomerId: input.parentCustomerId,
		childId: input.childId,
		state: input.state,
		queuedAt: null,
		offeredAt: null,
		registeredAt: null,
		withdrawnAt: null,
		discardedAt: null,
		checkoutIntentId: null,
		checkoutIntentLineId: null,
		shopifyOrderGid: null,
		shopifyOrderLineGid: null,
		paidAmountCents: null,
		paidCurrencyCode: null,
		admittedCartReference: null,
		capacityAtAllocation: null,
		placedCountBeforeAllocation: null,
		createdAt: input.now,
		updatedAt: input.now,
	};
}

export function saveInMemoryDetails(
	store: InMemoryRegistrationStore,
	record: ClassRegistrationRecord,
	input: ClassRegistrationDetailsInput,
	now: string,
): void {
	store.details.set(record.id, {
		id: randomUUID(),
		organizationId: record.organizationId,
		festivalId: record.festivalId,
		classRegistrationId: record.id,
		checkoutIntentId: null,
		checkoutIntentLineId: null,
		teacherMembershipId: input.teacherMembershipId,
		accompanistMembershipId: input.accompanistMembershipId ?? null,
		repertoireJson: [...input.repertoireJson],
		registrationSnapshot: input.registrationSnapshot ?? null,
		createdAt: now,
	});
}

export function appendInMemoryTransition(
	store: InMemoryRegistrationStore,
	record: ClassRegistrationRecord,
	fromState: ClassRegistrationState | null,
	toState: ClassRegistrationState,
	actor: ClassRegistrationActor,
	reason: string | null = null,
): ClassRegistrationTransitionRecord {
	const entry: ClassRegistrationTransitionRecord = {
		id: store.nextTransitionId(),
		organizationId: record.organizationId,
		registrationId: record.id,
		festivalId: record.festivalId,
		festivalClassId: record.festivalClassId,
		fromState,
		toState,
		actorType: actor.actorType,
		actorId: actor.actorId,
		reason,
		metadata: {},
		occurredAt: new Date().toISOString(),
	};
	const list = store.transitions.get(record.id) ?? [];
	list.push(entry);
	store.transitions.set(record.id, list);
	return { ...entry };
}
