import { describe, expect, it } from "bun:test";
import {
	type AuthenticatedUser,
	formatPublishedSectionStart,
	parseCsvRfc4180,
	REGISTRATION_REPORT_CSV_HEADERS,
	type RegistrationReportResponse,
	SCHEDULE_NOT_YET_AVAILABLE,
	SCHEDULE_ROSTER_CSV_HEADERS,
	type ScheduleDryRunResult,
	type ScheduleVersionSummary,
	type ScheduleVersionsResponse,
} from "@festival/common";
import { createApp } from "../src/app.js";
import type { AuthVerifier } from "../src/auth/types.js";
import { InMemoryMembershipCommerceRepository } from "../src/commerce/membership-commerce-repository.js";
import { CUSTOMER_SESSION_COOKIE } from "../src/customer/customer-account-service.js";
import { InMemoryCustomerAvailabilityRepository } from "../src/customer/customer-availability-repository.js";
import { InMemoryCustomerAccountRepository } from "../src/customer/in-memory-customer-account-repository.js";
import {
	ClassRegistrationService,
	InMemoryClassRegistrationRepository,
} from "../src/domains/class-registration/index.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import { InMemoryRoomRepository } from "../src/rooms/room-repository.js";
import { InMemoryScheduleRepository } from "../src/scheduling/schedule-repository.js";
import { validateScheduleAssignmentRows } from "../src/scheduling/schedule-validation.js";
import { MAX_API_BODY_BYTES } from "../src/security/request-security.js";
import {
	SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
	SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
	ShopifySecretKeyring,
} from "../src/shopify/encryption.js";

const AES_KEY = Buffer.alloc(32, 9).toString("base64");
const KEYRING = (() => {
	const k = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: AES_KEY }),
		"test",
	);
	if (!k) throw new Error("Failed to create test keyring.");
	return k;
})();
const NOW_ISO = new Date().toISOString();
const TZ = "America/Los_Angeles";

class FakeAuthVerifier implements AuthVerifier {
	constructor(private readonly users: Record<string, AuthenticatedUser>) {}
	async verify(token: string): Promise<AuthenticatedUser> {
		const user = this.users[token];
		if (!user) throw new Error(`Unknown token ${token}`);
		return user;
	}
}

