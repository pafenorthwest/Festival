import { describe, expect, it } from "bun:test";
import type { ClassEntitlementStatus, RepertoirePiece } from "@festival/common";
import { InMemoryCheckoutRepository } from "../src/checkout/checkout-repository.js";
import { ClassCheckoutService } from "../src/checkout/class-checkout-service.js";
import { InMemoryClassEntitlementRepository } from "../src/commerce/class-entitlement-repository.js";
import { InMemoryMembershipCommerceRepository } from "../src/commerce/membership-commerce-repository.js";
import { InMemoryCustomerAccountRepository } from "../src/customer/in-memory-customer-account-repository.js";
import { AppError } from "../src/errors/app-error.js";
import { DropTransferService } from "../src/registration/drop-transfer-service.js";
import { InMemoryRegistrationChangeRepository } from "../src/registration/registration-change-repository.js";
import { InMemoryRepertoireRepository } from "../src/repertoire/index.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { InMemoryWaitlistRepository } from "../src/waitlist/in-memory-waitlist-repository.js";
import { WaitlistService } from "../src/waitlist/waitlist-service.js";

const PIECES: RepertoirePiece[] = [
	{ title: "Sonatina Op. 36", composer: "Clementi", durationSeconds: 180 },
];

async function expectErr(p: Promise<unknown>, status: number, code: string) {
	try {
		await p;
		throw new Error(`Expected AppError(${status}, "${code}")`);
	} catch (err) {
		expect(err).toBeInstanceOf(AppError);
		expect((err as AppError).status).toBe(status);
		expect((err as AppError).code).toBe(code);
	}
}

