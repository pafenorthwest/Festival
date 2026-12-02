import { describe, expect, test } from "bun:test";
import { createInMemoryRegistrationStore } from "../../../src/domains/class-registration/in-memory-class-registration-helpers.js";
import { confirmInMemoryVerifiedPayment } from "../../../src/domains/class-registration/in-memory-class-registration-mutations.js";
import { InMemoryClassRegistrationRepository } from "../../../src/domains/class-registration/index.js";

const ORG_ID = "org-1";
const FESTIVAL_ID = "fest-1";
const CLASS_ID = "class-1";
const PARENT_ID = "parent-1";
const SYSTEM_ACTOR = { actorType: "system" as const, actorId: "webhook-1" };
const PARENT_ACTOR = { actorType: "parent" as const, actorId: PARENT_ID };

describe("confirmInMemoryVerifiedPayment", () => {
	test("updates checkout refs, allocation snapshot, and details when confirming an existing registrationId", async () => {
		const repo = new InMemoryClassRegistrationRepository();
		repo.registerClass(ORG_ID, CLASS_ID, {
			festivalId: FESTIVAL_ID,
			capacity: 12,
			collaborative: true,
		});
		repo.registerClass(ORG_ID, "class-other", {
			festivalId: FESTIVAL_ID,
			capacity: 5,
			collaborative: false,
		});

		// Seed 1 registered record in same org + class, plus noise in another class & non-registered state
		await repo.confirmVerifiedPayment({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: CLASS_ID,
			parentCustomerId: "parent-0",
			childId: "child-0",
			shopifyOrderGid: "gid://shopify/Order/100",
			shopifyOrderLineGid: "gid://shopify/LineItem/100",
			paidAmountCents: 3500,
			paidCurrencyCode: "USD",
			actor: SYSTEM_ACTOR,
		});
		await repo.confirmVerifiedPayment({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: "class-other",
			parentCustomerId: "parent-other",
			childId: "child-other",
			shopifyOrderGid: "gid://shopify/Order/101",
			shopifyOrderLineGid: "gid://shopify/LineItem/101",
			paidAmountCents: 3500,
			paidCurrencyCode: "USD",
			actor: SYSTEM_ACTOR,
		});

		const draft = await repo.createDraft({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: CLASS_ID,
			parentCustomerId: PARENT_ID,
			childId: "child-1",
			actor: PARENT_ACTOR,
		});

		const confirmed = await repo.confirmVerifiedPayment({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: CLASS_ID,
			parentCustomerId: PARENT_ID,
			childId: "child-1",
			registrationId: draft.registration.id,
			checkoutIntentId: "intent-1",
			checkoutIntentLineId: "intent-line-1",
			shopifyOrderGid: "gid://shopify/Order/200",
			shopifyOrderLineGid: "gid://shopify/LineItem/200",
			paidAmountCents: 4500,
			paidCurrencyCode: "USD",
			admittedCartReference: "cart-ref-1",
			actor: SYSTEM_ACTOR,
			details: {
				teacherMembershipId: "teacher-1",
				accompanistMembershipId: "accomp-1",
				repertoireJson: [
					{ title: "Sonata in C", composer: "Mozart", durationSeconds: 300 },
				],
			},
		});

		expect(confirmed.registration.state).toBe("registered");
		expect(confirmed.registration.checkoutIntentId).toBe("intent-1");
		expect(confirmed.registration.checkoutIntentLineId).toBe("intent-line-1");
		expect(confirmed.registration.admittedCartReference).toBe("cart-ref-1");
		expect(confirmed.registration.capacityAtAllocation).toBe(12);
		expect(confirmed.registration.placedCountBeforeAllocation).toBe(1);
		expect(confirmed.transition?.fromState).toBe("draft");
		expect(confirmed.transition?.toState).toBe("registered");

		const details = await repo.findDetailsByRegistrationId(
			ORG_ID,
			draft.registration.id,
		);
		expect(details).not.toBeNull();
		expect(details?.teacherMembershipId).toBe("teacher-1");
		expect(details?.accompanistMembershipId).toBe("accomp-1");
		expect(details?.repertoireJson).toHaveLength(1);
	});

	test("coalesces checkoutIntentId, checkoutIntentLineId, and admittedCartReference when omitted or null", () => {
		const store = createInMemoryRegistrationStore();
		store.classes.set(`${ORG_ID}:${CLASS_ID}`, {
			festivalId: FESTIVAL_ID,
			capacity: 8,
			collaborative: true,
		});
		const now = new Date().toISOString();
		store.records.set("reg-coalesce", {
			id: "reg-coalesce",
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: CLASS_ID,
			parentCustomerId: PARENT_ID,
			childId: "child-2",
			state: "draft",
			queuedAt: null,
			offeredAt: null,
			registeredAt: null,
			withdrawnAt: null,
			discardedAt: null,
			checkoutIntentId: "existing-intent",
			checkoutIntentLineId: "existing-line",
			shopifyOrderGid: null,
			shopifyOrderLineGid: null,
			paidAmountCents: null,
			paidCurrencyCode: null,
			admittedCartReference: "existing-cart-ref",
			capacityAtAllocation: null,
			placedCountBeforeAllocation: null,
			createdAt: now,
			updatedAt: now,
		});

		const confirmed = confirmInMemoryVerifiedPayment(store, {
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: CLASS_ID,
			parentCustomerId: PARENT_ID,
			childId: "child-2",
			registrationId: "reg-coalesce",
			checkoutIntentId: null,
			checkoutIntentLineId: undefined,
			admittedCartReference: null,
			shopifyOrderGid: "gid://shopify/Order/300",
			shopifyOrderLineGid: "gid://shopify/LineItem/300",
			paidAmountCents: 4000,
			paidCurrencyCode: "USD",
			actor: SYSTEM_ACTOR,
		});

		expect(confirmed.registration.checkoutIntentId).toBe("existing-intent");
		expect(confirmed.registration.checkoutIntentLineId).toBe("existing-line");
		expect(confirmed.registration.admittedCartReference).toBe(
			"existing-cart-ref",
		);
		expect(confirmed.registration.capacityAtAllocation).toBe(8);
		expect(confirmed.registration.placedCountBeforeAllocation).toBe(0);
	});

	test("populates checkout refs and allocation snapshot on new direct-registered records", async () => {
		const repo = new InMemoryClassRegistrationRepository();
		repo.registerClass(ORG_ID, CLASS_ID, {
			festivalId: FESTIVAL_ID,
			capacity: 6,
			collaborative: false,
		});

		const first = await repo.confirmVerifiedPayment({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: CLASS_ID,
			parentCustomerId: PARENT_ID,
			childId: "child-a",
			checkoutIntentId: "intent-direct-1",
			checkoutIntentLineId: "line-direct-1",
			admittedCartReference: "cart-direct-1",
			shopifyOrderGid: "gid://shopify/Order/400",
			shopifyOrderLineGid: "gid://shopify/LineItem/400",
			paidAmountCents: 2500,
			paidCurrencyCode: "USD",
			actor: SYSTEM_ACTOR,
		});

		expect(first.registration.checkoutIntentId).toBe("intent-direct-1");
		expect(first.registration.checkoutIntentLineId).toBe("line-direct-1");
		expect(first.registration.admittedCartReference).toBe("cart-direct-1");
		expect(first.registration.capacityAtAllocation).toBe(6);
		expect(first.registration.placedCountBeforeAllocation).toBe(0);

		const second = await repo.confirmVerifiedPayment({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: CLASS_ID,
			parentCustomerId: PARENT_ID,
			childId: "child-b",
			shopifyOrderGid: "gid://shopify/Order/401",
			shopifyOrderLineGid: "gid://shopify/LineItem/401",
			paidAmountCents: 2500,
			paidCurrencyCode: "USD",
			actor: SYSTEM_ACTOR,
		});

		expect(second.registration.capacityAtAllocation).toBe(6);
		expect(second.registration.placedCountBeforeAllocation).toBe(1);
	});

	test("defaults capacityAtAllocation to null when class config is not seeded in store.classes", async () => {
		const repo = new InMemoryClassRegistrationRepository();
		const res = await repo.confirmVerifiedPayment({
			organizationId: ORG_ID,
			festivalId: FESTIVAL_ID,
			festivalClassId: "unseeded-class",
			parentCustomerId: PARENT_ID,
			childId: "child-u",
			shopifyOrderGid: "gid://shopify/Order/500",
			shopifyOrderLineGid: "gid://shopify/LineItem/500",
			paidAmountCents: 2000,
			paidCurrencyCode: "USD",
			actor: SYSTEM_ACTOR,
		});

		expect(res.registration.capacityAtAllocation).toBeNull();
		expect(res.registration.placedCountBeforeAllocation).toBe(0);
	});
});
