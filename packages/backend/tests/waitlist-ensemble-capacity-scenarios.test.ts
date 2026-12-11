import { describe, expect, it } from "bun:test";
import type {
	ClassEntitlementStatus,
	FestivalClassConfiguration,
	RepertoirePiece,
} from "@festival/common";
import { InMemoryCheckoutRepository } from "../src/checkout/checkout-repository.js";
import {
	ClassCheckoutService,
	type ClassCheckoutStorefront,
} from "../src/checkout/class-checkout-service.js";
import type { ClassEntitlementRepository } from "../src/commerce/class-entitlement-repository.js";
import { InMemoryMembershipCommerceRepository } from "../src/commerce/membership-commerce-repository.js";
import { InMemoryCustomerAccountRepository } from "../src/customer/in-memory-customer-account-repository.js";
import { DropTransferService } from "../src/registration/drop-transfer-service.js";
import { InMemoryRegistrationChangeRepository } from "../src/registration/registration-change-repository.js";
import { InMemoryRepertoireRepository } from "../src/repertoire/index.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { InMemoryWaitlistRepository } from "../src/waitlist/in-memory-waitlist-repository.js";
import { WaitlistService } from "../src/waitlist/waitlist-service.js";

const STORE_URL = "https://festival.myshopify.com/";
const CONCERTO_PIECE = {
	title: "Piano Concerto in A minor, Op. 16",
	composer: "Edvard Grieg",
	durationSeconds: 300,
	catalogWorkId: "work-concerto-1",
} as RepertoirePiece;
const SOLO_PIECE: RepertoirePiece = {
	title: "Sonatina",
	composer: "Clementi",
	durationSeconds: 180,
};

function adaptCommerce(
	c: InMemoryMembershipCommerceRepository,
): ClassEntitlementRepository {
	return {
		ensureReady: async () => {},
		createClassEntitlement: c.createClassEntitlement.bind(c),
		getClassEntitlement: c.getClassEntitlement.bind(c),
		listClassEntitlements: c.listClassEntitlements.bind(c),
		findClassEntitlementByOrderLine: async () => null,
		findClassEntitlementByIntentId: async () => null,
		findClassEntitlementByIntentLineId: async () => null,
		countConfirmedClassEntitlements: c.countConfirmedClassEntitlements.bind(c),
		updateClassEntitlementStatus: c.updateClassEntitlementStatus.bind(c),
		updateClassEntitlement: async (o, id, u) =>
			u.status
				? c.updateClassEntitlementStatus(o, id, u.status)
				: c.getClassEntitlement(o, id),
	};
}

