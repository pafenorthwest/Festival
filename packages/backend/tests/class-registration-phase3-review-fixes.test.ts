import { describe, expect, it } from "bun:test";
import type { ClassRegistrationMetadata } from "@festival/common";
import type { CustomerClassRegistrationPhase3Item } from "../src/customer/customer-registration-canonical-mappers.js";
import { InMemoryWaitlistRepository } from "../src/waitlist/in-memory-waitlist-repository.js";
import { WaitlistService } from "../src/waitlist/waitlist-service.js";
import {
	createMetadataHarness,
	PHASE3_CUSTOMER_HEADERS,
} from "./class-registration-phase3-fixture.js";

async function seedExtraTeachers(
	f: Awaited<ReturnType<typeof createMetadataHarness>>["f"],
) {
	const division = (await f.organizations.listDivisions(f.organization.id))[0];
	if (!division) throw new Error("Expected division in fixture.");
	const offering = (
		await f.organizations.listMembershipProductRecords(f.organization.id)
	)[0];
	if (!offering) throw new Error("Expected teacher offering in fixture.");

	f.organizations.setCustomerName("teacher-second", "Teacher Marcus");
	const secondActiveGrant =
		await f.organizations.createEntitlementGrantSnapshot({
			organizationId: f.organization.id,
			customerId: "teacher-second",
			entitlementClass: "teacher_membership",
			offeringId: offering.id,
			durationDays: 365,
			divisionId: division.id,
			divisionNameSnapshot: division.displayName,
			paidAmount: "50.00",
			paidCurrencyCode: "USD",
			checkoutIntentId: "teacher-intent-second",
			shopifyOrderGid: "gid://shopify/Order/teacher-second",
			shopifyOrderLineGid: "gid://shopify/LineItem/teacher-second",
			startsOn: "2026-01-01",
			endsOn: "2027-01-01",
			status: "active",
			verifiedIdentityEmail: "marcus@example.com",
		});

	f.organizations.setCustomerName("teacher-expired", "Teacher Expired");
	const expiredGrant = await f.organizations.createEntitlementGrantSnapshot({
		organizationId: f.organization.id,
		customerId: "teacher-expired",
		entitlementClass: "teacher_membership",
		offeringId: offering.id,
		durationDays: 365,
		divisionId: division.id,
		divisionNameSnapshot: division.displayName,
		paidAmount: "50.00",
		paidCurrencyCode: "USD",
		checkoutIntentId: "teacher-intent-expired",
		shopifyOrderGid: "gid://shopify/Order/teacher-expired",
		shopifyOrderLineGid: "gid://shopify/LineItem/teacher-expired",
		startsOn: "2025-01-01",
		endsOn: "2026-01-01",
		status: "expired",
		verifiedIdentityEmail: "expired@example.com",
	});

	const otherOrg = await f.organizations.createOrganization({
		name: "Other Org",
		slug: "other-org-p3",
	});
	const otherDivision = await f.organizations.createDivision({
		organizationId: otherOrg.id,
		displayName: "Piano",
		normalizedName: "piano",
	});
	const otherOffering = await f.organizations.createMembershipProductRecord({
		organizationId: otherOrg.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/other-teacher",
		shopifyVariantGid: "gid://shopify/ProductVariant/other-teacher",
		productNameSnapshot: "Other Teacher Membership",
	});
	f.organizations.setCustomerName("teacher-other-org", "Teacher Foreign");
	const crossOrgGrant = await f.organizations.createEntitlementGrantSnapshot({
		organizationId: otherOrg.id,
		customerId: "teacher-other-org",
		entitlementClass: "teacher_membership",
		offeringId: otherOffering.id,
		durationDays: 365,
		divisionId: otherDivision.id,
		divisionNameSnapshot: otherDivision.displayName,
		paidAmount: "50.00",
		paidCurrencyCode: "USD",
		checkoutIntentId: "teacher-intent-other",
		shopifyOrderGid: "gid://shopify/Order/teacher-other",
		shopifyOrderLineGid: "gid://shopify/LineItem/teacher-other",
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
		status: "active",
		verifiedIdentityEmail: "foreign@example.com",
	});

	const initialGrants = await f.organizations.listEntitlementGrantSnapshots(
		f.organization.id,
		f.teacherId,
	);
	const initialGrant = initialGrants[0];
	if (!initialGrant) throw new Error("Expected initial teacher grant.");

	return {
		initialGrant,
		secondActiveGrant,
		expiredGrant,
		crossOrgGrant,
	};
}

