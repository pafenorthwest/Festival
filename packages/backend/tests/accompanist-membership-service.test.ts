import { describe, expect, it } from "bun:test";
import { randomUUID } from "node:crypto";
import type {
	AccompanistMembershipGrant,
	CreateEntitlementGrantSnapshotInput,
	EntitlementGrantSnapshot,
	MembershipDivisionSelectionPolicy,
	OrganizationDivision,
} from "@festival/common";
import { lifecycleForEntitlementRead } from "../src/commerce/entitlement-lifecycle.js";
import {
	AccompanistMembershipConflictError,
	type CreateAccompanistMembershipGrantInput,
	type CreateMembershipProductRecordInput,
	type MembershipCustomerContact,
	MembershipEntitlementService,
	type ProductRecord,
} from "../src/domains/teacher-directory/index.js";

function createEntitlementTestStore(
	getNow: () => Date,
	policy: MembershipDivisionSelectionPolicy,
) {
	const orgs = new Map<string, { id: string; name: string; slug: string }>();
	const divisions = new Map<string, OrganizationDivision>();
	const products = new Map<string, ProductRecord>();
	const teacherGrants = new Map<string, EntitlementGrantSnapshot>();
	const accompanistGrants = new Map<string, AccompanistMembershipGrant>();
	const revokedIds = new Set<string>();
	const contacts = new Map<string, MembershipCustomerContact>();
	const identityEmails = new Map<string, string>();

	const store = {
		async createOrganization(input: { name: string; slug: string }) {
			const org = { id: randomUUID(), ...input };
			orgs.set(org.id, org);
			return org;
		},
		async createDivision(input: {
			organizationId: string;
			displayName: string;
			normalizedName: string;
		}) {
			const nowIso = getNow().toISOString();
			const div: OrganizationDivision = {
				id: randomUUID(),
				...input,
				displayOrder: 0,
				isActive: true,
				createdAtIso: nowIso,
				updatedAtIso: nowIso,
			};
			divisions.set(div.id, div);
			return div;
		},
		async listDivisions(organizationId: string, activeOnly = false) {
			return [...divisions.values()].filter(
				(d) =>
					d.organizationId === organizationId && (!activeOnly || d.isActive),
			);
		},
		async getOrganizationTimezone() {
			return "UTC";
		},
		async getAccompanistDivisionPolicy(organizationId: string) {
			return {
				organizationId,
				policy,
				updatedAtIso: getNow().toISOString(),
			};
		},
		async createMembershipProductRecord(
			input: CreateMembershipProductRecordInput,
		) {
			const nowIso = getNow().toISOString();
			const prod: ProductRecord = {
				id: randomUUID(),
				...input,
				productCategory: "membership",
				createdAtIso: nowIso,
				updatedAtIso: nowIso,
			};
			products.set(prod.id, prod);
			return prod;
		},
		async listMembershipProductRecords(organizationId: string) {
			return [...products.values()].filter(
				(p) => p.organizationId === organizationId,
			);
		},
		async findMembershipProductRecordByClass(
			organizationId: string,
			entitlementClass: string,
		) {
			return (
				[...products.values()].find(
					(p) =>
						p.organizationId === organizationId &&
						p.entitlementClass === entitlementClass &&
						p.isActive,
				) ?? null
			);
		},
		async createEntitlementGrantSnapshot(
			input: CreateEntitlementGrantSnapshotInput,
		) {
			const grant: EntitlementGrantSnapshot = {
				...input,
				id: randomUUID(),
				createdAtIso: getNow().toISOString(),
			};
			teacherGrants.set(grant.id, grant);
			if (input.verifiedIdentityEmail) {
				identityEmails.set(
					`${input.organizationId}\0${input.customerId}`,
					input.verifiedIdentityEmail,
				);
			}
			return grant;
		},
		async listEntitlementGrantSnapshots(
			organizationId: string,
			customerId?: string,
		) {
			const today = getNow().toISOString().slice(0, 10);
			return [...teacherGrants.values()]
				.filter(
					(g) =>
						g.organizationId === organizationId &&
						(!customerId || g.customerId === customerId),
				)
				.map((g) => ({
					...g,
					status: revokedIds.has(g.id)
						? ("revoked" as const)
						: lifecycleForEntitlementRead(g, today),
				}));
		},
		async findMembershipCustomerContacts(
			organizationId: string,
			customerIds: string[],
		) {
			const map = new Map<string, MembershipCustomerContact>();
			for (const id of customerIds) {
				const explicit = contacts.get(`${organizationId}\0${id}`);
				const identityEmail = identityEmails.get(`${organizationId}\0${id}`);
				const email = explicit?.email ?? identityEmail;
				if (explicit || email) {
					map.set(id, {
						...explicit,
						customerId: id,
						...(email ? { email } : {}),
					});
				}
			}
			return map;
		},
		async revokeEntitlement(input: {
			organizationId?: string;
			entitlementId: string;
			actorUserId?: string;
			reason?: string;
			revokedAtIso?: string;
		}) {
			revokedIds.add(input.entitlementId);
			return { existing: false };
		},
		async createAccompanistMembershipGrant(
			input: CreateAccompanistMembershipGrantInput,
		) {
			const today = getNow().toISOString().slice(0, 10);
			const status = lifecycleForEntitlementRead(input, today);
			const grant: AccompanistMembershipGrant = {
				...input,
				id: randomUUID(),
				status,
				isCurrent: status === "active",
				createdAtIso: getNow().toISOString(),
			};
			accompanistGrants.set(grant.id, grant);
			return grant;
		},
		async listAccompanistMembershipGrants(input: {
			organizationId: string;
			customerId?: string;
			currentOnly?: boolean;
		}) {
			const today = getNow().toISOString().slice(0, 10);
			return [...accompanistGrants.values()]
				.map((g) => {
					const status = revokedIds.has(g.id)
						? ("revoked" as const)
						: lifecycleForEntitlementRead(g, today);
					return {
						...g,
						status,
						isCurrent: status === "active",
					};
				})
				.filter(
					(g) =>
						g.organizationId === input.organizationId &&
						(!input.customerId || g.customerId === input.customerId) &&
						(!input.currentOnly || g.status === "active"),
				);
		},
		setCustomerContact(
			organizationId: string,
			contact: MembershipCustomerContact,
		) {
			const name = contact.name?.trim();
			const email = contact.email?.trim();
			contacts.set(`${organizationId}\0${contact.customerId}`, {
				customerId: contact.customerId,
				...(name ? { name } : {}),
				...(email ? { email } : {}),
				...(contact.phone ? { phone: contact.phone } : {}),
				...(contact.city ? { city: contact.city } : {}),
			});
		},
	};
	return store;
}