async function createFixture(
	caps: { solo?: number; concerto?: number; ensemble?: number } = {},
) {
	const now = new Date("2026-09-21T12:00:00.000Z");
	const nowIso = now.toISOString();
	const nowFn = () => now;
	const orgs = new InMemoryOrganizationRepository(nowFn);
	const customers = new InMemoryCustomerAccountRepository();
	const checkout = new InMemoryCheckoutRepository(nowFn);
	const commerce = new InMemoryMembershipCommerceRepository(orgs, nowFn);
	const waitlistRepo = new InMemoryWaitlistRepository();
	const changeRepo = new InMemoryRegistrationChangeRepository();
	const repertoire = new InMemoryRepertoireRepository();
	const org = await orgs.createOrganization({
		name: "PNW Music Festival",
		slug: "pnw-festival",
		defaultCurrencyCode: "USD",
	});
	await orgs.upsertShopifyIntegration({
		organizationId: org.id,
		storeDomain: "festival.myshopify.com",
		clientId: "cid",
		encryptedClientSecret: "sec",
		encryptedStorefrontPrivateToken: "tok",
	});
	const division = await orgs.createDivision({
		organizationId: org.id,
		displayName: "Junior Piano",
		normalizedName: "junior piano",
	});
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
	const mkTrack = async (
		name: string,
		cap: number,
		requiredSubtypeId?: string,
	) => {
		const sub = await orgs.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: name,
			normalizedName: name.toLowerCase(),
			requiredSubtypeId,
		});
		return orgs.createFestivalClassConfiguration({
			organizationId: org.id,
			festivalId: festival.id,
			displayName: `Junior ${name}`,
			classSubtypeId: sub.id,
			divisionId: division.id,
			minimumAge: 8,
			maximumAge: 16,
			price: "45.00",
			maximumPerformancePieces: 2,
			performanceMinutes: 10,
			capacity: cap,
			isActive: true,
			shopifyProductGid: `gid://shopify/Product/${name}`,
			shopifyVariantGid: `gid://shopify/ProductVariant/${name}`,
		});
	};
	const solo = await mkTrack("Solo", caps.solo ?? 1);
	const concerto = await mkTrack(
		"Concerto",
		caps.concerto ?? 2,
		solo.classSubtypeId,
	);
	const ensemble = await mkTrack("Ensemble", caps.ensemble ?? 2);
	repertoire.seedCanonicalWork({
		id: "work-concerto-1",
		organizationId: org.id,
		title: "Piano Concerto in A minor, Op. 16",
		composerName: "Edvard Grieg",
		classifications: ["concerto"],
		isActive: true,
	});
	const { customer: parent, session } = await customers.createCustomerSession({
		sessionId: "sess-1",
		organizationId: org.id,
		shopifyCustomerGid: "gid://shopify/Customer/1001",
		encryptedTokens: "enc",
		csrfToken: "csrf",
		integrationVersion: 1,
		createdAtIso: nowIso,
		lastSeenAtIso: nowIso,
		expiresAtIso: new Date(now.getTime() + 8 * 3600_000).toISOString(),
	});
	const addChild = async (displayName: string) => {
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
	const [childA, childB] = await Promise.all(["Alice", "Ben"].map(addChild));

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
		checkoutIntentId: "teacher-intent-1",
		shopifyOrderGid: "gid://shopify/Order/t",
		shopifyOrderLineGid: "gid://shopify/LineItem/t",
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
		status: "active",
		verifiedIdentityEmail: "teacher@example.com",
	});

	let cartSeq = 0;
	const storefront: ClassCheckoutStorefront = {
		createCart: async () => ({
			shopifyCartId: `gid://shopify/Cart/${++cartSeq}`,
		}),
		checkout: async () => ({
			checkoutUrl: `${STORE_URL}checkouts/c-${cartSeq}`,
		}),
	};
	const checkoutService = new ClassCheckoutService(
		orgs,
		customers,
		checkout,
		storefront,
		commerce,
		nowFn,
		undefined,
		repertoire,
	);
	const waitlistService = new WaitlistService({
		waitlistRepo,
		orgRepo: orgs,
		customerRepo: customers,
		entitlementCount: (o, c) => commerce.countConfirmedClassEntitlements(o, c),
		entitlementRepository: commerce,
	});
	const dropTransferService = new DropTransferService({
		entitlements: adaptCommerce(commerce),
		changes: changeRepo,
		classQuery: orgs,
		now: nowFn,
	});
	let seq = 0;
	const scope = { organizationId: org.id, festivalId: festival.id };
	const seedEnt = (
		classId: string,
		childId = childA.id,
		status: ClassEntitlementStatus = "confirmed",
		parentId = parent.id,
	) => {
		const n = ++seq;
		return commerce.createClassEntitlement({
			...scope,
			festivalClassId: classId,
			parentCustomerId: parentId,
			childId,
			checkoutIntentId: `intent-${n}`,
			shopifyOrderGid: `gid://shopify/Order/${n}`,
			shopifyOrderLineGid: `gid://shopify/LineItem/${n}`,
			paidAmountCents: 4500,
			paidCurrencyCode: "USD",
			status,
		});
	};
	const fill = async (...cfgs: FestivalClassConfiguration[]) => {
		for (const cfg of cfgs) {
			for (let i = 0; i < cfg.capacity; i += 1) {
				await seedEnt(cfg.id, `filler-${cfg.id}-${i}`, "confirmed", `p-${i}`);
			}
		}
	};
	const piecesFor = (classId: string) => [
		classId === concerto.id ? CONCERTO_PIECE : SOLO_PIECE,
	];
	const join = (classId: string, childId = childA.id) =>
		waitlistService.joinWaitlist({
			...scope,
			festivalClassId: classId,
			parentCustomerId: parent.id,
			childId,
			parentName: "Jane Chen",
			parentEmail: "jane@example.com",
			parentPhone: "555-0100",
			staffAccessConsent: true,
		});
	const startBatch = (items: Array<{ classId: string; childId: string }>) =>
		checkoutService.start({
			organizationId: org.id,
			customerId: parent.id,
			sessionId: session.sessionId,
			idempotencyKey: crypto.randomUUID(),
			buyerAccessToken: "buyer-token",
			lineItems: items.map((i) => ({
				festivalClassId: i.classId,
				childId: i.childId,
				teacherId,
				pieces: piecesFor(i.classId),
			})),
		});
	return {
		solo,
		concerto,
		ensemble,
		childA,
		childB,
		seedEnt,
		fill,
		join,
		joinStatus: async (classId: string, childId = childA.id) =>
			(await join(classId, childId)).entry.status,
		withdraw: (classId: string, childId = childA.id) =>
			waitlistService.withdrawWaitlist({
				...scope,
				parentCustomerId: parent.id,
				childId,
				festivalClassId: classId,
			}),
		eligReason: async (classId: string, childId = childA.id) =>
			(
				await checkoutService.evaluateEligibility({
					...scope,
					customerId: parent.id,
					items: [{ festivalClassId: classId, childId }],
				})
			).results[0].reasonCode,
		start: (classId: string, childId = childA.id) =>
			startBatch([{ classId, childId }]),
		startBatch,
		promote: (classEntitlementId: string) =>
			dropTransferService.promoteRegistration({
				classEntitlementId,
				organizationId: org.id,
				actorUid: "admin-1",
				actorRole: "admin",
			}),
		activeWl: (classId: string, childId = childA.id) =>
			waitlistRepo.findActiveEntry(org.id, classId, childId),
		listWl: (classId: string) =>
			waitlistRepo.listEntriesForParent(
				org.id,
				parent.id,
				festival.id,
				classId,
			),
		entStatus: async (id: string) =>
			(await commerce.getClassEntitlement(org.id, id))?.status,
	};
}