describe("Phase 3 P2 review fixes: teacher validation, snapshot refresh, offer instrumentId hydration", () => {
	it("1. rejects invalid, inactive, and cross-org teacherMembershipId with 400 on waitlist join and persists validated teacher snapshot on success", async () => {
		const { f, repertoire } = await createMetadataHarness();
		const { initialGrant, expiredGrant, crossOrgGrant } =
			await seedExtraTeachers(f);
		const fullClass = await f.addClass({
			displayName: "Waitlist Piano Solo",
			capacity: 1,
		});
		const waitlistService = new WaitlistService({
			waitlistRepo: new InMemoryWaitlistRepository(),
			orgRepo: f.organizations,
			customerRepo: f.customers,
			entitlementCount: async () => 1,
			classRegistrations: f.registrationService,
			repertoire,
		});
		const baseJoin = {
			organizationId: f.organization.id,
			festivalId: f.festival.id,
			festivalClassId: fullClass.id,
			parentCustomerId: f.customer.id,
			childId: f.child.id,
			parentName: "Parent One",
			parentEmail: "parent@example.com",
			parentPhone: "555-0100",
			staffAccessConsent: true,
		};

		for (const badTeacherId of [
			"non-existent-teacher-id",
			expiredGrant.id,
			crossOrgGrant.id,
		]) {
			await expect(
				waitlistService.joinWaitlist({
					...baseJoin,
					teacherMembershipId: badTeacherId,
				}),
			).rejects.toMatchObject({ status: 400 });
		}

		const joined = await waitlistService.joinWaitlist({
			...baseJoin,
			teacherMembershipId: initialGrant.id,
		});
		expect(joined.state).toBe("waitlist");
		const details = await f.registrationService.findDetailsByRegistrationId(
			f.organization.id,
			joined.registrationId,
		);
		expect(details?.teacherMembershipId).toBe(initialGrant.id);
		expect(details?.registrationSnapshot?.teacher).toEqual({
			customerId: f.teacherId,
			membershipId: initialGrant.id,
			name: "Teacher Elena",
		});
	});

	it("2. rejects invalid/inactive/cross-org teacherMembershipId with 400 on unpaid metadata update and refreshes snapshot teacherName on valid update & clear", async () => {
		const { f, app } = await createMetadataHarness();
		const { initialGrant, secondActiveGrant, expiredGrant, crossOrgGrant } =
			await seedExtraTeachers(f);
		const soloClass = await f.addClass({
			displayName: "Piano Solo Edit",
			capacity: 1,
		});
		const wl = await f.createWaitlistReg(soloClass);
		const base = `/organizations/${f.organization.slug}/customer/festivals/${f.festival.shortName}/registration/class-registrations`;
		const patchUrl = `${base}/${wl.registration.id}/metadata`;

		for (const badTeacherId of [
			"does-not-exist",
			expiredGrant.id,
			crossOrgGrant.id,
		]) {
			const res = await app.request(patchUrl, {
				method: "PATCH",
				headers: PHASE3_CUSTOMER_HEADERS,
				body: JSON.stringify({ teacherMembershipId: badTeacherId }),
			});
			expect(res.status).toBe(400);
		}

		// First valid update sets initial active teacher (Elena)
		const firstPatch = await app.request(patchUrl, {
			method: "PATCH",
			headers: PHASE3_CUSTOMER_HEADERS,
			body: JSON.stringify({ teacherMembershipId: initialGrant.id }),
		});
		expect(firstPatch.status).toBe(200);
		const firstBody = (await firstPatch.json()) as {
			metadata: ClassRegistrationMetadata;
		};
		expect(firstBody.metadata.teacherMembershipId).toBe(initialGrant.id);
		expect(firstBody.metadata.registrationSnapshot?.teacher).toEqual({
			customerId: f.teacherId,
			membershipId: initialGrant.id,
			name: "Teacher Elena",
		});

		// Second valid update switches to second active teacher (Marcus)
		const secondPatch = await app.request(patchUrl, {
			method: "PATCH",
			headers: PHASE3_CUSTOMER_HEADERS,
			body: JSON.stringify({ teacherMembershipId: secondActiveGrant.id }),
		});
		expect(secondPatch.status).toBe(200);
		const secondBody = (await secondPatch.json()) as {
			metadata: ClassRegistrationMetadata;
		};
		expect(secondBody.metadata.teacherMembershipId).toBe(secondActiveGrant.id);
		expect(secondBody.metadata.registrationSnapshot?.teacher).toEqual({
			customerId: "teacher-second",
			membershipId: secondActiveGrant.id,
			name: "Teacher Marcus",
		});

		// Canonical GET returns refreshed teacherName (not stale Elena)
		const listRes = await app.request(base, {
			method: "GET",
			headers: { Cookie: PHASE3_CUSTOMER_HEADERS.Cookie },
		});
		expect(listRes.status).toBe(200);
		const listBody = (await listRes.json()) as {
			registrations: CustomerClassRegistrationPhase3Item[];
		};
		const item = listBody.registrations.find(
			(r) => r.registrationId === wl.registration.id,
		);
		expect(item?.metadata?.teacherMembershipId).toBe(secondActiveGrant.id);
		expect(item?.metadata?.teacherName).toBe("Teacher Marcus");

		// Clearing teacherMembershipId with null clears teacherName as well
		const clearPatch = await app.request(patchUrl, {
			method: "PATCH",
			headers: PHASE3_CUSTOMER_HEADERS,
			body: JSON.stringify({ teacherMembershipId: null }),
		});
		expect(clearPatch.status).toBe(200);
		const afterClearRes = await app.request(base, {
			method: "GET",
			headers: { Cookie: PHASE3_CUSTOMER_HEADERS.Cookie },
		});
		const afterClearBody = (await afterClearRes.json()) as {
			registrations: CustomerClassRegistrationPhase3Item[];
		};
		const clearedItem = afterClearBody.registrations.find(
			(r) => r.registrationId === wl.registration.id,
		);
		expect(clearedItem?.metadata?.teacherMembershipId).toBe("");
		expect(clearedItem?.metadata?.teacherName).toBeNull();
	});

	it("3. hydrates saved instrumentId from details.registrationSnapshot.instrument onto canonical offer completion DTO", async () => {
		const { f, repertoire, app } = await createMetadataHarness();
		const { initialGrant } = await seedExtraTeachers(f);
		const instrument = await f.organizations.createRegistrationCatalogValue({
			organizationId: f.organization.id,
			kind: "instrument",
			displayName: "Grand Piano",
			normalizedName: "grand-piano",
		});
		const fullClass = await f.addClass({
			displayName: "Offer Hydration Piano",
			capacity: 1,
		});
		const waitlistService = new WaitlistService({
			waitlistRepo: new InMemoryWaitlistRepository(),
			orgRepo: f.organizations,
			customerRepo: f.customers,
			entitlementCount: async () => 1,
			classRegistrations: f.registrationService,
			repertoire,
		});
		const joined = await waitlistService.joinWaitlist({
			organizationId: f.organization.id,
			festivalId: f.festival.id,
			festivalClassId: fullClass.id,
			parentCustomerId: f.customer.id,
			childId: f.child.id,
			parentName: "Parent One",
			parentEmail: "parent@example.com",
			parentPhone: "555-0100",
			staffAccessConsent: true,
			teacherMembershipId: initialGrant.id,
			instrumentId: instrument.id,
		});
		await f.registrationService.offerWaitlistRegistration({
			organizationId: f.organization.id,
			registrationId: joined.registrationId,
			actor: { actorType: "admin", actorId: "admin-1" },
		});

		const listUrl = `/organizations/${f.organization.slug}/customer/festivals/${f.festival.shortName}/registration/class-registrations`;
		const listRes = await app.request(listUrl, {
			method: "GET",
			headers: { Cookie: PHASE3_CUSTOMER_HEADERS.Cookie },
		});
		expect(listRes.status).toBe(200);
		const body = (await listRes.json()) as {
			registrations: CustomerClassRegistrationPhase3Item[];
		};
		const offer = body.registrations.find(
			(r) => r.registrationId === joined.registrationId,
		);
		expect(offer?.state).toBe("available_for_registration");
		expect(offer?.canCompleteOffer).toBe(true);
		expect(offer?.metadata?.instrumentId).toBe(instrument.id);
		expect(offer?.instrumentId).toBe(instrument.id);
		expect(offer?.metadata?.teacherName).toBe("Teacher Elena");
	});
});