async function createFixture(
	caps: { solo?: number; concerto?: number; ensemble?: number } = {},
	options: {
		prerequisiteName?: string;
		dependentName?: string;
		dependencyConfigured?: boolean;
	} = {},
) {
	const now = new Date("2026-09-21T12:00:00.000Z");
	const nowIso = now.toISOString();
	const nowFn = () => now;
	const orgs = new InMemoryOrganizationRepository(nowFn);
	const customers = new InMemoryCustomerAccountRepository();
	const checkout = new InMemoryCheckoutRepository(nowFn);
	const ents = new InMemoryClassEntitlementRepository();
	const commerce = Object.assign(
		new InMemoryMembershipCommerceRepository(orgs),
		{
			listClassEntitlements: ents.listClassEntitlements.bind(ents),
			countConfirmedClassEntitlements:
				ents.countConfirmedClassEntitlements.bind(ents),
			countConfirmedClassEntitlementsByClassIds:
				ents.countConfirmedClassEntitlementsByClassIds.bind(ents),
		},
	);
	const waitlistRepo = new InMemoryWaitlistRepository();
	const changes = new InMemoryRegistrationChangeRepository();
	const org = await orgs.createOrganization({ name: "PNW", slug: "pnw" });
	const division = await orgs.createDivision({
		organizationId: org.id,
		displayName: "Junior Piano",
		normalizedName: "junior piano",
	});
	const storeDomain = "festival.myshopify.com";
	await orgs.upsertShopifyIntegration({
		organizationId: org.id,
		storeDomain,
		clientId: "cid",
		encryptedClientSecret: "sec",
		encryptedStorefrontPrivateToken: "tok",
	});

	const mkSub = (name: string, requiredSubtypeId?: string) =>
		orgs.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: name,
			normalizedName: name.toLowerCase(),
			requiredSubtypeId,
		});
	const soloSub = await mkSub(options.prerequisiteName ?? "Solo Piano");
	const concertoSub = await mkSub(
		options.dependentName ?? "Concerto",
		options.dependencyConfigured === false ? undefined : soloSub.id,
	);
	const ensembleSub = await mkSub("Ensemble");

	const festival = await orgs.createFestival({
		id: "fest-2026",
		organizationId: org.id,
		code: "PNW2026",
		shortName: "pnw2026",
		name: "PNW Festival 2026",
		startDate: "2026-11-01",
		endDate: "2026-11-10",
		registrationOpensAt: "2026-01-01T00:00:00.000Z",
		registrationClosesAt: "2027-12-31T23:59:59.999Z",
	});
	await orgs.setPrimaryFestival(org.id, festival.id);
	const mkClass = (name: string, classSubtypeId: string, capacity: number) =>
		orgs.createFestivalClassConfiguration({
			organizationId: org.id,
			festivalId: festival.id,
			displayName: name,
			classSubtypeId,
			divisionId: division.id,
			minimumAge: 8,
			maximumAge: 12,
			price: "45.00",
			maximumPerformancePieces: 2,
			performanceMinutes: 10,
			capacity,
			isActive: true,
			shopifyProductGid: `gid://shopify/Product/${name}`,
			shopifyVariantGid: `gid://shopify/ProductVariant/${name}`,
		});
	const solo = await mkClass(
		options.prerequisiteName ?? "Solo",
		soloSub.id,
		caps.solo ?? 1,
	);
	const concerto = await mkClass(
		options.dependentName ?? "Concerto",
		concertoSub.id,
		caps.concerto ?? 2,
	);
	const ensemble = await mkClass(
		"Ensemble",
		ensembleSub.id,
		caps.ensemble ?? 2,
	);
	const { customer: parent, session } = await customers.createCustomerSession({
		sessionId: "sess-1",
		organizationId: org.id,
		shopifyCustomerGid: "gid://shopify/Customer/1001",
		encryptedTokens: "tok",
		csrfToken: "csrf",
		integrationVersion: 1,
		createdAtIso: nowIso,
		lastSeenAtIso: nowIso,
		expiresAtIso: new Date(now.getTime() + 8 * 3600_000).toISOString(),
	});

	const mkChild = async (displayName: string) => {
		const child = await customers.createChild({
			organizationId: org.id,
			parentCustomerId: parent.id,
			displayName,
		});
		await customers.createChildAgeSnapshot({
			organizationId: org.id,
			childId: child.id,
			age: 10,
			validUntilIso: new Date(now.getTime() + 90 * 86400_000).toISOString(),
			createdAtIso: nowIso,
		});
		return child;
	};
	const [childA, childB] = await Promise.all([
		mkChild("Alice"),
		mkChild("Ben"),
	]);

	const offering = await orgs.createMembershipProductRecord({
		organizationId: org.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/t",
		shopifyVariantGid: "gid://shopify/ProductVariant/t",
		productNameSnapshot: "Teacher Membership",
	});
	const teacherId = "teacher-1";
	await orgs.createEntitlementGrantSnapshot({
		organizationId: org.id,
		customerId: teacherId,
		entitlementClass: "teacher_membership",
		offeringId: offering.id,
		durationDays: 365,
		divisionId: division.id,
		divisionNameSnapshot: division.displayName,
		paidAmount: "50.00",
		paidCurrencyCode: "USD",
		checkoutIntentId: "t-intent",
		shopifyOrderGid: "gid://shopify/Order/t",
		shopifyOrderLineGid: "gid://shopify/LineItem/t",
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
		status: "active",
		verifiedIdentityEmail: "t@example.com",
	});

	let cartSeq = 0;
	const checkoutSvc = new ClassCheckoutService(
		orgs,
		customers,
		checkout,
		{
			createCart: async () => ({
				shopifyCartId: `gid://shopify/Cart/${++cartSeq}`,
			}),
			checkout: async () => ({
				checkoutUrl: `https://${storeDomain}/checkouts/c-${cartSeq}`,
			}),
		},
		commerce,
		nowFn,
		undefined,
		new InMemoryRepertoireRepository(),
		undefined,
		waitlistRepo,
	);
	const waitlistSvc = new WaitlistService({
		waitlistRepo,
		orgRepo: orgs,
		customerRepo: customers,
		entitlementCount: (o, c) => ents.countConfirmedClassEntitlements(o, c),
		entitlementRepository: ents,
	});
	const dropTransfer = new DropTransferService({
		entitlements: ents,
		changes,
		classQuery: new Map([
			[solo.id, caps.solo ?? 1],
			[concerto.id, caps.concerto ?? 2],
			[ensemble.id, caps.ensemble ?? 2],
		]),
		now: nowFn,
	});
	let entSeq = 0;
	const seedEnt = (
		festivalClassId: string,
		childId: string,
		status: ClassEntitlementStatus = "confirmed",
		parentCustomerId = parent.id,
	) => {
		const n = ++entSeq;
		return ents.createClassEntitlement({
			id: `ent-${n}`,
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId,
			parentCustomerId,
			childId,
			checkoutIntentId: `intent-${n}`,
			shopifyOrderGid: `gid://shopify/Order/${n}`,
			shopifyOrderLineGid: `gid://shopify/LineItem/${n}`,
			paidAmountCents: status === "waitlisted" ? 0 : 4500,
			paidCurrencyCode: "USD",
			status,
			createdAt: nowIso,
		});
	};
	const fill = (classId: string) =>
		seedEnt(classId, `filler-${classId}`, "confirmed", "filler-parent");
	const join = (festivalClassId: string, childId = childA.id) =>
		waitlistSvc.joinWaitlist({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId,
			parentCustomerId: parent.id,
			childId,
			parentName: "Jane",
			parentEmail: "jane@example.com",
			parentPhone: "555-0100",
			staffAccessConsent: true,
		});
	const withdraw = (festivalClassId: string, childId = childA.id) =>
		waitlistSvc.withdrawWaitlist({
			organizationId: org.id,
			parentCustomerId: parent.id,
			childId,
			festivalClassId,
			actorType: "parent",
			actorId: parent.id,
		});
	let seq = 0;
	const startCheckout = (
		lines: Array<{ festivalClassId: string; childId?: string }>,
	) =>
		checkoutSvc.start({
			organizationId: org.id,
			customerId: parent.id,
			sessionId: session.sessionId,
			idempotencyKey: `11111111-2222-3333-4444-${String(++seq).padStart(12, "0")}`,
			buyerAccessToken: "buyer-token",
			lineItems: lines.map((l) => ({
				festivalClassId: l.festivalClassId,
				childId: l.childId ?? childA.id,
				teacherId,
				pieces: PIECES,
			})),
		});
	const checkoutOne = (festivalClassId: string, childId = childA.id) =>
		startCheckout([{ festivalClassId, childId }]);
	const entStatus = async (id: string) =>
		(await ents.getClassEntitlement(org.id, id))?.status;
	const activeWait = (classId: string, childId = childA.id) =>
		waitlistRepo.findActiveEntry(org.id, classId, childId);
	const rosterFor = (classId: string) =>
		waitlistRepo.listEntriesForClassRoster(org.id, classId);
	const evaluateElig = (festivalClassId: string, childId = childA.id) =>
		checkoutSvc.evaluateEligibility({
			organizationId: org.id,
			customerId: parent.id,
			festivalId: festival.id,
			items: [{ childId, festivalClassId }],
		});
	const dropEnt = (classEntitlementId: string) =>
		dropTransfer.dropRegistration({
			classEntitlementId,
			organizationId: org.id,
			actorUid: "admin-1",
			actorRole: "admin",
			reason: "Opening seat",
		});
	const promoteEnt = (classEntitlementId: string) =>
		dropTransfer.promoteRegistration({
			organizationId: org.id,
			classEntitlementId,
			festivalId: festival.id,
			actorUid: "admin-1",
			actorRole: "admin",
			reason: "Out-of-order baseline",
		});
	return {
		solo,
		concerto,
		ensemble,
		childA,
		childB,
		deactivateSolo: () =>
			orgs.updateFestivalClassConfiguration({
				organizationId: org.id,
				festivalId: festival.id,
				id: solo.id,
				isActive: false,
			}),
		seedEnt,
		fill,
		join,
		withdraw,
		startCheckout,
		checkoutOne,
		entStatus,
		activeWait,
		rosterFor,
		evaluateElig,
		dropEnt,
		promoteEnt,
	};
}

