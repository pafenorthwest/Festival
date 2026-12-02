import { describe, expect, it } from "bun:test";
import { InMemoryCheckoutRepository } from "../src/checkout/checkout-repository.js";
import { InMemoryMembershipCommerceRepository } from "../src/commerce/membership-commerce-repository.js";
import { InMemoryClassRegistrationRepository } from "../src/domains/class-registration/index.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";

describe("InMemoryMembershipCommerceRepository classRegistrations rollback", () => {
	it("restores mutated and newly created classRegistrations when multi-line finalization fails mid-apply", async () => {
		const now = new Date("2026-09-21T18:00:00.000Z");
		const organizations = new InMemoryOrganizationRepository();
		const checkout = new InMemoryCheckoutRepository();
		const classRegistrations = new InMemoryClassRegistrationRepository();
		const commerce = new InMemoryMembershipCommerceRepository(
			organizations,
			checkout,
			() => now,
			classRegistrations,
		);
		const organizationId = "org-rollback";
		const festivalId = "festival-rollback";
		const parentCustomerId = "parent-1";
		classRegistrations.registerClass(organizationId, "class-1", {
			festivalId,
			capacity: 5,
			collaborative: false,
		});
		classRegistrations.registerClass(organizationId, "class-2", {
			festivalId,
			capacity: 5,
			collaborative: false,
		});

		const waitlisted = await classRegistrations.createWaitlistRegistration({
			organizationId,
			festivalId,
			festivalClassId: "class-1",
			parentCustomerId,
			childId: "child-1",
			actor: { actorType: "parent", actorId: parentCustomerId },
		});
		const offered = await classRegistrations.offerWaitlistRegistration({
			organizationId,
			registrationId: waitlisted.registration.id,
			actor: { actorType: "admin", actorId: "admin-1" },
		});
		const beforeRecord = await classRegistrations.findById(
			organizationId,
			offered.registration.id,
		);
		const beforeTransitions = await classRegistrations.listTransitions(
			organizationId,
			offered.registration.id,
		);

		const delivery = await commerce.recordDelivery({
			organizationId,
			shopDomain: "festival.myshopify.com",
			webhookId: "webhook-reg-rollback",
			topic: "orders/paid",
			apiVersion: "2026-07",
			shopifyOrderGid: "gid://shopify/Order/900",
			payloadSha256: "b".repeat(64),
			receivedAtIso: now.toISOString(),
		});
		if (delivery.kind !== "accepted") throw new Error("Expected delivery.");
		await commerce.claimDelivery(delivery.delivery.id);

		const originalLink =
			checkout.linkRegistrationMetadataToEntitlement.bind(checkout);
		let linkCalls = 0;
		checkout.linkRegistrationMetadataToEntitlement = async (params) => {
			linkCalls += 1;
			if (linkCalls === 2) {
				throw new Error("Simulated mid-apply failure on line 2.");
			}
			await originalLink(params);
		};

		await expect(
			commerce.finalizeDecision({
				deliveryId: delivery.delivery.id,
				decision: {
					organizationId,
					customerId: parentCustomerId,
					checkoutIntentId: "intent-900",
					shopifyOrderGid: "gid://shopify/Order/900",
					status: "approved",
					updatedAtIso: now.toISOString(),
				},
				classEntitlements: [
					{
						organizationId,
						festivalId,
						festivalClassId: "class-1",
						parentCustomerId,
						childId: "child-1",
						classRegistrationId: offered.registration.id,
						checkoutIntentId: "intent-900",
						checkoutIntentLineId: "intent-line-1",
						shopifyOrderGid: "gid://shopify/Order/900",
						shopifyOrderLineGid: "gid://shopify/LineItem/900-1",
						paidAmountCents: 5000,
						paidCurrencyCode: "USD",
						status: "confirmed",
					},
					{
						organizationId,
						festivalId,
						festivalClassId: "class-2",
						parentCustomerId,
						childId: "child-2",
						checkoutIntentId: "intent-900",
						checkoutIntentLineId: "intent-line-2",
						shopifyOrderGid: "gid://shopify/Order/900",
						shopifyOrderLineGid: "gid://shopify/LineItem/900-2",
						paidAmountCents: 5000,
						paidCurrencyCode: "USD",
						status: "confirmed",
					},
				],
			}),
		).rejects.toThrow("Simulated mid-apply failure on line 2.");

		const afterRecord = await classRegistrations.findById(
			organizationId,
			offered.registration.id,
		);
		expect(afterRecord).toEqual(beforeRecord);
		expect(afterRecord?.state).toBe("available_for_registration");
		expect(afterRecord?.shopifyOrderGid).toBeNull();
		expect(afterRecord?.shopifyOrderLineGid).toBeNull();
		expect(afterRecord?.registeredAt).toBeNull();
		expect(afterRecord?.paidAmountCents).toBeNull();

		const afterTransitions = await classRegistrations.listTransitions(
			organizationId,
			offered.registration.id,
		);
		expect(afterTransitions).toEqual(beforeTransitions);

		expect(
			await classRegistrations.listByClass(organizationId, "class-2"),
		).toHaveLength(0);
		expect(
			await commerce.listClassEntitlements({ organizationId }),
		).toHaveLength(0);
	});
});