const expectErr = (p: Promise<unknown>, status: number, code: string) =>
	expect(p).rejects.toMatchObject({ status, code });
const PROMOTED = { promoted: true, newStatus: "confirmed" };

describe("Waitlist, Ensemble, and Capacity Scenarios (current main behavior)", () => {
	it("1. Subcase 1a: Solo full + Concerto open rejects Concerto waitlist (400 waitlist_not_open) and blocks Concerto checkout (MISSING_PREREQUISITE)", async () => {
		const f = await createFixture({ solo: 1, concerto: 2 });
		await f.fill(f.solo);
		expect(await f.joinStatus(f.solo.id)).toBe("active");
		await expectErr(f.join(f.concerto.id), 400, "waitlist_not_open");
		expect(await f.eligReason(f.concerto.id)).toBe("MISSING_PREREQUISITE");
		await expectErr(f.start(f.concerto.id), 400, "missing_prerequisite");
	});
	it("2. Subcase 1b: Solo full + Concerto full allows joining both waitlists (no requiredSubtypeId check)", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo, f.concerto);
		expect(await f.joinStatus(f.solo.id)).toBe("active");
		expect(await f.joinStatus(f.concerto.id)).toBe("active");
	});
	it("3. Solo full, NOT waitlisted: Concerto waitlist rejects when open (400 waitlist_not_open) and succeeds when full", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo);
		await expectErr(f.join(f.concerto.id), 400, "waitlist_not_open");
		await f.fill(f.concerto);
		expect(await f.joinStatus(f.concerto.id)).toBe("active");
	});
	it("4. Solo waitlist withdrawal leaves Concerto waitlist active (no cascade withdraw)", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo, f.concerto);
		await f.join(f.solo.id);
		await f.join(f.concerto.id);
		expect((await f.withdraw(f.solo.id)).entry?.status).toBe("withdrawn");
		expect(await f.activeWl(f.solo.id)).toBeNull();
		expect((await f.activeWl(f.concerto.id))?.status).toBe("active");
	});
	it("5. Withdraw + rejoin idempotency reactivates same entry with no duplicate active rows", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		await f.fill(f.solo, f.concerto);
		for (const cls of [f.solo, f.concerto]) {
			const first = await f.join(cls.id);
			await f.withdraw(cls.id);
			expect(await f.join(cls.id)).toMatchObject({
				alreadyJoined: false,
				entry: { id: first.entry.id, status: "active" },
			});
			expect(await f.join(cls.id)).toMatchObject({
				alreadyJoined: true,
				entry: { id: first.entry.id },
			});
			const rows = await f.listWl(cls.id);
			expect(rows).toHaveLength(1);
			expect(rows.filter((r) => r.status === "active")).toHaveLength(1);
		}
	});
	it("6. Ensemble checkout with capacity succeeds while Solo and Concerto are waitlisted", async () => {
		const f = await createFixture({ solo: 1, concerto: 1, ensemble: 2 });
		await f.fill(f.solo, f.concerto);
		await f.join(f.solo.id);
		await f.join(f.concerto.id);
		const res = await f.start(f.ensemble.id);
		expect(res.checkoutUrl).toContain(STORE_URL);
		expect(res.intent.id).toBeTruthy();
	});
	it("7. Ensemble full allows joining Ensemble waitlist independently of Solo/Concerto state", async () => {
		const f = await createFixture({ solo: 1, concerto: 1, ensemble: 1 });
		await f.fill(f.solo, f.concerto, f.ensemble);
		await f.join(f.solo.id, f.childA.id);
		await f.join(f.concerto.id, f.childA.id);
		expect(await f.joinStatus(f.ensemble.id, f.childA.id)).toBe("active");
		expect(await f.joinStatus(f.ensemble.id, f.childB.id)).toBe("active");
	});
	it("8. Already enrolled in Ensemble rejects waitlist join (409 already_enrolled) and checkout (ALREADY_REGISTERED)", async () => {
		const f = await createFixture({ ensemble: 1 });
		await f.seedEnt(f.ensemble.id, f.childA.id);
		await expectErr(f.join(f.ensemble.id), 409, "already_enrolled");
		expect(await f.eligReason(f.ensemble.id)).toBe("ALREADY_REGISTERED");
		await expectErr(f.start(f.ensemble.id), 400, "already_registered");
	});
	it("9. Multi-child isolation: Child A waitlisted Solo + checks out Ensemble; Child B confirmed Solo + checks out Concerto + Ensemble", async () => {
		const f = await createFixture({ solo: 1, concerto: 2, ensemble: 3 });
		await f.seedEnt(f.solo.id, f.childB.id);
		expect(await f.joinStatus(f.solo.id, f.childA.id)).toBe("active");
		await expectErr(
			f.start(f.concerto.id, f.childA.id),
			400,
			"missing_prerequisite",
		);
		const batch = await f.startBatch([
			{ classId: f.ensemble.id, childId: f.childA.id },
			{ classId: f.concerto.id, childId: f.childB.id },
			{ classId: f.ensemble.id, childId: f.childB.id },
		]);
		expect(batch.checkoutUrl).toContain(STORE_URL);
		expect(batch.intent.lines).toHaveLength(3);
	});
	it("10a. Promotion lifecycle: promoting Solo waitlisted entitlement to confirmed unblocks Concerto checkout", async () => {
		const f = await createFixture({ solo: 1, concerto: 2 });
		const soloEnt = await f.seedEnt(f.solo.id, f.childA.id, "waitlisted");
		await expectErr(f.start(f.concerto.id), 400, "missing_prerequisite");
		expect(await f.promote(soloEnt.id)).toMatchObject(PROMOTED);
		expect((await f.start(f.concerto.id)).checkoutUrl).toContain(STORE_URL);
	});
	it("10b. Promotion lifecycle: out-of-order promotion promotes Concerto waitlisted entitlement while Solo stays waitlisted", async () => {
		const f = await createFixture({ solo: 1, concerto: 1 });
		const soloEnt = await f.seedEnt(f.solo.id, f.childA.id, "waitlisted");
		const concEnt = await f.seedEnt(f.concerto.id, f.childA.id, "waitlisted");
		expect(await f.promote(concEnt.id)).toMatchObject(PROMOTED);
		expect(await f.entStatus(soloEnt.id)).toBe("waitlisted");
		expect(await f.entStatus(concEnt.id)).toBe("confirmed");
	});
});