async function createSchedulingHarness() {
	const organizations = new InMemoryOrganizationRepository(
		() => new Date(NOW_ISO),
	);
	const customers = new InMemoryCustomerAccountRepository();
	const availability = new InMemoryCustomerAvailabilityRepository();
	const rooms = new InMemoryRoomRepository();
	const schedules = new InMemoryScheduleRepository();
	const registrations = new InMemoryClassRegistrationRepository();
	const registrationService = new ClassRegistrationService(registrations);
	const commerce = new InMemoryMembershipCommerceRepository(organizations);

	const org = await organizations.createOrganization({
		name: "Pacific Festival",
		slug: "pafe",
	});
	await organizations.updateOrganizationTimezone(org.id, TZ);
	const otherOrg = await organizations.createOrganization({
		name: "Other Org",
		slug: "other",
	});
	await organizations.updateOrganizationTimezone(otherOrg.id, TZ);

	for (const [uid, email, role, orgId] of [
		["uid-admin", "admin@pafe.test", "Admin", org.id],
		["uid-member", "member@pafe.test", "Read Only", org.id],
		["uid-other", "admin@other.test", "Admin", otherOrg.id],
	] as const) {
		const user = await organizations.upsertUser({
			uid,
			email,
			displayName: uid,
		});
		await organizations.createMembership({
			organizationId: orgId,
			userId: user.id,
			role,
			origin: role === "Admin" ? "creator" : "invite",
		});
	}

	await customers.upsertIntegration({
		organizationId: org.id,
		storefrontDomain: "pafe.myshopify.com",
		clientId: "pafe-client",
		encryptedClientSecret: KEYRING.encrypt("pafe-secret", {
			organizationId: org.id,
			purpose: SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
		}),
	});

	const division = await organizations.createDivision({
		organizationId: org.id,
		displayName: "Piano",
		normalizedName: "piano",
	});
	const soloSubtype = await organizations.createRegistrationCatalogValue({
		organizationId: org.id,
		kind: "class_subtype",
		displayName: "Solo",
		normalizedName: "solo",
		collaborative: false,
	});
	const concertoSubtype = await organizations.createRegistrationCatalogValue({
		organizationId: org.id,
		kind: "class_subtype",
		displayName: "Concerto",
		normalizedName: "concerto",
		collaborative: false,
	});
	const collabEnsembleSubtype =
		await organizations.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: "Chamber Group",
			normalizedName: "chamber-group",
			collaborative: true,
		});
	const namedEnsembleSubtype =
		await organizations.createRegistrationCatalogValue({
			organizationId: org.id,
			kind: "class_subtype",
			displayName: "Ensemble",
			normalizedName: "ensemble",
			collaborative: false,
		});

	const festival = await organizations.createFestival({
		id: "fest-spring-2026",
		organizationId: org.id,
		code: "SPR2026",
		shortName: "spring-2026",
		name: "Spring 2026 Festival",
		startDate: "2026-07-10",
		endDate: "2026-07-12",
		registrationOpensAt: "2026-05-01T00:00:00.000Z",
		registrationClosesAt: "2026-07-01T00:00:00.000Z",
	});

	const roomA = await rooms.createRoom({
		organizationId: org.id,
		festivalId: festival.id,
		name: "Recital Hall",
		pianoConfigurations: [{ pianoType: "grand", count: 1 }],
	});
	const roomB = await rooms.createRoom({
		organizationId: org.id,
		festivalId: festival.id,
		name: "Studio B",
		pianoConfigurations: [{ pianoType: "upright", count: 1 }],
	});

	const { app } = await createApp({
		env: {
			port: 3000,
			publicOrigin: "https://festival.test",
			festivalSecretKeysJson: JSON.stringify({ test: AES_KEY }),
			festivalActiveSecretKeyId: "test",
		},
		repository: organizations,
		customerAccountRepository: customers,
		customerAvailabilityRepository: availability,
		roomRepository: rooms,
		scheduleRepository: schedules,
		classRegistrationRepository: registrations,
		classRegistrationService: registrationService,
		commerceRepository: commerce,
		authVerifier: new FakeAuthVerifier({
			admin: { uid: "uid-admin", email: "admin@pafe.test", displayName: "A" },
			member: {
				uid: "uid-member",
				email: "member@pafe.test",
				displayName: "M",
			},
			otherAdmin: {
				uid: "uid-other",
				email: "admin@other.test",
				displayName: "O",
			},
		}),
	});

	async function addClass(
		displayName: string,
		classSubtypeId: string,
		collaborative: boolean,
		suffix: string,
	) {
		const cls = await organizations.createFestivalClassConfiguration({
			organizationId: org.id,
			festivalId: festival.id,
			displayName,
			classSubtypeId,
			divisionId: division.id,
			minimumAge: 8,
			maximumAge: 14,
			price: "50.00",
			maximumPerformancePieces: 2,
			performanceMinutes: 12,
			capacity: 10,
			isActive: true,
			shopifyProductGid: `gid://shopify/Product/${suffix}`,
			shopifyVariantGid: `gid://shopify/ProductVariant/${suffix}`,
		});
		registrations.registerClass(org.id, cls.id, {
			festivalId: festival.id,
			capacity: 10,
			collaborative,
		});
		return cls;
	}

	async function createSession(
		sessionId: string,
		name: string,
		email: string,
		phone?: string,
	) {
		const { customer } = await customers.createCustomerSession({
			sessionId,
			organizationId: org.id,
			shopifyCustomerGid: `gid://shopify/Customer/${sessionId}`,
			encryptedTokens: KEYRING.encrypt(
				JSON.stringify({
					accessToken: `tok-${sessionId}`,
					refreshToken: `ref-${sessionId}`,
					idToken: `id-${sessionId}`,
					accessExpiresAtIso: "2030-01-01T00:00:00.000Z",
					issuer: "https://shopify.com/authentication/shop",
				}),
				{
					organizationId: org.id,
					purpose: SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
				},
			),
			csrfToken: `csrf-${sessionId}`,
			integrationVersion: 1,
			createdAtIso: NOW_ISO,
			lastSeenAtIso: NOW_ISO,
			expiresAtIso: "2030-01-01T00:00:00.000Z",
		});
		await customers.applyCustomerProfile({
			organizationId: org.id,
			customerId: customer.id,
			source: "festival",
			updatedAtIso: NOW_ISO,
			profile: { name, email, phone },
		});
		return customer;
	}

	const parent = await createSession(
		"sess-parent",
		"Pat Parent",
		"parent-private@pafe.test",
		"503-555-0144",
	);
	const teacher = await createSession(
		"sess-teacher",
		"Terry Teacher",
		"teacher-private@pafe.test",
		"503-555-0155",
	);
	const accSaved = await createSession(
		"sess-acc-saved",
		"Alex Accompanist",
		"acc-saved@pafe.test",
	);
	const accMissing = await createSession(
		"sess-acc-missing",
		"Morgan Accompanist",
		"acc-missing@pafe.test",
	);

	const teacherProduct = await organizations.createMembershipProductRecord({
		organizationId: org.id,
		entitlementClass: "teacher_membership",
		durationDays: 365,
		isActive: true,
		shopifyProductGid: "gid://shopify/Product/teacher-mem",
		shopifyVariantGid: "gid://shopify/ProductVariant/teacher-mem",
		productNameSnapshot: "Teacher Membership",
	});
	const teacherGrant = await organizations.createEntitlementGrantSnapshot({
		organizationId: org.id,
		customerId: teacher.id,
		entitlementClass: "teacher_membership",
		offeringId: teacherProduct.id,
		durationDays: 365,
		divisionId: division.id,
		divisionNameSnapshot: division.displayName,
		paidAmount: "50.00",
		paidCurrencyCode: "USD",
		checkoutIntentId: "t-intent-1",
		shopifyOrderGid: "gid://shopify/Order/t-1",
		shopifyOrderLineGid: "gid://shopify/LineItem/t-1",
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
		status: "active",
		verifiedIdentityEmail: "teacher-private@pafe.test",
	});
	await organizations.upsertTeacherProfile({
		organizationId: org.id,
		customerId: teacher.id,
		displayName: "Terry Teacher",
		divisionIds: [division.id],
		publicDirectoryOptIn: true,
	});

	async function grantAcc(customerId: string, name: string, email: string) {
		const grant = await organizations.createAccompanistMembershipGrant({
			organizationId: org.id,
			customerId,
			normalizedEmail: email,
			offeringNameSnapshot: "Accompanist Membership",
			source: "accompanist_form",
			contact: { name, email, city: "Portland", phone: "503-555-0199" },
			divisions: [
				{ divisionId: division.id, divisionName: division.displayName },
			],
			startsOn: "2026-01-01",
			endsOn: "2027-01-01",
		});
		await organizations.upsertAccompanistProfile({
			organizationId: org.id,
			customerId,
			displayName: name,
			divisionIds: [division.id],
			publicDirectoryOptIn: true,
		});
		return grant;
	}

	const accSavedGrant = await grantAcc(
		accSaved.id,
		"Alex Accompanist",
		"acc-saved@pafe.test",
	);
	const accMissingGrant = await grantAcc(
		accMissing.id,
		"Morgan Accompanist",
		"acc-missing@pafe.test",
	);

	const childSaved = await customers.createChild({
		organizationId: org.id,
		parentCustomerId: parent.id,
		displayName: "=SUM(A1:A2), Alice",
	});
	const childMissing = await customers.createChild({
		organizationId: org.id,
		parentCustomerId: parent.id,
		displayName: "Ben Student",
	});
	const childNoAcc = await customers.createChild({
		organizationId: org.id,
		parentCustomerId: parent.id,
		displayName: "Cara Unassigned",
	});

	await availability.upsertAvailability([
		{
			organizationId: org.id,
			festivalId: festival.id,
			customerId: parent.id,
			subjectType: "child",
			subjectId: childSaved.id,
			festivalDate: "2026-07-10",
			availableHours: [9, 10, 14],
		},
		{
			organizationId: org.id,
			festivalId: festival.id,
			customerId: accSaved.id,
			subjectType: "accompanist",
			subjectId: accSaved.id,
			festivalDate: "2026-07-10",
			availableHours: [9, 10],
		},
	]);

	const soloClass = await addClass("Solo, Baroque", soloSubtype.id, false, "s");
	const concertoClass = await addClass(
		"Concerto Youth",
		concertoSubtype.id,
		false,
		"c",
	);
	const collabEnsClass = await addClass(
		"String Quartet",
		collabEnsembleSubtype.id,
		true,
		"ec",
	);
	const namedEnsClass = await addClass(
		"Piano Duet",
		namedEnsembleSubtype.id,
		false,
		"en",
	);
	const waitClass = await addClass("Wait Solo", soloSubtype.id, false, "wl");

	const sys = { actorType: "system" as const, actorId: "seed" };
	const par = { actorType: "parent" as const, actorId: parent.id };

	const soloReg = (
		await registrationService.confirmVerifiedPayment({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: soloClass.id,
			parentCustomerId: parent.id,
			childId: childSaved.id,
			shopifyOrderGid: "gid://shopify/Order/secret-order-99",
			shopifyOrderLineGid: "gid://shopify/LineItem/secret-line-99",
			paidAmountCents: 7777,
			paidCurrencyCode: "USD",
			actor: sys,
			details: {
				teacherMembershipId: teacherGrant.id,
				accompanistMembershipId: accSavedGrant.id,
				repertoireJson: [],
			},
		})
	).registration;

	const concertoReg = (
		await registrationService.confirmVerifiedPayment({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: concertoClass.id,
			parentCustomerId: parent.id,
			childId: childMissing.id,
			shopifyOrderGid: "gid://shopify/Order/secret-order-100",
			shopifyOrderLineGid: "gid://shopify/LineItem/secret-line-100",
			paidAmountCents: 6500,
			paidCurrencyCode: "USD",
			actor: sys,
			details: {
				teacherMembershipId: teacherGrant.id,
				accompanistMembershipId: accMissingGrant.id,
				repertoireJson: [],
			},
		})
	).registration;

	const soloNoAccReg = (
		await registrationService.confirmVerifiedPayment({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: soloClass.id,
			parentCustomerId: parent.id,
			childId: childNoAcc.id,
			shopifyOrderGid: "gid://shopify/Order/secret-order-101",
			shopifyOrderLineGid: "gid://shopify/LineItem/secret-line-101",
			paidAmountCents: 5000,
			paidCurrencyCode: "USD",
			actor: sys,
			details: { teacherMembershipId: teacherGrant.id, repertoireJson: [] },
		})
	).registration;

	await commerce.createClassEntitlement({
		organizationId: org.id,
		festivalId: festival.id,
		festivalClassId: soloClass.id,
		parentCustomerId: parent.id,
		childId: childSaved.id,
		checkoutIntentId: "intent-solo-1",
		shopifyOrderGid: "gid://shopify/Order/secret-order-99",
		shopifyOrderLineGid: "gid://shopify/LineItem/secret-line-99",
		paidAmountCents: 7777,
		paidCurrencyCode: "USD",
		status: "confirmed",
	});

	const collabEnsReg = (
		await registrationService.confirmVerifiedPayment({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: collabEnsClass.id,
			parentCustomerId: parent.id,
			childId: childSaved.id,
			shopifyOrderGid: "gid://shopify/Order/ens-1",
			shopifyOrderLineGid: "gid://shopify/LineItem/ens-1",
			paidAmountCents: 5000,
			paidCurrencyCode: "USD",
			actor: sys,
		})
	).registration;

	const namedEnsReg = (
		await registrationService.confirmVerifiedPayment({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: namedEnsClass.id,
			parentCustomerId: parent.id,
			childId: childSaved.id,
			shopifyOrderGid: "gid://shopify/Order/ens-2",
			shopifyOrderLineGid: "gid://shopify/LineItem/ens-2",
			paidAmountCents: 5000,
			paidCurrencyCode: "USD",
			actor: sys,
		})
	).registration;

	const preWithdrawnReg = (
		await registrationService.confirmVerifiedPayment({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: concertoClass.id,
			parentCustomerId: parent.id,
			childId: childNoAcc.id,
			shopifyOrderGid: "gid://shopify/Order/wd-1",
			shopifyOrderLineGid: "gid://shopify/LineItem/wd-1",
			paidAmountCents: 5000,
			paidCurrencyCode: "USD",
			actor: sys,
		})
	).registration;
	await registrationService.withdraw({
		organizationId: org.id,
		registrationId: preWithdrawnReg.id,
		actor: par,
	});

	const draftReg = (
		await registrationService.createDraft({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: collabEnsClass.id,
			parentCustomerId: parent.id,
			childId: childMissing.id,
			actor: par,
		})
	).registration;

	const waitReg = (
		await registrationService.createWaitlistRegistration({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: waitClass.id,
			parentCustomerId: parent.id,
			childId: childSaved.id,
			actor: par,
		})
	).registration;

	const base = `/api/organizations/${org.slug}/admin/festivals/${festival.shortName}/scheduling`;

	function adminReq(
		path: string,
		init: RequestInit = {},
		token: string | null = "admin",
	) {
		const headers: Record<string, string> = {
			...(init.headers as Record<string, string> | undefined),
		};
		if (token) headers.Authorization = `Bearer ${token}`;
		if (init.body && !headers["Content-Type"]) {
			headers["Content-Type"] = "application/json";
		}
		return app.request(`${base}${path}`, { ...init, headers });
	}

	async function fetchReport(
		sessionId: string,
		role: "parent" | "teacher" | "accompanist",
		csv = false,
	) {
		const endpoint = csv
			? `/api/organizations/${org.slug}/customer/registration-reports/export.csv?role=${role}`
			: `/api/organizations/${org.slug}/customer/registration-reports?role=${role}`;
		return app.request(endpoint, {
			method: "GET",
			headers: { Cookie: `${CUSTOMER_SESSION_COOKIE}=${sessionId}` },
		});
	}

	return {
		app,
		org,
		festival,
		roomA,
		roomB,
		commerce,
		registrationService,
		schedules,
		soloReg,
		concertoReg,
		soloNoAccReg,
		collabEnsReg,
		namedEnsReg,
		preWithdrawnReg,
		draftReg,
		waitReg,
		parentActor: par,
		adminReq,
		fetchReport,
	};
}