async function setup(policy: MembershipDivisionSelectionPolicy = "one_to_all") {
	let now = new Date("2026-09-12T12:00:00.000Z");
	const repository = createEntitlementTestStore(() => now, policy);
	const organization = await repository.createOrganization({
		name: "Festival",
		slug: "festival",
	});
	const division = await repository.createDivision({
		organizationId: organization.id,
		displayName: "Piano",
		normalizedName: "piano",
	});
	const domainService = new MembershipEntitlementService({
		entitlements: repository,
		products: repository,
		organizations: repository,
		now: () => now,
	});
	const service = {
		acquire: (
			input: Parameters<typeof domainService.acquireAccompanistMembership>[0],
		) => domainService.acquireAccompanistMembership(input),
		listCurrentRoster: (organizationId: string) =>
			domainService.listCurrentRoster(organizationId),
		listEntitlementReport: (
			organizationId: string,
			filters: Parameters<typeof domainService.listEntitlementReport>[1],
			page: Parameters<typeof domainService.listEntitlementReport>[2],
		) => domainService.listEntitlementReport(organizationId, filters, page),
		getSummaryCounts: (organizationId: string) =>
			domainService.getSummaryCounts(organizationId),
	};
	return {
		repository,
		organization,
		division,
		service,
		setNow(value: string) {
			now = new Date(value);
		},
	};
}

