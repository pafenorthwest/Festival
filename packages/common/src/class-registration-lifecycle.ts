import * as v from "valibot";
import { nonEmptyText } from "./schema-utils.js";

export const CLASS_REGISTRATION_STATES = [
	"draft",
	"waitlist",
	"available_for_registration",
	"registered",
	"withdrawn",
	"discarded",
] as const;
export type ClassRegistrationState = (typeof CLASS_REGISTRATION_STATES)[number];

export function isClassRegistrationState(
	value: unknown,
): value is ClassRegistrationState {
	return (
		typeof value === "string" &&
		CLASS_REGISTRATION_STATES.includes(value as ClassRegistrationState)
	);
}

export const ACTIVE_CLASS_REGISTRATION_STATES = [
	"draft",
	"waitlist",
	"available_for_registration",
	"registered",
] as const;

export const SUBMITTED_ACTIVE_CLASS_REGISTRATION_STATES = [
	"waitlist",
	"available_for_registration",
	"registered",
] as const;

export const TERMINAL_CLASS_REGISTRATION_STATES = [
	"withdrawn",
	"discarded",
] as const;

export const CLASS_REGISTRATION_ACTOR_TYPES = [
	"parent",
	"admin",
	"system",
] as const;
export type ClassRegistrationActorType =
	(typeof CLASS_REGISTRATION_ACTOR_TYPES)[number];

export function isClassRegistrationActorType(
	value: unknown,
): value is ClassRegistrationActorType {
	return (
		typeof value === "string" &&
		CLASS_REGISTRATION_ACTOR_TYPES.includes(value as ClassRegistrationActorType)
	);
}

export interface ClassRegistrationRecord {
	id: string;
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	parentCustomerId: string;
	childId: string;
	state: ClassRegistrationState;
	queuedAt: string | null;
	offeredAt: string | null;
	registeredAt: string | null;
	withdrawnAt: string | null;
	discardedAt: string | null;
	checkoutIntentId: string | null;
	checkoutIntentLineId: string | null;
	shopifyOrderGid: string | null;
	shopifyOrderLineGid: string | null;
	paidAmountCents: number | null;
	paidCurrencyCode: string | null;
	admittedCartReference: string | null;
	capacityAtAllocation: number | null;
	placedCountBeforeAllocation: number | null;
	createdAt: string;
	updatedAt: string;
}

export interface ClassRegistrationTransitionRecord {
	id: string;
	organizationId: string;
	registrationId: string;
	festivalId: string;
	festivalClassId: string;
	fromState: ClassRegistrationState | null;
	toState: ClassRegistrationState;
	actorType: ClassRegistrationActorType;
	actorId: string | null;
	reason: string | null;
	metadata: Record<string, unknown> | null;
	occurredAt: string;
}

export interface ClassRegistrationCapacitySummary {
	festivalClassId: string;
	capacity: number;
	registeredCount: number;
	waitlistCount: number;
	availableForRegistrationCount: number;
	draftCount: number;
	remainingCapacity: number;
	isFull: boolean;
}

export interface SchedulingEligibleRegistrationHandoff {
	registrationId: string;
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	parentCustomerId: string;
	childId: string;
	state: "registered";
	registeredAt: string;
}

export const WithdrawClassRegistrationBodySchema = v.strictObject({
	reason: v.optional(v.nullable(v.string())),
});
export type WithdrawClassRegistrationBody = v.InferOutput<
	typeof WithdrawClassRegistrationBodySchema
>;

export const OfferClassRegistrationBodySchema = v.strictObject({
	reason: v.optional(v.nullable(v.string())),
});
export type OfferClassRegistrationBody = v.InferOutput<
	typeof OfferClassRegistrationBodySchema
>;

export const ReverseOfferClassRegistrationBodySchema = v.strictObject({
	reason: v.optional(v.nullable(v.string())),
});
export type ReverseOfferClassRegistrationBody = v.InferOutput<
	typeof ReverseOfferClassRegistrationBodySchema
>;

export const DiscardDraftClassRegistrationBodySchema = v.strictObject({
	reason: v.optional(v.nullable(v.string())),
});
export type DiscardDraftClassRegistrationBody = v.InferOutput<
	typeof DiscardDraftClassRegistrationBodySchema
>;

export const AdminDiscardDraftClassRegistrationBodySchema = v.strictObject({
	reason: nonEmptyText("Reason", 500),
});
export type AdminDiscardDraftClassRegistrationBody = v.InferOutput<
	typeof AdminDiscardDraftClassRegistrationBodySchema
>;

export interface AdminClassRegistrationCounts {
	waitlist: number;
	availableForRegistration: number;
	registered: number;
	withdrawn: number;
}

export interface AdminClassRegistrationEntryDto {
	id: string;
	state: ClassRegistrationState;
	festivalClassId: string;
	childId: string;
	childName: string;
	parentCustomerId: string;
	parentName: string;
	parentEmail: string | null;
	parentPhone: string | null;
	queuedAt: string | null;
	offeredAt: string | null;
	registeredAt: string | null;
	withdrawnAt: string | null;
	hasBlockingCheckout: boolean;
	teacherName: string | null;
	accompanistName: string | null;
	repertoireSummary: string | null;
}

export interface AdminOpenOfferContactDto {
	parentCustomerId: string;
	parentName: string;
	parentEmail: string | null;
	parentPhone: string | null;
	offerCount: number;
	lastOfferedAt: string | null;
}

export interface AdminClassRegistrationsResponse {
	festivalClassId: string;
	className: string;
	counts: AdminClassRegistrationCounts;
	activeEntries: AdminClassRegistrationEntryDto[];
	withdrawnEntries: AdminClassRegistrationEntryDto[];
	openOfferContacts: AdminOpenOfferContactDto[];
}

export interface AdminBlockingDraftDto {
	id: string;
	festivalId: string;
	festivalShortName: string;
	festivalName: string;
	festivalClassId: string;
	className: string;
	childId: string;
	childName: string;
	parentCustomerId: string;
	parentName: string;
	parentEmail: string | null;
	hasBlockingCheckout: boolean;
	createdAt: string;
	updatedAt: string;
}

export type RegistrarEvidenceCategory =
	| "no_linked_order"
	| "unresolved_checkout"
	| "verified_payment_awaiting_registration"
	| "completed_registration"
	| "withdrawn_history";

export interface RegistrarLookupRegistrationSection {
	id: string;
	state: ClassRegistrationState;
	festivalId: string;
	festivalShortName: string;
	festivalName: string;
	festivalClassId: string;
	className: string;
	childId: string;
	childName: string;
	parentCustomerId: string;
	parentName: string;
	parentEmail: string | null;
	queuedAt: string | null;
	offeredAt: string | null;
	registeredAt: string | null;
	withdrawnAt: string | null;
	discardedAt: string | null;
}

export interface RegistrarLookupPaymentEvidenceSection {
	evidenceCategory: RegistrarEvidenceCategory;
	verificationTime: string | null;
	safeOrderReference: string | null;
	safeCheckoutReference: string | null;
	paidAmountCents: number | null;
	paidCurrencyCode: string | null;
	isStaleOrUnverifiable: boolean;
	staleReason: string | null;
	statusLabel: string;
}

export interface RegistrarLookupEntryDto {
	registration: RegistrarLookupRegistrationSection | null;
	paymentEvidence: RegistrarLookupPaymentEvidenceSection;
}

export interface RegistrarLookupResponse {
	query: string;
	festivalShortName: string;
	entries: RegistrarLookupEntryDto[];
}