describe("Festival Scheduling API (Issue #495 Part 2)", () => {
	it("enforces RBAC, tenant isolation, 415 multipart rejection, and 413 body cap", async () => {
		const h = await createSchedulingHarness();
		const created = await h.adminReq("/drafts", {
			method: "POST",
			body: JSON.stringify({}),
		});
		expect(created.status).toBe(201);
		const draft = (await created.json()) as ScheduleVersionSummary;

		const endpoints: Array<[string, string, string?]> = [
			["GET", "/roster.csv"],
			["GET", "/versions"],
			["POST", "/drafts", "{}"],
			[
				"POST",
				`/drafts/${draft.id}/rows`,
				JSON.stringify({
					rows: [
						{
							rowNumber: 2,
							registrationId: h.soloReg.id,
							sectionStart: "2026-07-10 09:00",
							room: h.roomA.name,
						},
					],
				}),
			],
			["POST", `/drafts/${draft.id}/validate`],
			["POST", `/drafts/${draft.id}/publish`, "{}"],
		];

		for (const [method, path, body] of endpoints) {
			const unauth = await h.adminReq(path, { method, body }, null);
			expect(unauth.status).toBe(401);
			const member = await h.adminReq(path, { method, body }, "member");
			expect(member.status).toBe(403);
			const crossTenant = await h.adminReq(
				path,
				{ method, body },
				"otherAdmin",
			);
			expect(crossTenant.status).toBe(403);
		}

		const multipart = await h.adminReq("/drafts", {
			method: "POST",
			headers: {
				"Content-Type": "multipart/form-data; boundary=----B123",
			},
			body: '------B123\r\nContent-Disposition: form-data; name="file"\r\n\r\nhi\r\n------B123--\r\n',
		});
		expect(multipart.status).toBe(415);

		const oversized = await h.adminReq("/drafts", {
			method: "POST",
			body: JSON.stringify({
				sourceFilename: "x".repeat(MAX_API_BODY_BYTES + 100),
			}),
		});
		expect(oversized.status).toBe(413);
	});

	it("exports eligible Solo & Concerto roster CSV with privacy, availability, and CSV neutralization", async () => {
		const h = await createSchedulingHarness();
		const res = await h.adminReq("/roster.csv", { method: "GET" });
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
		expect(res.headers.get("content-disposition")).toBe(
			'attachment; filename="spring-2026-eligible-roster.csv"',
		);
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(res.headers.get("cache-control")).toBe("no-store");

		const csv = await res.text();
		const parsed = parseCsvRfc4180(csv);
		expect(parsed.error).toBeNull();
		expect(parsed.rows[0]).toEqual([...SCHEDULE_ROSTER_CSV_HEADERS]);

		const dataRows = parsed.rows.slice(1);
		const ids = dataRows.map((r) => r[0]);
		expect(ids).toContain(h.soloReg.id);
		expect(ids).toContain(h.concertoReg.id);
		expect(ids).toContain(h.soloNoAccReg.id);
		expect(ids).not.toContain(h.collabEnsReg.id);
		expect(ids).not.toContain(h.namedEnsReg.id);
		expect(ids).not.toContain(h.preWithdrawnReg.id);
		expect(ids).not.toContain(h.draftReg.id);
		expect(ids).not.toContain(h.waitReg.id);

		// Privacy: no birth date columns, private contact info, or payment details
		expect(csv.toLowerCase()).not.toContain("birth");
		for (const forbidden of [
			"parent-private@pafe.test",
			"teacher-private@pafe.test",
			"503-555-0144",
			"secret-order-99",
			"7777",
			"77.77",
		]) {
			expect(csv).not.toContain(forbidden);
		}

		// Formula neutralization & RFC 4180 quoting
		expect(csv).toContain('"\'=SUM(A1:A2), Alice"');
		expect(csv).toContain('"Solo, Baroque"');

		const byId = new Map(dataRows.map((r) => [r[0], r]));
		const solo = byId.get(h.soloReg.id);
		expect(solo?.[6]).toBe("'=SUM(A1:A2), Alice");
		expect(solo?.[9]).toBe("Saved");
		expect(solo?.[10]).toContain("2026-07-10: 9:00-11:00, 14:00-15:00");
		expect(solo?.[11]).toBe("Saved");
		expect(solo?.[12]).toContain("2026-07-10: 9:00-11:00");

		const concerto = byId.get(h.concertoReg.id);
		expect(concerto?.[9]).toBe("Missing");
		expect(concerto?.[10]).toBe("");
		expect(concerto?.[11]).toBe("Missing");
		expect(concerto?.[12]).toBe("");

		const noAcc = byId.get(h.soloNoAccReg.id);
		expect(noAcc?.[9]).toBe("Missing");
		expect(noAcc?.[11]).toBe("Not applicable");
		expect(noAcc?.[12]).toBe("");
	});

	it("stages multi-chunk drafts, validates holistically, and keeps participant reports unpublished during dry run", async () => {
		const h = await createSchedulingHarness();
		const createRes = await h.adminReq("/drafts", {
			method: "POST",
			body: JSON.stringify({
				sourceFilename: "chunked.csv",
				rows: [
					{
						rowNumber: 2,
						registrationId: h.soloReg.id,
						sectionStart: "2026-07-10 09:30",
						room: h.roomA.name,
					},
					{
						rowNumber: 3,
						registrationId: "unknown-reg-id",
						sectionStart: "not-a-date",
						room: "Ghost Room",
					},
					{
						rowNumber: 4,
						registrationId: h.collabEnsReg.id,
						sectionStart: "2026-07-10 10:00",
						room: h.roomA.name,
					},
				],
			}),
		});
		expect(createRes.status).toBe(201);
		const draft = (await createRes.json()) as ScheduleVersionSummary;

		const appendRes = await h.adminReq(`/drafts/${draft.id}/rows`, {
			method: "POST",
			body: JSON.stringify({
				rows: [
					{
						rowNumber: 5,
						registrationId: h.soloReg.id,
						sectionStart: "2026-07-11 10:00",
						room: h.roomB.name,
					},
					{
						rowNumber: 6,
						registrationId: h.preWithdrawnReg.id,
						sectionStart: "2026-07-15 10:00",
						room: h.roomA.name,
					},
					{
						rowNumber: 7,
						registrationId: h.namedEnsReg.id,
						sectionStart: "2026-07-10 11:00",
						room: h.roomB.name,
					},
				],
			}),
		});
		expect(appendRes.status).toBe(200);
		expect(await appendRes.json()).toEqual({
			versionId: draft.id,
			stagedRowCount: 6,
		});

		const validateRes = await h.adminReq(`/drafts/${draft.id}/validate`, {
			method: "POST",
		});
		expect(validateRes.status).toBe(200);
		const dryRun = (await validateRes.json()) as ScheduleDryRunResult;
		expect(dryRun.valid).toBe(false);
		expect(dryRun.totalRows).toBe(6);
		expect(dryRun.validRowCount).toBe(1);
		const codes = dryRun.issues.map((i) => i.code);
		expect(codes).toContain("unknown_registration");
		expect(codes).toContain("invalid_section_start");
		expect(codes).toContain("invalid_room");
		expect(codes).toContain("ensemble_excluded");
		expect(codes).toContain("duplicate_registration");
		expect(codes).toContain("ineligible_registration");
		expect(codes).toContain("outside_festival_dates");

		for (const [sess, role] of [
			["sess-parent", "parent"],
			["sess-teacher", "teacher"],
			["sess-acc-saved", "accompanist"],
		] as const) {
			const repRes = await h.fetchReport(sess, role);
			expect(repRes.status).toBe(200);
			const { report } = (await repRes.json()) as {
				report: RegistrationReportResponse;
			};
			expect(report.rows.length).toBeGreaterThan(0);
			for (const row of report.rows) {
				expect(row.classTime).toBe(SCHEDULE_NOT_YET_AVAILABLE);
				expect(row.room).toBe(SCHEDULE_NOT_YET_AVAILABLE);
			}
			const csvRes = await h.fetchReport(sess, role, true);
			expect(csvRes.status).toBe(200);
			const parsed = parseCsvRfc4180(await csvRes.text());
			expect(parsed.rows[0]).toEqual([...REGISTRATION_REPORT_CSV_HEADERS]);
			for (const csvRow of parsed.rows.slice(1)) {
				expect(csvRow[5]).toBe(SCHEDULE_NOT_YET_AVAILABLE);
				expect(csvRow[6]).toBe(SCHEDULE_NOT_YET_AVAILABLE);
			}
		}
	});

	it("rejects post-export withdrawal at publish, publishes idempotently, and supersedes on same-class move", async () => {
		const h = await createSchedulingHarness();
		const draft1 = (await (
			await h.adminReq("/drafts", {
				method: "POST",
				body: JSON.stringify({
					sourceFilename: "v1.csv",
					rows: [
						{
							rowNumber: 2,
							registrationId: h.soloReg.id,
							sectionStart: "2026-07-10 09:30",
							room: h.roomA.name,
						},
						{
							rowNumber: 3,
							registrationId: h.concertoReg.id,
							sectionStart: "2026-07-11 14:00",
							room: h.roomB.name,
						},
					],
				}),
			})
		).json()) as ScheduleVersionSummary;

		const val1 = (await (
			await h.adminReq(`/drafts/${draft1.id}/validate`, { method: "POST" })
		).json()) as ScheduleDryRunResult;
		expect(val1.valid).toBe(true);

		// Withdraw concertoReg after export & dry-run
		await h.registrationService.withdraw({
			organizationId: h.org.id,
			registrationId: h.concertoReg.id,
			actor: h.parentActor,
		});

		const rejectedPub = await h.adminReq(`/drafts/${draft1.id}/publish`, {
			method: "POST",
			body: JSON.stringify({ idempotencyKey: "pub-rejected" }),
		});
		expect(rejectedPub.status).toBe(422);
		const errBody = (await rejectedPub.json()) as {
			details?: { issues?: Array<{ code: string; registrationId: string }> };
		};
		expect(errBody.details?.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					code: "ineligible_registration",
					registrationId: h.concertoReg.id,
				}),
			]),
		);

		// Clean draft with only active soloReg (soloNoAccReg intentionally unassigned)
		const draftV1 = (await (
			await h.adminReq("/drafts", {
				method: "POST",
				body: JSON.stringify({
					sourceFilename: "v1-clean.csv",
					rows: [
						{
							rowNumber: 2,
							registrationId: h.soloReg.id,
							sectionStart: "2026-07-10 09:30",
							room: h.roomA.name,
						},
					],
				}),
			})
		).json()) as ScheduleVersionSummary;

		const pub1 = await h.adminReq(`/drafts/${draftV1.id}/publish`, {
			method: "POST",
			body: JSON.stringify({ idempotencyKey: "pub-v1" }),
		});
		expect(pub1.status).toBe(200);
		const v1Summary = (await pub1.json()) as ScheduleVersionSummary;
		expect(v1Summary.status).toBe("published");
		expect(v1Summary.assignmentCount).toBe(1);

		// Idempotent publish retries (same versionId & same idempotencyKey)
		const retry1 = await h.adminReq(`/drafts/${draftV1.id}/publish`, {
			method: "POST",
			body: JSON.stringify({ idempotencyKey: "pub-v1" }),
		});
		expect(retry1.status).toBe(200);
		expect(
			((await retry1.json()) as ScheduleVersionSummary).assignmentCount,
		).toBe(1);
		expect(
			(await h.schedules.getPublishedAssignments(h.org.id, h.festival.id)).size,
		).toBe(1);

		const expectedV1Time = formatPublishedSectionStart("2026-07-10 09:30", TZ);
		for (const [sess, role] of [
			["sess-parent", "parent"],
			["sess-teacher", "teacher"],
			["sess-acc-saved", "accompanist"],
		] as const) {
			const { report } = (await (await h.fetchReport(sess, role)).json()) as {
				report: RegistrationReportResponse;
			};
			const soloRow = report.rows.find(
				(r) => r.registrationId === h.soloReg.id,
			);
			expect(soloRow?.classTime).toBe(expectedV1Time);
			expect(soloRow?.room).toBe(h.roomA.name);

			const csvParsed = parseCsvRfc4180(
				await (await h.fetchReport(sess, role, true)).text(),
			);
			const csvMatch = csvParsed.rows
				.slice(1)
				.find(
					(r) => r[0] === "'=SUM(A1:A2), Alice" && r[2] === "Solo, Baroque",
				);
			expect(csvMatch?.[5]).toBe(expectedV1Time);
			expect(csvMatch?.[6]).toBe(h.roomA.name);

			if (role === "parent") {
				const unassigned = report.rows.find(
					(r) => r.registrationId === h.soloNoAccReg.id,
				);
				expect(unassigned?.classTime).toBe(SCHEDULE_NOT_YET_AVAILABLE);
				expect(unassigned?.room).toBe(SCHEDULE_NOT_YET_AVAILABLE);
				const withdrawn = report.rows.find(
					(r) => r.registrationId === h.concertoReg.id,
				);
				expect(withdrawn?.state).toBe("withdrawn");
				expect(withdrawn?.classTime).toBe(SCHEDULE_NOT_YET_AVAILABLE);
				expect(withdrawn?.room).toBe(SCHEDULE_NOT_YET_AVAILABLE);
			}
		}

		// Snapshot registration & entitlement before same-class section move
		const regBefore = await h.registrationService.findById(
			h.org.id,
			h.soloReg.id,
		);
		const entitlementsBefore = await h.commerce.listClassEntitlements({
			organizationId: h.org.id,
		});

		// Same-class section move (publish v2 with new start time & room)
		const draftV2 = (await (
			await h.adminReq("/drafts", {
				method: "POST",
				body: JSON.stringify({
					sourceFilename: "v2-move.csv",
					rows: [
						{
							rowNumber: 2,
							registrationId: h.soloReg.id,
							sectionStart: "2026-07-12 13:15",
							room: h.roomB.name,
						},
					],
				}),
			})
		).json()) as ScheduleVersionSummary;

		const pub2 = await h.adminReq(`/drafts/${draftV2.id}/publish`, {
			method: "POST",
			body: JSON.stringify({ idempotencyKey: "pub-v2" }),
		});
		expect(pub2.status).toBe(200);
		expect(((await pub2.json()) as ScheduleVersionSummary).status).toBe(
			"published",
		);

		const versions = (await (
			await h.adminReq("/versions", { method: "GET" })
		).json()) as ScheduleVersionsResponse;
		expect(versions.activePublishedVersionId).toBe(draftV2.id);
		expect(versions.versions.find((v) => v.id === draftV1.id)?.status).toBe(
			"superseded",
		);
		expect(versions.versions.find((v) => v.id === draftV2.id)?.status).toBe(
			"published",
		);

		const expectedV2Time = formatPublishedSectionStart("2026-07-12 13:15", TZ);
		for (const [sess, role] of [
			["sess-parent", "parent"],
			["sess-teacher", "teacher"],
			["sess-acc-saved", "accompanist"],
		] as const) {
			const afterBody = (await (await h.fetchReport(sess, role)).json()) as {
				report: RegistrationReportResponse;
			};
			const soloAfter = afterBody.report.rows.find(
				(r) => r.registrationId === h.soloReg.id,
			);
			expect(soloAfter?.classTime).toBe(expectedV2Time);
			expect(soloAfter?.room).toBe(h.roomB.name);
		}

		// Registration state, entitlements, and payment fields remain untouched
		const regAfter = await h.registrationService.findById(
			h.org.id,
			h.soloReg.id,
		);
		expect(regAfter).toEqual(regBefore);
		expect(
			await h.commerce.listClassEntitlements({ organizationId: h.org.id }),
		).toEqual(entitlementsBefore);
	});

	it("enforces publish idempotency key conflicts across drafts and superseded versions", async () => {
		const h = await createSchedulingHarness();
		const makeDraft = async (filename: string, sectionStart: string) =>
			(await (
				await h.adminReq("/drafts", {
					method: "POST",
					body: JSON.stringify({
						sourceFilename: filename,
						rows: [
							{
								rowNumber: 2,
								registrationId: h.soloReg.id,
								sectionStart,
								room: h.roomA.name,
							},
						],
					}),
				})
			).json()) as ScheduleVersionSummary;

		const draftV1 = await makeDraft("v1.csv", "2026-07-10 09:30");
		const draftV2 = await makeDraft("v2.csv", "2026-07-11 10:00");
		const draftV3 = await makeDraft("v3.csv", "2026-07-12 11:00");

		const pub1 = await h.adminReq(`/drafts/${draftV1.id}/publish`, {
			method: "POST",
			body: JSON.stringify({ idempotencyKey: "pub-key-1" }),
		});
		expect(pub1.status).toBe(200);

		// Retrying publish on the same already-published version with the same key returns idempotently
		const retrySame = await h.adminReq(`/drafts/${draftV1.id}/publish`, {
			method: "POST",
			body: JSON.stringify({ idempotencyKey: "pub-key-1" }),
		});
		expect(retrySame.status).toBe(200);
		expect(((await retrySame.json()) as ScheduleVersionSummary).id).toBe(
			draftV1.id,
		);

		// Reusing publish key on a different draft while v1 is published returns 409
		const conflictActive = await h.adminReq(`/drafts/${draftV2.id}/publish`, {
			method: "POST",
			body: JSON.stringify({ idempotencyKey: "pub-key-1" }),
		});
		expect(conflictActive.status).toBe(409);

		// Publish v2 with its own key so v1 becomes superseded
		const pub2 = await h.adminReq(`/drafts/${draftV2.id}/publish`, {
			method: "POST",
			body: JSON.stringify({ idempotencyKey: "pub-key-2" }),
		});
		expect(pub2.status).toBe(200);

		// Reusing v1's publish key after v1 is superseded returns 409 (both on v1 and on a new draft)
		const conflictSupersededSame = await h.adminReq(
			`/drafts/${draftV1.id}/publish`,
			{
				method: "POST",
				body: JSON.stringify({ idempotencyKey: "pub-key-1" }),
			},
		);
		expect(conflictSupersededSame.status).toBe(409);

		const conflictSupersededOther = await h.adminReq(
			`/drafts/${draftV3.id}/publish`,
			{
				method: "POST",
				body: JSON.stringify({ idempotencyKey: "pub-key-1" }),
			},
		);
		expect(conflictSupersededOther.status).toBe(409);
	});

	it("reports ambiguous case-insensitive room names and allows disambiguation by Room ID", () => {
		const registrationsById = new Map([
			[
				"reg-1",
				{
					id: "reg-1",
					state: "registered" as const,
					subtype: {
						collaborative: false,
						normalizedName: "solo",
						displayName: "Solo",
					},
				},
			],
		]);
		const rooms = [
			{ id: "room-1", name: "Recital Hall" },
			{ id: "room-2", name: "recital hall" },
		];

		const ambiguousResult = validateScheduleAssignmentRows({
			rows: [
				{
					rowNumber: 2,
					registrationId: "reg-1",
					sectionStart: "2026-07-10 09:30",
					room: "Recital Hall",
				},
			],
			registrationsById,
			rooms,
			festivalStartDate: "2026-07-10",
			festivalEndDate: "2026-07-12",
			timezone: TZ,
		});
		expect(ambiguousResult.resolved).toHaveLength(0);
		expect(ambiguousResult.issues).toEqual([
			expect.objectContaining({
				rowNumber: 2,
				registrationId: "reg-1",
				field: "room",
				code: "invalid_room",
			}),
		]);
		expect(ambiguousResult.issues[0]?.message).toContain("Room ID");

		const byIdResult = validateScheduleAssignmentRows({
			rows: [
				{
					rowNumber: 2,
					registrationId: "reg-1",
					sectionStart: "2026-07-10 09:30",
					room: "room-2",
				},
			],
			registrationsById,
			rooms,
			festivalStartDate: "2026-07-10",
			festivalEndDate: "2026-07-12",
			timezone: TZ,
		});
		expect(byIdResult.issues).toHaveLength(0);
		expect(byIdResult.resolved).toHaveLength(1);
		expect(byIdResult.resolved[0]?.roomId).toBe("room-2");
	});
});