describe("AccompanistMembershipService", () => {
	it("explains the two-division limit and accepts a corrected registration", async () => {
		const { repository, organization, division, service } =
			await setup("one_to_two");
		const strings = await repository.createDivision({
			organizationId: organization.id,
			displayName: "Strings",
			normalizedName: "strings",
		});
		const winds = await repository.createDivision({
			organizationId: organization.id,
			displayName: "Winds",
			normalizedName: "winds",
		});
		const acquire = (divisionIds: string[]) =>
			service.acquire({
				organizationId: organization.id,
				organizationTimezone: "UTC",
				customerId: "customer-1",
				verifiedShopifyCustomerEmail: "shopper@example.com",
				payload: {
					name: "Ava Piano",
					email: "ava@example.com",
					city: "Seattle",
					phone: "+1 206 555 0100",
					divisionIds,
				},
			});
		await expect(
			acquire([division.id, strings.id, winds.id]),
		).rejects.toMatchObject({
			status: 400,
			message:
				"You can select at most two divisions. Deselect the extra divisions.",
		});
		expect(
			await repository.listAccompanistMembershipGrants({
				organizationId: organization.id,
			}),
		).toEqual([]);
		expect((await acquire([division.id, strings.id])).membership.status).toBe(
			"active",
		);
	});

	it("acquires without staffAccessConsent and rejects deprecated staffAccessConsent fields with 400", async () => {
		const { repository, organization, division, service } = await setup();
		const basePayload = {
			name: "Ava Piano",
			email: "ava@example.com",
			city: "Seattle",
			phone: "+1 206 555 0100",
			divisionIds: [division.id],
		};

		for (const staffAccessConsent of [true, false] as const) {
			await expect(
				service.acquire({
					organizationId: organization.id,
					organizationTimezone: "UTC",
					customerId: "customer-1",
					verifiedShopifyCustomerEmail: "shopper@example.com",
					payload: {
						...basePayload,
						staffAccessConsent,
					} as unknown as Parameters<typeof service.acquire>[0]["payload"],
				}),
			).rejects.toMatchObject({
				status: 400,
				message: "Accompanist form contains unsupported fields.",
			});
			expect(
				await repository.listAccompanistMembershipGrants({
					organizationId: organization.id,
				}),
			).toEqual([]);
		}

		const acquired = await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "shopper@example.com",
			payload: basePayload,
		});
		expect(acquired.membership.status).toBe("active");
	});

	it("creates immutable current membership contact and division snapshots without checkout", async () => {
		const { organization, division, service } = await setup();
		const result = await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "America/Los_Angeles",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "SHOPPER@example.com",
			payload: {
				name: "Ava Piano",
				email: "AVA@example.com",
				city: "Seattle",
				phone: "+1 206 555 0100",
				divisionIds: [division.id],
			},
		});
		expect(result.membership).toMatchObject({
			status: "active",
			startsOn: "2026-09-12",
			endsOn: "2027-09-12",
		});
	});

	it("rejects a current membership outside the renewal window", async () => {
		const { organization, division, service } = await setup();
		const payload = {
			name: "Ava Piano",
			email: "ava@example.com",
			city: "Seattle",
			phone: "+1 206 555 0100",
			divisionIds: [division.id],
		};
		await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "shopper@example.com",
			payload,
		});
		await expect(
			service.acquire({
				organizationId: organization.id,
				organizationTimezone: "UTC",
				customerId: "customer-1",
				verifiedShopifyCustomerEmail: "shopper@example.com",
				payload,
			}),
		).rejects.toMatchObject({ status: 409 });
	});

	it("allows reacquisition after a prior entitlement is revoked", async () => {
		const { repository, organization, division, service } = await setup();
		const input = {
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "shopper@example.com",
			payload: {
				name: "Ava Piano",
				email: "ava@example.com",
				city: "Seattle",
				phone: "+1 206 555 0100",
				divisionIds: [division.id],
			},
		};
		await service.acquire(input);
		const [prior] = await repository.listAccompanistMembershipGrants({
			organizationId: organization.id,
			customerId: input.customerId,
		});
		if (!prior) throw new Error("Expected Accompanist entitlement.");
		await repository.revokeEntitlement({
			organizationId: organization.id,
			entitlementId: prior.id,
			actorUserId: "admin",
			reason: "Refunded",
			revokedAtIso: "2026-09-12T13:00:00.000Z",
		});

		await expect(service.acquire(input)).resolves.toMatchObject({
			membership: { status: "active" },
		});
		expect(
			await repository.listAccompanistMembershipGrants({
				organizationId: organization.id,
				customerId: input.customerId,
			}),
		).toMatchObject([{ status: "revoked" }, { status: "active" }]);
	});

	it("returns a conflict when the repository settles a concurrent acquisition", async () => {
		const { repository, organization, division, service } = await setup();
		repository.createAccompanistMembershipGrant = async () => {
			throw new AccompanistMembershipConflictError();
		};
		await expect(
			service.acquire({
				organizationId: organization.id,
				organizationTimezone: "UTC",
				customerId: "customer-1",
				verifiedShopifyCustomerEmail: "shopper@example.com",
				payload: {
					name: "Ava Piano",
					email: "ava@example.com",
					city: "Seattle",
					phone: "+1 206 555 0100",
					divisionIds: [division.id],
				},
			}),
		).rejects.toMatchObject({ status: 409 });
	});

	it("keeps the prior grant and schedules a successor inside the 30-day renewal window", async () => {
		const { repository, organization, division, service, setNow } =
			await setup();
		const payload = {
			name: "Ava Piano",
			email: "ava@example.com",
			city: "Seattle",
			phone: "+1 206 555 0100",
			divisionIds: [division.id],
		};
		await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "shopper@example.com",
			payload,
		});
		setNow("2027-08-14T12:00:00.000Z");
		const scheduled = await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "shopper@example.com",
			payload: { ...payload, city: "Tacoma" },
		});
		expect(scheduled.membership.status).toBe("scheduled");
		const grants = await repository.listAccompanistMembershipGrants({
			organizationId: organization.id,
		});
		expect(grants).toHaveLength(2);
		expect(grants[0]).toMatchObject({
			status: "active",
			isCurrent: true,
			contact: { city: "Seattle" },
		});
		expect(grants[1]).toMatchObject({
			status: "scheduled",
			isCurrent: false,
			contact: { city: "Tacoma" },
		});
		expect(grants[1]?.startsOn).toBe(grants[0]?.endsOn);
		expect(await service.listCurrentRoster(organization.id)).toMatchObject({
			accompanists: [{ startsOn: "2026-09-12" }],
		});
	});

	it("derives expired status and excludes expired grants from current-only reads", async () => {
		const { repository, organization, division, service, setNow } =
			await setup();
		await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "shopper@example.com",
			payload: {
				name: "Ava Piano",
				email: "ava@example.com",
				city: "Seattle",
				phone: "+1 206 555 0100",
				divisionIds: [division.id],
			},
		});
		setNow("2027-09-12T12:00:00.000Z");
		expect(
			await repository.listAccompanistMembershipGrants({
				organizationId: organization.id,
			}),
		).toMatchObject([{ status: "expired", isCurrent: false }]);
		expect(
			await repository.listAccompanistMembershipGrants({
				organizationId: organization.id,
				currentOnly: true,
			}),
		).toEqual([]);
	});

	it("uses the verified Shopify email instead of the submitted contact email", async () => {
		const { repository, organization, division, service } = await setup();
		const payload = {
			name: "Ava Piano",
			email: "shared-contact@example.com",
			city: "Seattle",
			phone: "+1 206 555 0100",
			divisionIds: [division.id],
		};
		await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "SHOPPER@One.example",
			payload,
		});
		await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-2",
			verifiedShopifyCustomerEmail: "SHOPPER@Two.example",
			payload,
		});
		const grants = await repository.listAccompanistMembershipGrants({
			organizationId: organization.id,
		});
		expect(grants).toHaveLength(2);
		expect(grants.map((grant) => grant.normalizedEmail)).toEqual([
			"shopper@one.example",
			"shopper@two.example",
		]);
		expect(grants.map((grant) => grant.contact.email)).toEqual([
			"shared-contact@example.com",
			"shared-contact@example.com",
		]);
	});

	it("rejects submission without a verified Shopify customer email", async () => {
		const { organization, division, service } = await setup();
		await expect(
			service.acquire({
				organizationId: organization.id,
				organizationTimezone: "UTC",
				customerId: "customer-1",
				payload: {
					name: "Ava Piano",
					email: "ava@example.com",
					city: "Seattle",
					phone: "+1 206 555 0100",
					divisionIds: [division.id],
				},
			}),
		).rejects.toMatchObject({ status: 422 });
	});

	it("allows a customer holding a Teacher membership to simultaneously acquire an Accompanist membership", async () => {
		const { repository, organization, division, service } = await setup();
		const offering = await repository.createMembershipProductRecord({
			organizationId: organization.id,
			entitlementClass: "teacher_membership",
			durationDays: 365,
			isActive: true,
			shopifyProductGid: "gid://shopify/Product/teacher",
			shopifyVariantGid: "gid://shopify/ProductVariant/teacher",
			productNameSnapshot: "Teacher Membership",
		});
		await repository.createEntitlementGrantSnapshot({
			organizationId: organization.id,
			customerId: "customer-1",
			entitlementClass: "teacher_membership",
			offeringId: offering.id,
			durationDays: 365,
			divisionId: division.id,
			divisionNameSnapshot: division.displayName,
			paidAmount: "75.00",
			paidCurrencyCode: "USD",
			checkoutIntentId: "checkout-teacher-1",
			shopifyOrderGid: "gid://shopify/Order/teacher-1",
			shopifyOrderLineGid: "gid://shopify/LineItem/teacher-1",
			startsOn: "2026-09-12",
			endsOn: "2027-09-12",
			status: "active",
			verifiedIdentityEmail: "shopper@example.com",
		});

		const result = await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "customer-1",
			verifiedShopifyCustomerEmail: "shopper@example.com",
			payload: {
				name: "Ava Accompanist",
				email: "ava@example.com",
				city: "Seattle",
				phone: "+1 206 555 0100",
				divisionIds: [division.id],
			},
		});

		expect(result.membership).toMatchObject({
			status: "active",
			startsOn: "2026-09-12",
			endsOn: "2027-09-12",
		});

		const teacherGrants = await repository.listEntitlementGrantSnapshots(
			organization.id,
			"customer-1",
		);
		const accompanistGrants = await repository.listAccompanistMembershipGrants({
			organizationId: organization.id,
			customerId: "customer-1",
		});

		expect(teacherGrants).toHaveLength(1);
		expect(teacherGrants[0].status).toBe("active");
		expect(accompanistGrants).toHaveLength(1);
		expect(accompanistGrants[0].status).toBe("active");
	});

	describe("listCurrentRoster", () => {
		it("includes active teachers and accompanists in a unified sorted roster", async () => {
			const { repository, organization, division, service } = await setup();

			await service.acquire({
				organizationId: organization.id,
				organizationTimezone: "UTC",
				customerId: "cust-accompanist",
				verifiedShopifyCustomerEmail: "acc@example.com",
				payload: {
					name: "Beth Accompanist",
					email: "acc@example.com",
					city: "Seattle",
					phone: "+1 206 555 0101",
					divisionIds: [division.id],
				},
			});

			const offering = await repository.createMembershipProductRecord({
				organizationId: organization.id,
				entitlementClass: "teacher_membership",
				durationDays: 365,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/teacher",
				shopifyVariantGid: "gid://shopify/ProductVariant/teacher",
				productNameSnapshot: "Teacher Membership",
			});

			await repository.createEntitlementGrantSnapshot({
				organizationId: organization.id,
				customerId: "cust-teacher",
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "75.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "checkout-teacher-active",
				shopifyOrderGid: "gid://shopify/Order/teacher-active",
				shopifyOrderLineGid: "gid://shopify/LineItem/teacher-active",
				startsOn: "2026-09-12",
				endsOn: "2027-09-12",
				status: "active",
				verifiedIdentityEmail: "teacher@example.com",
			});

			repository.setCustomerContact(organization.id, {
				customerId: "cust-teacher",
				name: "Aaron Teacher",
				email: "teacher@example.com",
				phone: "+1 206 555 0102",
				city: "Bellevue",
			});

			const result = await service.listCurrentRoster(organization.id);
			expect(result.roster).toHaveLength(2);

			expect(result.roster[0]).toEqual({
				membershipType: "Teacher",
				offeringName: "Teacher Membership",
				source: "teacher_checkout",
				status: "active",
				startsOn: "2026-09-12",
				endsOn: "2027-09-12",
				name: "Aaron Teacher",
				email: "teacher@example.com",
				phone: "+1 206 555 0102",
				city: "Bellevue",
				divisions: [
					{
						divisionId: division.id,
						divisionName: division.displayName,
					},
				],
			});

			expect(result.roster[1]).toEqual({
				membershipType: "Accompanist",
				offeringName: "Accompanist Membership",
				source: "accompanist_form",
				status: "active",
				startsOn: "2026-09-12",
				endsOn: "2027-09-12",
				name: "Beth Accompanist",
				email: "acc@example.com",
				phone: "+1 206 555 0101",
				city: "Seattle",
				divisions: [
					{
						divisionId: division.id,
						divisionName: division.displayName,
					},
				],
			});

			expect(result.accompanists).toHaveLength(1);
			expect(result.accompanists[0].name).toBe("Beth Accompanist");
		});

		it("resolves teacher contact from customer profile with fallback email", async () => {
			const { repository, organization, division, service } = await setup();

			const offering = await repository.createMembershipProductRecord({
				organizationId: organization.id,
				entitlementClass: "teacher_membership",
				durationDays: 365,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/teacher",
				shopifyVariantGid: "gid://shopify/ProductVariant/teacher",
				productNameSnapshot: "Annual Teacher Pass",
			});

			await repository.createEntitlementGrantSnapshot({
				organizationId: organization.id,
				customerId: "cust-teacher-profile",
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "80.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "checkout-teacher-profile",
				shopifyOrderGid: "gid://shopify/Order/teacher-profile",
				shopifyOrderLineGid: "gid://shopify/LineItem/teacher-profile",
				startsOn: "2026-09-12",
				endsOn: "2027-09-12",
				status: "active",
				verifiedIdentityEmail: "identity-email@example.com",
			});

			repository.setCustomerContact(organization.id, {
				customerId: "cust-teacher-profile",
				name: "Clara Schumann",
				phone: "+1 425 555 1234",
				city: "Kirkland",
			});

			const { roster } = await service.listCurrentRoster(organization.id);
			expect(roster).toHaveLength(1);
			expect(roster[0]).toMatchObject({
				membershipType: "Teacher",
				offeringName: "Annual Teacher Pass",
				name: "Clara Schumann",
				email: "identity-email@example.com",
				phone: "+1 425 555 1234",
				city: "Kirkland",
			});
		});

		it("enforces strict allowlist and redacts sensitive commercial metadata", async () => {
			const { repository, organization, division, service } = await setup();

			const offering = await repository.createMembershipProductRecord({
				organizationId: organization.id,
				entitlementClass: "teacher_membership",
				durationDays: 365,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/teacher",
				shopifyVariantGid: "gid://shopify/ProductVariant/teacher",
				productNameSnapshot: "Teacher Membership",
			});

			await repository.createEntitlementGrantSnapshot({
				organizationId: organization.id,
				customerId: "cust-teacher-sensitive",
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "99.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "checkout-secret-123",
				shopifyOrderGid: "gid://shopify/Order/secret-gid-456",
				shopifyOrderLineGid: "gid://shopify/LineItem/secret-line-789",
				startsOn: "2026-09-12",
				endsOn: "2027-09-12",
				status: "active",
				verifiedIdentityEmail: "sensitive@example.com",
			});

			repository.setCustomerContact(organization.id, {
				customerId: "cust-teacher-sensitive",
				name: "Secret Teacher",
				email: "sensitive@example.com",
			});

			const { roster } = await service.listCurrentRoster(organization.id);
			expect(roster).toHaveLength(1);
			const entry = roster[0] as unknown as Record<string, unknown>;

			expect(entry.checkoutIntentId).toBeUndefined();
			expect(entry.shopifyOrderGid).toBeUndefined();
			expect(entry.shopifyOrderLineGid).toBeUndefined();
			expect(entry.paidAmount).toBeUndefined();
			expect(entry.paidCurrencyCode).toBeUndefined();
			expect(entry.customerId).toBeUndefined();

			const allowedKeys = new Set([
				"membershipType",
				"offeringName",
				"source",
				"status",
				"startsOn",
				"endsOn",
				"name",
				"email",
				"phone",
				"city",
				"divisions",
			]);
			for (const key of Object.keys(entry)) {
				expect(allowedKeys.has(key)).toBe(true);
			}
		});

		it("handles absent optional contact fields gracefully", async () => {
			const { repository, organization, division, service } = await setup();

			const offering = await repository.createMembershipProductRecord({
				organizationId: organization.id,
				entitlementClass: "teacher_membership",
				durationDays: 365,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/teacher",
				shopifyVariantGid: "gid://shopify/ProductVariant/teacher",
				productNameSnapshot: "Teacher Membership",
			});

			await repository.createEntitlementGrantSnapshot({
				organizationId: organization.id,
				customerId: "cust-teacher-minimal",
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "75.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "checkout-minimal",
				shopifyOrderGid: "gid://shopify/Order/minimal",
				shopifyOrderLineGid: "gid://shopify/LineItem/minimal",
				startsOn: "2026-09-12",
				endsOn: "2027-09-12",
				status: "active",
				verifiedIdentityEmail: "minimal@example.com",
			});

			const { roster } = await service.listCurrentRoster(organization.id);
			expect(roster).toHaveLength(1);
			expect(roster[0].phone).toBeUndefined();
			expect(roster[0].city).toBeUndefined();
			expect(roster[0].email).toBe("minimal@example.com");
			expect(roster[0].name).toBeUndefined();
		});

		it("excludes revoked, expired, and scheduled teacher grants from current roster", async () => {
			const { repository, organization, division, service } = await setup();

			const offering = await repository.createMembershipProductRecord({
				organizationId: organization.id,
				entitlementClass: "teacher_membership",
				durationDays: 365,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/teacher",
				shopifyVariantGid: "gid://shopify/ProductVariant/teacher",
				productNameSnapshot: "Teacher Membership",
			});

			await repository.createEntitlementGrantSnapshot({
				organizationId: organization.id,
				customerId: "cust-teacher-future",
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "75.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "checkout-future",
				shopifyOrderGid: "gid://shopify/Order/future",
				shopifyOrderLineGid: "gid://shopify/LineItem/future",
				startsOn: "2027-01-01",
				endsOn: "2028-01-01",
				status: "scheduled",
				verifiedIdentityEmail: "future@example.com",
			});

			await repository.createEntitlementGrantSnapshot({
				organizationId: organization.id,
				customerId: "cust-teacher-past",
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "75.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "checkout-past",
				shopifyOrderGid: "gid://shopify/Order/past",
				shopifyOrderLineGid: "gid://shopify/LineItem/past",
				startsOn: "2025-01-01",
				endsOn: "2026-01-01",
				status: "expired",
				verifiedIdentityEmail: "past@example.com",
			});

			const { roster } = await service.listCurrentRoster(organization.id);
			expect(roster).toEqual([]);
		});
	});
});

