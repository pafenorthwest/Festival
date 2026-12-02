import { describe, expect, it } from "bun:test";
import {
	ACTIVE_CLASS_REGISTRATION_STATES,
	AdminDiscardDraftClassRegistrationBodySchema,
	CLASS_REGISTRATION_ACTOR_TYPES,
	CLASS_REGISTRATION_STATES,
	type ClassRegistrationActorType,
	type ClassRegistrationCapacitySummary,
	type ClassRegistrationRecord,
	type ClassRegistrationState,
	type ClassRegistrationTransitionRecord,
	CreateClassSubtypeInputSchema,
	DiscardDraftClassRegistrationBodySchema,
	isClassRegistrationActorType,
	isClassRegistrationState,
	OfferClassRegistrationBodySchema,
	type RegistrationCatalogValue,
	ReverseOfferClassRegistrationBodySchema,
	type SchedulingEligibleRegistrationHandoff,
	SUBMITTED_ACTIVE_CLASS_REGISTRATION_STATES,
	safeParse,
	TERMINAL_CLASS_REGISTRATION_STATES,
	UpdateClassSubtypeInputSchema,
	WithdrawClassRegistrationBodySchema,
} from "../src/index.js";
import * as registrationModule from "../src/registration.js";

describe("class registration lifecycle domain", () => {
	describe("state constants and guards", () => {
		it("defines expected registration states and subsets", () => {
			expect(CLASS_REGISTRATION_STATES).toEqual([
				"draft",
				"waitlist",
				"available_for_registration",
				"registered",
				"withdrawn",
				"discarded",
			]);
			expect(ACTIVE_CLASS_REGISTRATION_STATES).toEqual([
				"draft",
				"waitlist",
				"available_for_registration",
				"registered",
			]);
			expect(SUBMITTED_ACTIVE_CLASS_REGISTRATION_STATES).toEqual([
				"waitlist",
				"available_for_registration",
				"registered",
			]);
			expect(TERMINAL_CLASS_REGISTRATION_STATES).toEqual([
				"withdrawn",
				"discarded",
			]);
		});

		it("validates states with isClassRegistrationState", () => {
			for (const state of CLASS_REGISTRATION_STATES) {
				const typed: ClassRegistrationState = state;
				expect(isClassRegistrationState(typed)).toBe(true);
			}
			expect(isClassRegistrationState("confirmed")).toBe(false);
			expect(isClassRegistrationState("")).toBe(false);
			expect(isClassRegistrationState(null)).toBe(false);
			expect(isClassRegistrationState(undefined)).toBe(false);
			expect(isClassRegistrationState(42)).toBe(false);
		});

		it("validates actor types with isClassRegistrationActorType", () => {
			expect(CLASS_REGISTRATION_ACTOR_TYPES).toEqual([
				"parent",
				"admin",
				"system",
			]);
			for (const actorType of CLASS_REGISTRATION_ACTOR_TYPES) {
				const typed: ClassRegistrationActorType = actorType;
				expect(isClassRegistrationActorType(typed)).toBe(true);
			}
			expect(isClassRegistrationActorType("customer")).toBe(false);
			expect(isClassRegistrationActorType("")).toBe(false);
			expect(isClassRegistrationActorType(null)).toBe(false);
			expect(isClassRegistrationActorType(undefined)).toBe(false);
			expect(isClassRegistrationActorType({})).toBe(false);
		});

		it("re-exports lifecycle helpers and schemas from registration.ts", () => {
			expect(registrationModule.CLASS_REGISTRATION_STATES).toBe(
				CLASS_REGISTRATION_STATES,
			);
			expect(registrationModule.isClassRegistrationState).toBe(
				isClassRegistrationState,
			);
			expect(
				registrationModule.AdminDiscardDraftClassRegistrationBodySchema,
			).toBe(AdminDiscardDraftClassRegistrationBodySchema);
		});
	});

	describe("request body schemas", () => {
		const optionalReasonSchemas = [
			[
				"WithdrawClassRegistrationBodySchema",
				WithdrawClassRegistrationBodySchema,
			],
			["OfferClassRegistrationBodySchema", OfferClassRegistrationBodySchema],
			[
				"ReverseOfferClassRegistrationBodySchema",
				ReverseOfferClassRegistrationBodySchema,
			],
			[
				"DiscardDraftClassRegistrationBodySchema",
				DiscardDraftClassRegistrationBodySchema,
			],
		] as const;

		for (const [name, schema] of optionalReasonSchemas) {
			it(`${name} accepts omitted, string, and null reasons and rejects unknown keys`, () => {
				expect(safeParse(schema, {}).success).toBe(true);
				expect(safeParse(schema, { reason: "Parent requested" }).success).toBe(
					true,
				);
				expect(safeParse(schema, { reason: null }).success).toBe(true);
				expect(safeParse(schema, { reason: 123 }).success).toBe(false);
				expect(
					safeParse(schema, { reason: "ok", extraField: true }).success,
				).toBe(false);
			});
		}

		it("AdminDiscardDraftClassRegistrationBodySchema requires non-empty trimmed reason up to 500 chars", () => {
			const valid = safeParse(AdminDiscardDraftClassRegistrationBodySchema, {
				reason: "  Abandoned draft cleanup  ",
			});
			expect(valid.success).toBe(true);
			if (valid.success) {
				expect(valid.output.reason).toBe("Abandoned draft cleanup");
			}

			expect(
				safeParse(AdminDiscardDraftClassRegistrationBodySchema, {}).success,
			).toBe(false);
			expect(
				safeParse(AdminDiscardDraftClassRegistrationBodySchema, {
					reason: "   ",
				}).success,
			).toBe(false);
			expect(
				safeParse(AdminDiscardDraftClassRegistrationBodySchema, {
					reason: null,
				}).success,
			).toBe(false);
			expect(
				safeParse(AdminDiscardDraftClassRegistrationBodySchema, {
					reason: "a".repeat(501),
				}).success,
			).toBe(false);
			expect(
				safeParse(AdminDiscardDraftClassRegistrationBodySchema, {
					reason: "Valid reason",
					unexpected: "nope",
				}).success,
			).toBe(false);
		});
	});

	describe("collaborative class subtype schemas and types", () => {
		it("CreateClassSubtypeInputSchema validates optional collaborative boolean", () => {
			const omitted = safeParse(CreateClassSubtypeInputSchema, {
				displayName: "Solo",
			});
			expect(omitted.success).toBe(true);
			if (omitted.success) {
				expect(omitted.output.collaborative).toBeUndefined();
			}

			const enabled = safeParse(CreateClassSubtypeInputSchema, {
				displayName: "Duet",
				collaborative: true,
			});
			expect(enabled.success).toBe(true);
			if (enabled.success) {
				expect(enabled.output.collaborative).toBe(true);
			}

			const disabled = safeParse(CreateClassSubtypeInputSchema, {
				displayName: "Concerto",
				requiredSubtypeId: "sub-solo",
				collaborative: false,
			});
			expect(disabled.success).toBe(true);
			if (disabled.success) {
				expect(disabled.output.collaborative).toBe(false);
			}

			expect(
				safeParse(CreateClassSubtypeInputSchema, {
					displayName: "Duet",
					collaborative: "true",
				}).success,
			).toBe(false);
			expect(
				safeParse(CreateClassSubtypeInputSchema, {
					displayName: "Duet",
					collaborative: true,
					extra: 1,
				}).success,
			).toBe(false);
		});

		it("UpdateClassSubtypeInputSchema validates optional collaborative boolean", () => {
			const omitted = safeParse(UpdateClassSubtypeInputSchema, {
				displayName: "Updated Solo",
			});
			expect(omitted.success).toBe(true);
			if (omitted.success) {
				expect(omitted.output.collaborative).toBeUndefined();
			}

			const toggled = safeParse(UpdateClassSubtypeInputSchema, {
				collaborative: true,
				isActive: true,
			});
			expect(toggled.success).toBe(true);
			if (toggled.success) {
				expect(toggled.output.collaborative).toBe(true);
			}

			expect(
				safeParse(UpdateClassSubtypeInputSchema, {
					collaborative: null,
				}).success,
			).toBe(false);
			expect(
				safeParse(UpdateClassSubtypeInputSchema, {
					collaborative: false,
					unknownKey: "x",
				}).success,
			).toBe(false);
		});

		it("supports collaborative flag on RegistrationCatalogValue and lifecycle interfaces", () => {
			const subtype: RegistrationCatalogValue = {
				id: "sub-duet",
				organizationId: "org-1",
				displayName: "Duet",
				isActive: true,
				displayOrder: 2,
				requiredSubtypeId: null,
				collaborative: true,
				createdAtIso: "2026-01-01T00:00:00.000Z",
				updatedAtIso: "2026-01-01T00:00:00.000Z",
			};
			const record: ClassRegistrationRecord = {
				id: "reg-1",
				organizationId: "org-1",
				festivalId: "fest-1",
				festivalClassId: "class-1",
				parentCustomerId: "cust-1",
				childId: "child-1",
				state: "registered",
				queuedAt: null,
				offeredAt: null,
				registeredAt: "2026-01-02T00:00:00.000Z",
				withdrawnAt: null,
				discardedAt: null,
				checkoutIntentId: "intent-1",
				checkoutIntentLineId: "line-1",
				shopifyOrderGid: "gid://shopify/Order/1",
				shopifyOrderLineGid: "gid://shopify/LineItem/1",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				admittedCartReference: "cart-1",
				capacityAtAllocation: 20,
				placedCountBeforeAllocation: 5,
				createdAt: "2026-01-02T00:00:00.000Z",
				updatedAt: "2026-01-02T00:00:00.000Z",
			};
			const transition: ClassRegistrationTransitionRecord = {
				id: "tr-1",
				organizationId: "org-1",
				registrationId: "reg-1",
				festivalId: "fest-1",
				festivalClassId: "class-1",
				fromState: "draft",
				toState: "registered",
				actorType: "system",
				actorId: null,
				reason: "Payment confirmed",
				metadata: { orderId: "gid://shopify/Order/1" },
				occurredAt: "2026-01-02T00:00:00.000Z",
			};
			const summary: ClassRegistrationCapacitySummary = {
				festivalClassId: "class-1",
				capacity: 20,
				registeredCount: 6,
				waitlistCount: 0,
				availableForRegistrationCount: 0,
				draftCount: 2,
				remainingCapacity: 14,
				isFull: false,
			};
			const handoff: SchedulingEligibleRegistrationHandoff = {
				registrationId: "reg-1",
				organizationId: "org-1",
				festivalId: "fest-1",
				festivalClassId: "class-1",
				parentCustomerId: "cust-1",
				childId: "child-1",
				state: "registered",
				registeredAt: "2026-01-02T00:00:00.000Z",
			};

			expect(subtype.collaborative).toBe(true);
			expect(record.state).toBe("registered");
			expect(transition.toState).toBe("registered");
			expect(summary.remainingCapacity).toBe(14);
			expect(handoff.state).toBe("registered");
		});
	});
});