describe("Waitlist, Ensemble & Capacity Scenarios", () => {
	it("1a: Solo full + Concerto open allows Concerto waitlist when Solo waitlisted, flags waitlistEligible, and blocks checkout", async () => {
		const f = await createFixture({ solo: 1, concerto: 2 });
		await f.fill(f.solo.id);

		expect((await f.join(f.solo.id)).entry.status).toBe("active");
		expect((await f.join(f.concerto.id)).entry.status).toBe("active");

		const elig = await f.evaluateElig(f.concerto.id);
		expect(elig.results[0].isEligible).toBe(false);
		expect(elig.results[0].reasonCode).toBe("MISSING_PREREQUISITE");
		expect(elig.results[0].waitlistEligible).toBe(true);
		await expectErr(f.checkoutOne(f.concerto.id), 400, "missing_prerequisite");
	});

	it("1b: Solo full + Concerto full joins both waitlists as active and flags waitlistEligible", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo.id);
		await f.fill(f.concerto.id);
		expect((await f.join(f.solo.id)).entry.status).toBe("active");
		expect((await f.join(f.concerto.id)).entry.status).toBe("active");

		const elig = await f.evaluateElig(f.concerto.id);
		expect(elig.results[0].isEligible).toBe(false);
		expect(elig.results[0].reasonCode).toBe("MISSING_PREREQUISITE");
		expect(elig.results[0].waitlistEligible).toBe(true);
	});

	it("3: Solo full without waitlist rejects Concerto waitlist with 400 missing_prerequisite for both open and full Concerto", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo.id);
		await expectErr(f.join(f.concerto.id), 400, "missing_prerequisite");
		await f.fill(f.concerto.id);
		await expectErr(f.join(f.concerto.id), 400, "missing_prerequisite");
	});

	it("honors a confirmed Solo from a deactivated class when Concerto is full", async () => {
		const f = await createFixture({ concerto: 1 });
		await f.seedEnt(f.solo.id, f.childA.id, "confirmed");
		await f.deactivateSolo();

		await expectErr(f.join(f.concerto.id), 400, "waitlist_not_open");
		await f.fill(f.concerto.id);

		const eligibility = await f.evaluateElig(f.concerto.id);
		expect(eligibility.results[0]).toMatchObject({
			reasonCode: "SOLD_OUT",
			waitlistEligible: true,
		});
		expect((await f.join(f.concerto.id)).entry.status).toBe("active");
		await expectErr(
			f.join(f.concerto.id, f.childB.id),
			400,
			"missing_prerequisite",
		);
	});

	it("rejects a legacy Solo waitlist entry from a deactivated class", async () => {
		const f = await createFixture();
		await f.fill(f.solo.id);
		await f.join(f.solo.id);
		await f.deactivateSolo();

		await expectErr(f.join(f.concerto.id), 400, "missing_prerequisite");
	});

	it("4: Withdrawing Solo waitlist leaves Concerto waitlist active", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo.id);
		await f.fill(f.concerto.id);
		await f.join(f.solo.id);
		await f.join(f.concerto.id);

		expect((await f.withdraw(f.solo.id)).entry?.status).toBe("withdrawn");
		expect(await f.activeWait(f.solo.id)).toBeNull();
		expect((await f.activeWait(f.concerto.id))?.status).toBe("active");
	});

	it("uses a configured prerequisite with arbitrary class and subtype names", async () => {
		const f = await createFixture(
			{ solo: 1, concerto: 2 },
			{ prerequisiteName: "Foundation", dependentName: "Advanced" },
		);
		const { solo: prerequisite, concerto: dependent } = f;
		await f.fill(prerequisite.id);

		await expectErr(f.join(dependent.id), 400, "missing_prerequisite");
		expect((await f.join(prerequisite.id)).entry.status).toBe("active");

		const eligibility = await f.evaluateElig(dependent.id);
		expect(eligibility.results[0]).toMatchObject({
			reasonCode: "MISSING_PREREQUISITE",
			waitlistEligible: true,
			missingPrerequisite: { requiredSubtypeName: "Foundation" },
		});
		await expectErr(f.checkoutOne(dependent.id), 400, "missing_prerequisite");
		expect((await f.join(dependent.id)).entry.status).toBe("active");
	});

	it("lets Solo and Concerto act independently without a configured prerequisite", async () => {
		const f = await createFixture(
			{ concerto: 1 },
			{ prerequisiteName: "Solo", dependencyConfigured: false },
		);

		expect((await f.checkoutOne(f.concerto.id)).checkoutUrl).toBeTruthy();
		await f.fill(f.concerto.id);
		expect((await f.join(f.concerto.id, f.childB.id)).entry.status).toBe(
			"active",
		);
	});

	it("5: Withdraw + rejoin idempotency reactivates cleanly without duplicate active entries", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo.id);
		await f.fill(f.concerto.id);

		for (const cls of [f.solo, f.concerto]) {
			expect((await f.join(cls.id)).entry.status).toBe("active");
			expect((await f.withdraw(cls.id)).entry?.status).toBe("withdrawn");
			const rejoined = await f.join(cls.id);
			expect(rejoined.entry.status).toBe("active");
			expect(rejoined.alreadyJoined).toBe(false);

			const dup = await f.join(cls.id);
			expect(dup.alreadyJoined).toBe(true);
			expect(dup.entry.id).toBe(rejoined.entry.id);

			const roster = await f.rosterFor(cls.id);
			const active = roster.filter(
				(e) => e.childId === f.childA.id && e.status === "active",
			);
			expect(active).toHaveLength(1);
		}
	});

	it("6: Ensemble checkout with capacity succeeds while Solo & Concerto are waitlisted", async () => {
		const f = await createFixture({ solo: 1, concerto: 1, ensemble: 2 });
		await f.fill(f.solo.id);
		await f.fill(f.concerto.id);
		await f.join(f.solo.id);
		await f.join(f.concerto.id);
		const res = await f.startCheckout([{ festivalClassId: f.ensemble.id }]);
		expect(res.checkoutUrl).toContain("https://festival.myshopify.com/");
	});

	it("7: Ensemble full joins waitlist independently regardless of Solo/Concerto state", async () => {
		const f = await createFixture({ solo: 1, ensemble: 1 });
		await f.fill(f.solo.id);
		await f.fill(f.ensemble.id);
		await f.join(f.solo.id);
		const wait = await f.join(f.ensemble.id);
		expect(wait.entry.status).toBe("active");
		expect(wait.entry.festivalClassId).toBe(f.ensemble.id);
	});

	it("8: Already enrolled in Ensemble rejects waitlist 409 already_enrolled and checkout 400 already_registered", async () => {
		const f = await createFixture({ ensemble: 1 });
		await f.seedEnt(f.ensemble.id, f.childA.id);
		await expectErr(f.join(f.ensemble.id), 409, "already_enrolled");
		await expectErr(f.checkoutOne(f.ensemble.id), 400, "already_registered");
	});

	it("9: Multi-child isolation keeps Child A blocked from Concerto while Child A checks out Ensemble and Child B checks out Concerto + Ensemble", async () => {
		const f = await createFixture({ solo: 1, concerto: 2, ensemble: 2 });
		await f.seedEnt(f.solo.id, f.childB.id);
		expect((await f.join(f.solo.id, f.childA.id)).entry.status).toBe("active");
		await expectErr(
			f.checkoutOne(f.concerto.id, f.childA.id),
			400,
			"missing_prerequisite",
		);
		const res = await f.startCheckout([
			{ festivalClassId: f.ensemble.id, childId: f.childA.id },
			{ festivalClassId: f.concerto.id, childId: f.childB.id },
			{ festivalClassId: f.ensemble.id, childId: f.childB.id },
		]);
		expect(res.checkoutUrl).toBeTruthy();
	});

	it("10a: Promoting Solo waitlisted entitlement to confirmed unblocks Concerto checkout", async () => {
		const f = await createFixture({ solo: 1, concerto: 2 });
		const filler = await f.fill(f.solo.id);
		const soloWait = await f.seedEnt(f.solo.id, f.childA.id, "waitlisted");
		await expectErr(f.checkoutOne(f.concerto.id), 400, "missing_prerequisite");
		expect((await f.dropEnt(filler.id)).success).toBe(true);
		expect(await f.entStatus(soloWait.id)).toBe("confirmed");
		expect((await f.checkoutOne(f.concerto.id)).checkoutUrl).toBeTruthy();
	});

	it("10b: DropTransferService allows administrators to promote Concerto while Solo is still waitlisted", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo.id);
		const soloWait = await f.seedEnt(f.solo.id, f.childA.id, "waitlisted");
		const concertoWait = await f.seedEnt(
			f.concerto.id,
			f.childA.id,
			"waitlisted",
		);
		expect((await f.promoteEnt(concertoWait.id)).promoted).toBe(true);
		expect(await f.entStatus(concertoWait.id)).toBe("confirmed");
		expect(await f.entStatus(soloWait.id)).toBe("waitlisted");
	});
});