const ALL_ON_ONE_PAGE = { page: 1, pageSize: 100 };

describe("AccompanistMembershipService.listEntitlementReport", () => {
	async function seedReport() {
		const context = await setup();
		const { repository, organization, division, service } = context;
		const offering = await repository.createMembershipProductRecord({
			organizationId: organization.id,
			entitlementClass: "teacher_membership",
			durationDays: 365,
			isActive: true,
			shopifyProductGid: "gid://shopify/Product/teacher",
			shopifyVariantGid: "gid://shopify/ProductVariant/teacher",
			productNameSnapshot: "Annual Teacher Pass",
		});
		const teacherGrant = (
			customerId: string,
			overrides: { startsOn: string; endsOn: string; status: string },
		) =>
			repository.createEntitlementGrantSnapshot({
				organizationId: organization.id,
				customerId,
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "75.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: `checkout-${customerId}`,
				shopifyOrderGid: `gid://shopify/Order/${customerId}`,
				shopifyOrderLineGid: `gid://shopify/LineItem/${customerId}`,
				verifiedIdentityEmail: `${customerId}@example.com`,
				...overrides,
			} as Parameters<typeof repository.createEntitlementGrantSnapshot>[0]);
		await teacherGrant("cust-active", {
			startsOn: "2026-09-12",
			endsOn: "2027-09-12",
			status: "active",
		});
		await teacherGrant("cust-expired", {
			startsOn: "2025-01-01",
			endsOn: "2026-01-01",
			status: "expired",
		});
		await teacherGrant("cust-scheduled", {
			startsOn: "2027-01-01",
			endsOn: "2028-01-01",
			status: "scheduled",
		});
		const revokedGrant = await teacherGrant("cust-revoked", {
			startsOn: "2026-09-12",
			endsOn: "2027-09-12",
			status: "active",
		});
		await repository.revokeEntitlement({
			organizationId: organization.id,
			entitlementId: revokedGrant.id,
			actorUserId: "admin-user",
			reason: "Refunded",
			revokedAtIso: "2026-09-13T00:00:00.000Z",
		});
		for (const [id, name] of [
			["cust-active", "Aaron Teacher"],
			["cust-expired", "Erin Expired"],
			["cust-scheduled", "Sam Scheduled"],
			["cust-revoked", "Rita Revoked"],
		] as const) {
			repository.setCustomerContact(organization.id, {
				customerId: id,
				name,
				email: `${id}@example.com`,
				phone: "+1 206 555 0199",
				city: "Private City",
			});
		}
		await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "cust-accompanist",
			verifiedShopifyCustomerEmail: "acc@example.com",
			payload: {
				name: "Beth Accompanist",
				email: "acc@example.com",
				city: "Seattle",
				phone: "+1 206 555 0101",
				divisionIds: [division.id],
			},
		});
		return context;
	}

	it("lists teacher and accompanist entitlements in every lifecycle status, sorted by customer", async () => {
		const { organization, service } = await seedReport();
		const { entries } = await service.listEntitlementReport(
			organization.id,
			{},
			ALL_ON_ONE_PAGE,
		);
		expect(
			entries.map((entry) => [
				entry.customerName,
				entry.entitlementClass,
				entry.status,
			]),
		).toEqual([
			["Aaron Teacher", "teacher_membership", "active"],
			["Beth Accompanist", "accompanist_membership", "active"],
			["Erin Expired", "teacher_membership", "expired"],
			["Rita Revoked", "teacher_membership", "revoked"],
			["Sam Scheduled", "teacher_membership", "scheduled"],
		]);
		expect(entries[0]).toMatchObject({
			offeringName: "Annual Teacher Pass",
			source: "teacher_checkout",
			startsOn: "2026-09-12",
			endsOn: "2027-09-12",
			customerEmail: "cust-active@example.com",
		});
		expect(entries[1]).toMatchObject({
			offeringName: "Accompanist Membership",
			source: "accompanist_form",
		});
	});

	it("falls back to customerEmail when customerName is missing or empty when sorting entries", async () => {
		const context = await setup();
		const { repository, organization, division, service } = context;
		const offering = await repository.createMembershipProductRecord({
			organizationId: organization.id,
			entitlementClass: "teacher_membership",
			durationDays: 365,
			isActive: true,
			shopifyProductGid: "gid://shopify/Product/teacher",
			shopifyVariantGid: "gid://shopify/ProductVariant/teacher",
			productNameSnapshot: "Annual Teacher Pass",
		});
		const createGrant = (customerId: string) =>
			repository.createEntitlementGrantSnapshot({
				organizationId: organization.id,
				customerId,
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "75.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: `checkout-${customerId}`,
				shopifyOrderGid: `gid://shopify/Order/${customerId}`,
				shopifyOrderLineGid: `gid://shopify/LineItem/${customerId}`,
				verifiedIdentityEmail: `${customerId}@example.com`,
				startsOn: "2026-09-12",
				endsOn: "2027-09-12",
				status: "active",
			} as Parameters<typeof repository.createEntitlementGrantSnapshot>[0]);

		await createGrant("cust-b");
		await createGrant("cust-a");
		await createGrant("cust-c");

		repository.setCustomerContact(organization.id, {
			customerId: "cust-b",
			name: "Bob",
			email: "bob@example.com",
		});
		repository.setCustomerContact(organization.id, {
			customerId: "cust-a",
			name: "",
			email: "alice@example.com",
		});
		repository.setCustomerContact(organization.id, {
			customerId: "cust-c",
			email: "charlie@example.com",
		});

		const report = await service.listEntitlementReport(
			organization.id,
			{},
			ALL_ON_ONE_PAGE,
		);

		expect(
			report.entries.map((entry) => [entry.customerName, entry.customerEmail]),
		).toEqual([
			[undefined, "alice@example.com"],
			["Bob", "bob@example.com"],
			[undefined, "charlie@example.com"],
		]);
	});

	it("filters by entitlement class, status, and customer search", async () => {
		const { organization, service } = await seedReport();
		const names = async (
			filters: Parameters<typeof service.listEntitlementReport>[1],
		) =>
			(
				await service.listEntitlementReport(
					organization.id,
					filters,
					ALL_ON_ONE_PAGE,
				)
			).entries.map((entry) => entry.customerName);
		expect(await names({ entitlementClass: "accompanist_membership" })).toEqual(
			["Beth Accompanist"],
		);
		expect(await names({ status: "expired" })).toEqual(["Erin Expired"]);
		expect(await names({ search: "RITA" })).toEqual(["Rita Revoked"]);
		expect(await names({ search: "cust-sched" })).toEqual(["Sam Scheduled"]);
		expect(
			await names({ entitlementClass: "teacher_membership", status: "active" }),
		).toEqual(["Aaron Teacher"]);
		expect(await names({ search: "no such customer" })).toEqual([]);
	});

	it("returns only the fields needed for the report and never another organization's grants", async () => {
		const { repository, organization, service } = await seedReport();
		const other = await repository.createOrganization({
			name: "Other Festival",
			slug: "other",
		});
		const report = await service.listEntitlementReport(
			organization.id,
			{},
			ALL_ON_ONE_PAGE,
		);
		const { entries } = report;
		for (const entry of entries) {
			expect(Object.keys(entry).sort()).toEqual(
				[
					"customerEmail",
					"customerName",
					"divisions",
					"endsOn",
					"entitlementClass",
					"id",
					"offeringName",
					"source",
					"startsOn",
					"status",
				].sort(),
			);
		}
		expect(JSON.stringify(report)).not.toContain("Private City");
		expect(JSON.stringify(report)).not.toContain("+1 206 555 0199");
		expect(JSON.stringify(report)).not.toContain("+1 206 555 0101");
		expect(
			await service.listEntitlementReport(other.id, {}, ALL_ON_ONE_PAGE),
		).toEqual({
			entries: [],
			total: 0,
			page: 1,
			pageSize: 100,
			totalPages: 1,
			divisions: [],
			editableDivisions: [],
		});
	});

	it("filters by division and lists every division as a filter option", async () => {
		const { repository, organization, service } = await seedReport();
		const voice = await repository.createDivision({
			organizationId: organization.id,
			displayName: "Voice",
			normalizedName: "voice",
		});
		await service.acquire({
			organizationId: organization.id,
			organizationTimezone: "UTC",
			customerId: "cust-singer",
			verifiedShopifyCustomerEmail: "singer@example.com",
			payload: {
				name: "Vera Voice",
				email: "singer@example.com",
				city: "Seattle",
				phone: "+1 206 555 0102",
				divisionIds: [voice.id],
			},
		});
		const voiceOnly = await service.listEntitlementReport(
			organization.id,
			{ divisionId: voice.id },
			ALL_ON_ONE_PAGE,
		);
		expect(voiceOnly.entries.map((entry) => entry.customerName)).toEqual([
			"Vera Voice",
		]);
		expect(voiceOnly.total).toBe(1);
		// Options ignore the active filters so the dropdown never shrinks.
		expect(voiceOnly.divisions.map((d) => d.divisionName)).toEqual([
			"Piano",
			"Voice",
		]);
		const unknown = await service.listEntitlementReport(
			organization.id,
			{ divisionId: "no-such-division" },
			ALL_ON_ONE_PAGE,
		);
		expect(unknown.entries).toEqual([]);
	});

	it("paginates the sorted, filtered entries", async () => {
		const { organization, service } = await seedReport();
		const names = (page: number, filters = {}) =>
			service
				.listEntitlementReport(organization.id, filters, { page, pageSize: 2 })
				.then((report) => ({
					names: report.entries.map((entry) => entry.customerName),
					page: report.page,
					total: report.total,
					totalPages: report.totalPages,
				}));
		expect(await names(1)).toEqual({
			names: ["Aaron Teacher", "Beth Accompanist"],
			page: 1,
			total: 5,
			totalPages: 3,
		});
		expect(await names(3)).toEqual({
			names: ["Sam Scheduled"],
			page: 3,
			total: 5,
			totalPages: 3,
		});
		expect((await names(9)).page).toBe(3);
		expect(await names(1, { status: "expired" })).toEqual({
			names: ["Erin Expired"],
			page: 1,
			total: 1,
			totalPages: 1,
		});
	});

	it("matches customer search by customerEmail in memory", async () => {
		const { organization, service } = await seedReport();
		const reportTeacher = await service.listEntitlementReport(
			organization.id,
			{ search: "CUST-ACTIVE@EXAMPLE.COM" },
			ALL_ON_ONE_PAGE,
		);
		expect(reportTeacher.entries).toHaveLength(1);
		expect(reportTeacher.entries[0]).toMatchObject({
			customerName: "Aaron Teacher",
			customerEmail: "cust-active@example.com",
		});

		const reportAcc = await service.listEntitlementReport(
			organization.id,
			{ search: "acc@" },
			ALL_ON_ONE_PAGE,
		);
		expect(reportAcc.entries).toHaveLength(1);
		expect(reportAcc.entries[0]).toMatchObject({
			customerName: "Beth Accompanist",
			customerEmail: "acc@example.com",
		});
	});

	it("correctly matches division filters for accompanist assigned to multiple divisions", async () => {
		const context = await setup();
		const { repository, organization, division: piano, service } = context;
		const strings = await repository.createDivision({
			organizationId: organization.id,
			displayName: "Strings",
			normalizedName: "strings",
		});
		const voice = await repository.createDivision({
			organizationId: organization.id,
			displayName: "Voice",
			normalizedName: "voice",
		});

		await repository.createAccompanistMembershipGrant({
			organizationId: organization.id,
			customerId: "cust-multi-div",
			source: "accompanist_form",
			offeringNameSnapshot: "Accompanist Membership",
			startsOn: "2026-09-12",
			endsOn: "2027-09-12",
			contact: {
				name: "Morgan Multi",
				email: "multi@example.com",
				city: "Portland",
				phone: "+1 503 555 0199",
			},
			divisions: [
				{ divisionId: piano.id, divisionName: piano.displayName },
				{ divisionId: strings.id, divisionName: strings.displayName },
			],
			normalizedEmail: "multi@example.com",
		});

		const pianoReport = await service.listEntitlementReport(
			organization.id,
			{ divisionId: piano.id },
			ALL_ON_ONE_PAGE,
		);
		expect(pianoReport.entries).toHaveLength(1);
		expect(pianoReport.entries[0].customerName).toBe("Morgan Multi");
		expect(pianoReport.entries[0].divisions).toEqual([
			{ divisionId: piano.id, divisionName: "Piano" },
			{ divisionId: strings.id, divisionName: "Strings" },
		]);

		const stringsReport = await service.listEntitlementReport(
			organization.id,
			{ divisionId: strings.id },
			ALL_ON_ONE_PAGE,
		);
		expect(stringsReport.entries).toHaveLength(1);
		expect(stringsReport.entries[0].customerName).toBe("Morgan Multi");

		const voiceReport = await service.listEntitlementReport(
			organization.id,
			{ divisionId: voice.id },
			ALL_ON_ONE_PAGE,
		);
		expect(voiceReport.entries).toHaveLength(0);
	});

	it("derives non-active lifecycle states (expired, revoked, scheduled) for accompanist grants", async () => {
		const context = await setup();
		const { repository, organization, division, service } = context;

		const createGrant = (
			customerId: string,
			name: string,
			startsOn: string,
			endsOn: string,
		) =>
			repository.createAccompanistMembershipGrant({
				organizationId: organization.id,
				customerId,
				source: "accompanist_form",
				offeringNameSnapshot: "Accompanist Membership",
				startsOn,
				endsOn,
				contact: {
					name,
					email: `${customerId}@example.com`,
					city: "Seattle",
					phone: "+1 206 555 0100",
				},
				divisions: [
					{
						divisionId: division.id,
						divisionName: division.displayName,
					},
				],
				normalizedEmail: `${customerId}@example.com`,
			});

		await createGrant("acc-exp", "Evan Expired", "2024-01-01", "2025-01-01");
		await createGrant(
			"acc-sch",
			"Samantha Scheduled",
			"2027-01-01",
			"2028-01-01",
		);
		const activeGrant = await createGrant(
			"acc-rev",
			"Rachel Revoked",
			"2026-09-12",
			"2027-09-12",
		);

		await repository.revokeEntitlement({
			organizationId: organization.id,
			entitlementId: activeGrant.id,
			actorUserId: "admin-user",
			reason: "Withdrawn",
			revokedAtIso: "2026-09-13T00:00:00.000Z",
		});

		const full = await service.listEntitlementReport(
			organization.id,
			{},
			ALL_ON_ONE_PAGE,
		);
		expect(full.entries.map((e) => [e.customerName, e.status])).toEqual([
			["Evan Expired", "expired"],
			["Rachel Revoked", "revoked"],
			["Samantha Scheduled", "scheduled"],
		]);

		const expiredOnly = await service.listEntitlementReport(
			organization.id,
			{ status: "expired" },
			ALL_ON_ONE_PAGE,
		);
		expect(expiredOnly.entries.map((e) => e.customerName)).toEqual([
			"Evan Expired",
		]);

		const revokedOnly = await service.listEntitlementReport(
			organization.id,
			{ status: "revoked" },
			ALL_ON_ONE_PAGE,
		);
		expect(revokedOnly.entries.map((e) => e.customerName)).toEqual([
			"Rachel Revoked",
		]);
	});
});
