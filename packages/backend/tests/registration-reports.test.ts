import { describe, expect, it, spyOn } from "bun:test";
import {
	ACCOMPANIST_NOT_ASSIGNED,
	type FestivalClassConfiguration,
	REGISTRATION_REPORT_CSV_HEADERS,
	type RegistrationReportResponse,
	SCHEDULE_NOT_YET_AVAILABLE,
} from "@festival/common";
import { sql } from "bun";
import { CUSTOMER_SESSION_COOKIE } from "../src/customer/customer-account-service.js";
import {
	queryCustomerReportRoleFlagsSql,
	queryParentRegistrationReportSql,
	queryProfessionalRegistrationReportSql,
} from "../src/customer/customer-registration-report-queries.js";
import {
	SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
	SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
	ShopifySecretKeyring,
} from "../src/shopify/encryption.js";
import { createMetadataHarness } from "./class-registration-phase3-fixture.js";

const AES_KEY = Buffer.alloc(32, 7).toString("base64");
const NOW_ISO = "2026-06-01T12:00:00.000Z";
const TEST_KEYRING = (() => {
	const keyring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: AES_KEY }),
		"test",
	);
	if (!keyring) throw new Error("Failed to create test keyring.");
	return keyring;
})();

type Harness = Awaited<ReturnType<typeof createMetadataHarness>>;

function parseCsvRows(csv: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = "";
	let inQuotes = false;
	for (let i = 0; i < csv.length; i += 1) {
		const ch = csv[i];
		if (inQuotes) {
			if (ch === '"' && csv[i + 1] === '"') {
				cell += '"';
				i += 1;
			} else if (ch === '"') {
				inQuotes = false;
			} else {
				cell += ch;
			}
			continue;
		}
		if (ch === '"') {
			inQuotes = true;
		} else if (ch === ",") {
			row.push(cell);
			cell = "";
		} else if (ch === "\r" && csv[i + 1] === "\n") {
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
			i += 1;
		} else if (ch === "\n") {
			row.push(cell);
			rows.push(row);
			row = [];
			cell = "";
		} else {
			cell += ch;
		}
	}
	if (cell.length > 0 || row.length > 0) {
		row.push(cell);
		rows.push(row);
	}
	return rows;
}

async function createCustomerSession(
	h: Harness,
	opts: {
		organizationId?: string;
		sessionId: string;
		shopifyCustomerGid: string;
		name: string;
		email: string;
		phone?: string;
		city?: string;
	},
) {
	const organizationId = opts.organizationId ?? h.f.organization.id;
	const { customer } = await h.f.customers.createCustomerSession({
		sessionId: opts.sessionId,
		organizationId,
		shopifyCustomerGid: opts.shopifyCustomerGid,
		encryptedTokens: TEST_KEYRING.encrypt(
			JSON.stringify({
				accessToken: `tok-${opts.sessionId}`,
				refreshToken: `ref-${opts.sessionId}`,
				idToken: `id-${opts.sessionId}`,
				accessExpiresAtIso: "2030-01-01T00:00:00.000Z",
				issuer: "https://shopify.com/authentication/shop",
			}),
			{ organizationId, purpose: SHOPIFY_CUSTOMER_TOKENS_PURPOSE },
		),
		csrfToken: `csrf-${opts.sessionId}`,
		integrationVersion: 1,
		createdAtIso: NOW_ISO,
		lastSeenAtIso: NOW_ISO,
		expiresAtIso: "2030-01-01T00:00:00.000Z",
	});
	await h.f.customers.applyCustomerProfile({
		organizationId,
		customerId: customer.id,
		source: "festival",
		updatedAtIso: NOW_ISO,
		profile: {
			name: opts.name,
			email: opts.email,
			phone: opts.phone,
			mailingAddress: opts.city
				? {
						line1: "123 Main St",
						city: opts.city,
						region: "OR",
						postalCode: "97201",
						countryCode: "US",
					}
				: undefined,
		},
	});
	return customer;
}

async function getDefaultDivision(h: Harness) {
	const [division] = await h.f.organizations.listDivisions(h.f.organization.id);
	if (!division) throw new Error("Default division not found.");
	return division;
}

async function grantTeacher(
	h: Harness,
	customerId: string,
	displayName: string,
	suffix: string,
	email = `${suffix}@teachers.test`,
) {
	const division = await getDefaultDivision(h);
	const offerings = await h.f.organizations.listMembershipProductRecords(
		h.f.organization.id,
	);
	const offering =
		offerings.find(
			(p) => p.entitlementClass === "teacher_membership" && p.isActive,
		) ??
		(await h.f.organizations.createMembershipProductRecord({
			organizationId: h.f.organization.id,
			entitlementClass: "teacher_membership",
			durationDays: 365,
			isActive: true,
			shopifyProductGid: `gid://shopify/Product/t-${suffix}`,
			shopifyVariantGid: `gid://shopify/ProductVariant/t-${suffix}`,
			productNameSnapshot: `Teacher ${suffix}`,
		}));
	const grant = await h.f.organizations.createEntitlementGrantSnapshot({
		organizationId: h.f.organization.id,
		customerId,
		entitlementClass: "teacher_membership",
		offeringId: offering.id,
		durationDays: 365,
		divisionId: division.id,
		divisionNameSnapshot: division.displayName,
		paidAmount: "50.00",
		paidCurrencyCode: "USD",
		checkoutIntentId: `t-intent-${suffix}`,
		shopifyOrderGid: `gid://shopify/Order/t-${suffix}`,
		shopifyOrderLineGid: `gid://shopify/LineItem/t-${suffix}`,
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
		status: "active",
		verifiedIdentityEmail: email,
	});
	await h.f.organizations.upsertTeacherProfile({
		organizationId: h.f.organization.id,
		customerId,
		displayName,
		divisionIds: [division.id],
		publicDirectoryOptIn: true,
	});
	return grant;
}

async function grantAccompanist(
	h: Harness,
	customerId: string,
	displayName: string,
	suffix: string,
	email = `${suffix}@accompanists.test`,
) {
	const division = await getDefaultDivision(h);
	const grant = await h.f.organizations.createAccompanistMembershipGrant({
		organizationId: h.f.organization.id,
		customerId,
		normalizedEmail: email,
		offeringNameSnapshot: "Accompanist Membership",
		source: "accompanist_form",
		contact: {
			name: displayName,
			email,
			city: "Denver",
			phone: "303-555-0199",
		},
		divisions: [
			{ divisionId: division.id, divisionName: division.displayName },
		],
		startsOn: "2026-01-01",
		endsOn: "2027-01-01",
	});
	await h.f.organizations.upsertAccompanistProfile({
		organizationId: h.f.organization.id,
		customerId,
		displayName,
		divisionIds: [division.id],
		publicDirectoryOptIn: true,
	});
	return grant;
}

async function addFestivalClass(
	h: Harness,
	opts: {
		organizationId?: string;
		festivalId?: string;
		divisionId?: string;
		classSubtypeId?: string;
		displayName: string;
		collaborative?: boolean;
		suffix: string;
	},
): Promise<FestivalClassConfiguration> {
	const organizationId = opts.organizationId ?? h.f.organization.id;
	const festivalId = opts.festivalId ?? h.f.festival.id;
	const divisionId = opts.divisionId ?? (await getDefaultDivision(h)).id;
	const cls = await h.f.organizations.createFestivalClassConfiguration({
		organizationId,
		festivalId,
		displayName: opts.displayName,
		classSubtypeId: opts.classSubtypeId ?? h.f.subtype.id,
		divisionId,
		minimumAge: 6,
		maximumAge: 18,
		price: "50.00",
		maximumPerformancePieces: 2,
		performanceMinutes: 10,
		capacity: 10,
		isActive: true,
		shopifyProductGid: `gid://shopify/Product/cls-${opts.suffix}`,
		shopifyVariantGid: `gid://shopify/ProductVariant/cls-${opts.suffix}`,
	});
	h.f.registrations.registerClass(organizationId, cls.id, {
		festivalId,
		capacity: 10,
		collaborative: opts.collaborative ?? false,
	});
	return cls;
}

function getReport(
	h: Harness,
	opts: {
		slug?: string;
		sessionId?: string;
		query?: string;
		csv?: boolean;
	} = {},
) {
	const slug = opts.slug ?? h.f.organization.slug;
	const path = opts.csv
		? `/organizations/${slug}/customer/registration-reports/export.csv`
		: `/organizations/${slug}/customer/registration-reports`;
	const url = opts.query ? `${path}?${opts.query}` : path;
	const headers: Record<string, string> = {};
	if (opts.sessionId) {
		headers.Cookie = `${CUSTOMER_SESSION_COOKIE}=${opts.sessionId}`;
	}
	return h.app.request(url, { method: "GET", headers });
}

function assertCsvMatchesJson(
	csvText: string,
	report: RegistrationReportResponse,
) {
	const parsed = parseCsvRows(csvText);
	expect(parsed[0]).toEqual([...REGISTRATION_REPORT_CSV_HEADERS]);
	expect(parsed.slice(1)).toHaveLength(report.rows.length);
	for (let i = 0; i < report.rows.length; i += 1) {
		const row = report.rows[i];
		const csvRow = parsed[i + 1];
		expect(csvRow).toEqual([
			row.studentName,
			row.divisionName,
			row.className,
			row.statusLabel,
			row.accompanistName ?? ACCOMPANIST_NOT_ASSIGNED,
			SCHEDULE_NOT_YET_AVAILABLE,
			SCHEDULE_NOT_YET_AVAILABLE,
		]);
	}
}

describe("Registration Reports & CSV Export (Issue #495 Part 1)", () => {
	describe("authentication, validation & organization isolation", () => {
		it("rejects unauthenticated requests, invalid roles, unknown festivals, and unauthorized roles", async () => {
			const h = await createMetadataHarness();

			const unauthJson = await getReport(h);
			const unauthCsv = await getReport(h, { csv: true });
			expect(unauthJson.status).toBe(401);
			expect(unauthCsv.status).toBe(401);

			const badRoleJson = await getReport(h, {
				sessionId: "sess-p3",
				query: "role=admin",
			});
			const badRoleCsv = await getReport(h, {
				sessionId: "sess-p3",
				query: "role=admin",
				csv: true,
			});
			expect(badRoleJson.status).toBe(400);
			expect(badRoleCsv.status).toBe(400);

			const badFestJson = await getReport(h, {
				sessionId: "sess-p3",
				query: "festival=nonexistent",
			});
			const badFestCsv = await getReport(h, {
				sessionId: "sess-p3",
				query: "festival=nonexistent",
				csv: true,
			});
			expect(badFestJson.status).toBe(404);
			expect(badFestCsv.status).toBe(404);

			const parentAsTeacher = await getReport(h, {
				sessionId: "sess-p3",
				query: "role=teacher",
			});
			const parentAsAccompanist = await getReport(h, {
				sessionId: "sess-p3",
				query: "role=accompanist",
				csv: true,
			});
			expect(parentAsTeacher.status).toBe(403);
			expect(parentAsAccompanist.status).toBe(403);
		});

		it("isolates registrations strictly across organizations", async () => {
			const h = await createMetadataHarness();
			const orgB = await h.f.organizations.createOrganization({
				name: "Other Festival Org",
				slug: "other-org",
			});
			await h.f.customers.upsertIntegration({
				organizationId: orgB.id,
				storefrontDomain: "other-org.myshopify.com",
				clientId: "other-client",
				encryptedClientSecret: TEST_KEYRING.encrypt("other-secret", {
					organizationId: orgB.id,
					purpose: SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
				}),
			});
			const divB = await h.f.organizations.createDivision({
				organizationId: orgB.id,
				displayName: "Strings",
				normalizedName: "strings",
			});
			const subB = await h.f.organizations.createRegistrationCatalogValue({
				organizationId: orgB.id,
				kind: "class_subtype",
				displayName: "Solo Violin",
				normalizedName: "solo-violin",
			});
			const festB = await h.f.organizations.createFestival({
				id: "fest-org-b",
				organizationId: orgB.id,
				code: "OB2026",
				shortName: "ob-2026",
				name: "Org B Festival",
				startDate: "2026-08-01",
				endDate: "2026-08-05",
				registrationOpensAt: "2026-05-01T00:00:00.000Z",
				registrationClosesAt: "2026-07-01T00:00:00.000Z",
			});
			const clsB = await addFestivalClass(h, {
				organizationId: orgB.id,
				festivalId: festB.id,
				divisionId: divB.id,
				classSubtypeId: subB.id,
				displayName: "Org B Violin",
				suffix: "orgb-1",
			});
			const parentB = await createCustomerSession(h, {
				organizationId: orgB.id,
				sessionId: "sess-org-b",
				shopifyCustomerGid: "gid://shopify/Customer/999",
				name: "Org B Parent",
				email: "parentb@orgb.test",
			});
			const childB = await h.f.customers.createChild({
				organizationId: orgB.id,
				parentCustomerId: parentB.id,
				displayName: "Secret Org B Student",
			});
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: orgB.id,
				festivalId: festB.id,
				festivalClassId: clsB.id,
				parentCustomerId: parentB.id,
				childId: childB.id,
				shopifyOrderGid: "gid://shopify/Order/orgb-1",
				shopifyOrderLineGid: "gid://shopify/LineItem/orgb-1",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: { actorType: "system", actorId: "seed" },
			});

			const orgARes = await getReport(h, { sessionId: "sess-p3" });
			expect(orgARes.status).toBe(200);
			const orgABody = (await orgARes.json()) as {
				report: RegistrationReportResponse;
			};
			expect(orgABody.report.rows).toHaveLength(0);

			const crossOrgRes = await getReport(h, {
				slug: orgB.slug,
				sessionId: "sess-p3",
			});
			expect(crossOrgRes.status).toBe(401);
		});
	});

	describe("parent view & Collaborative Draft owner-only visibility", () => {
		it("shows all non-discarded states including Collaborative Draft to owner only and excludes discarded", async () => {
			const h = await createMetadataHarness();
			const collabSubtype =
				await h.f.organizations.createRegistrationCatalogValue({
					organizationId: h.f.organization.id,
					kind: "class_subtype",
					displayName: "Chamber Duet",
					normalizedName: "chamber-duet",
					collaborative: true,
				});
			const draftCls = await addFestivalClass(h, {
				displayName: "A1 Collaborative Duet",
				classSubtypeId: collabSubtype.id,
				collaborative: true,
				suffix: "draft",
			});
			const discardedCls = await addFestivalClass(h, {
				displayName: "A2 Discarded Duet",
				classSubtypeId: collabSubtype.id,
				collaborative: true,
				suffix: "discarded",
			});
			const waitlistCls = await addFestivalClass(h, {
				displayName: "A3 Waitlist Solo",
				suffix: "waitlist",
			});
			const offeredCls = await addFestivalClass(h, {
				displayName: "A4 Offered Solo",
				suffix: "offered",
			});
			const regCls = await addFestivalClass(h, {
				displayName: "A5 Registered Solo",
				suffix: "registered",
			});
			const withdrawnCls = await addFestivalClass(h, {
				displayName: "A6 Withdrawn Solo",
				suffix: "withdrawn",
			});

			const parentActor = {
				actorType: "parent" as const,
				actorId: h.f.customer.id,
			};
			const adminActor = { actorType: "admin" as const, actorId: "admin-1" };
			const systemActor = { actorType: "system" as const, actorId: "sys-1" };

			await h.f.registrationService.createDraft({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: draftCls.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: parentActor,
			});
			const toDiscard = await h.f.registrationService.createDraft({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: discardedCls.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: parentActor,
			});
			await h.f.registrationService.discardDraft({
				organizationId: h.f.organization.id,
				registrationId: toDiscard.registration.id,
				actor: parentActor,
			});
			await h.f.registrationService.createWaitlistRegistration({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: waitlistCls.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: parentActor,
			});
			const offered = await h.f.registrationService.createWaitlistRegistration({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: offeredCls.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: parentActor,
			});
			await h.f.registrationService.offerWaitlistRegistration({
				organizationId: h.f.organization.id,
				registrationId: offered.registration.id,
				actor: adminActor,
			});
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: regCls.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				shopifyOrderGid: "gid://shopify/Order/p-reg",
				shopifyOrderLineGid: "gid://shopify/LineItem/p-reg",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: systemActor,
			});
			const paidForWithdraw =
				await h.f.registrationService.confirmVerifiedPayment({
					organizationId: h.f.organization.id,
					festivalId: h.f.festival.id,
					festivalClassId: withdrawnCls.id,
					parentCustomerId: h.f.customer.id,
					childId: h.f.child.id,
					shopifyOrderGid: "gid://shopify/Order/p-wd",
					shopifyOrderLineGid: "gid://shopify/LineItem/p-wd",
					paidAmountCents: 5000,
					paidCurrencyCode: "USD",
					actor: systemActor,
				});
			await h.f.registrationService.withdraw({
				organizationId: h.f.organization.id,
				registrationId: paidForWithdraw.registration.id,
				actor: parentActor,
			});

			const parentARes = await getReport(h, { sessionId: "sess-p3" });
			expect(parentARes.status).toBe(200);
			const { report } = (await parentARes.json()) as {
				report: RegistrationReportResponse;
			};
			expect(report.role).toBe("parent");
			expect(report.rows.map((r) => r.state)).toEqual([
				"draft",
				"waitlist",
				"available_for_registration",
				"registered",
				"withdrawn",
			]);
			expect(
				report.rows.find((r) => r.className === "A2 Discarded Duet"),
			).toBeUndefined();
			const draftRow = report.rows[0];
			expect(draftRow.statusLabel).toBe("Collaborative Draft");
			expect(draftRow.isCollaborativeDraft).toBe(true);

			const parentACsvRes = await getReport(h, {
				sessionId: "sess-p3",
				csv: true,
			});
			expect(parentACsvRes.status).toBe(200);
			const parentACsv = await parentACsvRes.text();
			assertCsvMatchesJson(parentACsv, report);
			expect(parentACsv).toContain("Collaborative Draft");
			expect(parentACsv).not.toContain("A2 Discarded Duet");

			// Parent B in same org/festival sees neither Parent A's children nor Collaborative Draft
			const parentB = await createCustomerSession(h, {
				sessionId: "sess-parent-b",
				shopifyCustomerGid: "gid://shopify/Customer/701",
				name: "Parent Bravo",
				email: "bravo@household.test",
			});
			await h.f.customers.createChild({
				organizationId: h.f.organization.id,
				parentCustomerId: parentB.id,
				displayName: "Bravo Child",
			});
			const parentBJson = (await (
				await getReport(h, { sessionId: "sess-parent-b" })
			).json()) as { report: RegistrationReportResponse };
			expect(parentBJson.report.rows).toHaveLength(0);
			const parentBCsv = await (
				await getReport(h, { sessionId: "sess-parent-b", csv: true })
			).text();
			expect(parentBCsv).not.toContain("Aria Pianist");
			expect(parentBCsv).not.toContain("Collaborative Draft");
		});
	});

	describe("teacher & accompanist views, metadata reassignment & privacy", () => {
		it("scopes teacher & accompanist to registered + post-reg withdrawn, honors latest reassignment, and leaks no private parent/payment data", async () => {
			const h = await createMetadataHarness();
			await h.f.customers.applyCustomerProfile({
				organizationId: h.f.organization.id,
				customerId: h.f.customer.id,
				source: "festival",
				updatedAtIso: NOW_ISO,
				profile: {
					name: "Parent Secret",
					email: "private-parent@secret.test",
					phone: "555-867-5309",
					mailingAddress: {
						line1: "123 Secret Ln",
						city: "Secretville",
						region: "OR",
						postalCode: "97201",
						countryCode: "US",
					},
				},
			});

			const teacher1 = await createCustomerSession(h, {
				sessionId: "sess-teacher-1",
				shopifyCustomerGid: "gid://shopify/Customer/801",
				name: "Teacher One",
				email: "t1@teachers.test",
			});
			const teacher2 = await createCustomerSession(h, {
				sessionId: "sess-teacher-2",
				shopifyCustomerGid: "gid://shopify/Customer/802",
				name: "Teacher Two",
				email: "t2@teachers.test",
			});
			const accomp1 = await createCustomerSession(h, {
				sessionId: "sess-accomp-1",
				shopifyCustomerGid: "gid://shopify/Customer/803",
				name: "Accompanist One",
				email: "a1@accompanists.test",
			});
			const accomp2 = await createCustomerSession(h, {
				sessionId: "sess-accomp-2",
				shopifyCustomerGid: "gid://shopify/Customer/804",
				name: "Accompanist Two",
				email: "a2@accompanists.test",
			});

			const t1Grant = await grantTeacher(h, teacher1.id, "Prof. One", "t1");
			const t2Grant = await grantTeacher(h, teacher2.id, "Prof. Two", "t2");
			const a1Grant = await grantAccompanist(
				h,
				accomp1.id,
				"Accomp. Clara",
				"a1",
			);
			const a2Grant = await grantAccompanist(
				h,
				accomp2.id,
				"Accomp. Leo",
				"a2",
			);

			const collabSub = await h.f.organizations.createRegistrationCatalogValue({
				organizationId: h.f.organization.id,
				kind: "class_subtype",
				displayName: "Collab Trio",
				normalizedName: "collab-trio",
				collaborative: true,
			});
			const cDraft = await addFestivalClass(h, {
				displayName: "C1 Draft",
				classSubtypeId: collabSub.id,
				collaborative: true,
				suffix: "ta-1",
			});
			const cDiscard = await addFestivalClass(h, {
				displayName: "C2 Discarded",
				classSubtypeId: collabSub.id,
				collaborative: true,
				suffix: "ta-2",
			});
			const cWait = await addFestivalClass(h, {
				displayName: "C3 Waitlist",
				suffix: "ta-3",
			});
			const cOffer = await addFestivalClass(h, {
				displayName: "C4 Offered",
				suffix: "ta-4",
			});
			const cPreWd = await addFestivalClass(h, {
				displayName: "C5 Pre-Reg Withdrawn",
				suffix: "ta-5",
			});
			const cReg = await addFestivalClass(h, {
				displayName: "C6 Registered",
				suffix: "ta-6",
			});
			const cPostWd = await addFestivalClass(h, {
				displayName: "C7 Post-Reg Withdrawn",
				suffix: "ta-7",
			});
			const cReassigned = await addFestivalClass(h, {
				displayName: "C8 Reassigned Teacher",
				suffix: "ta-8",
			});

			const pActor = { actorType: "parent" as const, actorId: h.f.customer.id };
			const aActor = { actorType: "admin" as const, actorId: "admin-1" };
			const sActor = { actorType: "system" as const, actorId: "sys-1" };
			const t1a1Details = {
				teacherMembershipId: t1Grant.id,
				accompanistMembershipId: a1Grant.id,
				repertoireJson: [
					{ title: "Sonata", composer: "Mozart", durationSeconds: 180 },
				],
			};

			// Draft, Discarded, Waitlist, Offered, Pre-reg withdrawn -> hidden from teacher & accompanist
			await h.f.registrationService.createDraft({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: cDraft.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: pActor,
				details: t1a1Details,
			});
			const d = await h.f.registrationService.createDraft({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: cDiscard.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: pActor,
				details: t1a1Details,
			});
			await h.f.registrationService.discardDraft({
				organizationId: h.f.organization.id,
				registrationId: d.registration.id,
				actor: pActor,
			});
			await h.f.registrationService.createWaitlistRegistration({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: cWait.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: pActor,
				details: t1a1Details,
			});
			const off = await h.f.registrationService.createWaitlistRegistration({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: cOffer.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: pActor,
				details: t1a1Details,
			});
			await h.f.registrationService.offerWaitlistRegistration({
				organizationId: h.f.organization.id,
				registrationId: off.registration.id,
				actor: aActor,
			});
			const preWd = await h.f.registrationService.createWaitlistRegistration({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: cPreWd.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				actor: pActor,
				details: t1a1Details,
			});
			await h.f.registrationService.withdraw({
				organizationId: h.f.organization.id,
				registrationId: preWd.registration.id,
				actor: pActor,
			});

			// Registered & Post-registration withdrawn -> visible to teacher1 & accomp1
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: cReg.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				shopifyOrderGid: "gid://shopify/Order/secret-order-99",
				shopifyOrderLineGid: "gid://shopify/LineItem/secret-line-99",
				paidAmountCents: 7777,
				paidCurrencyCode: "USD",
				actor: sActor,
				details: t1a1Details,
			});
			const postWd = await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: cPostWd.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				shopifyOrderGid: "gid://shopify/Order/secret-order-100",
				shopifyOrderLineGid: "gid://shopify/LineItem/secret-line-100",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: sActor,
				details: t1a1Details,
			});
			await h.f.registrationService.withdraw({
				organizationId: h.f.organization.id,
				registrationId: postWd.registration.id,
				actor: pActor,
			});

			// Reassigned from teacher1+accomp1 -> teacher2+accomp2 on latest metadata
			const reassigned =
				await h.f.registrationService.createWaitlistRegistration({
					organizationId: h.f.organization.id,
					festivalId: h.f.festival.id,
					festivalClassId: cReassigned.id,
					parentCustomerId: h.f.customer.id,
					childId: h.f.child.id,
					actor: pActor,
					details: t1a1Details,
				});
			await h.f.registrationService.offerWaitlistRegistration({
				organizationId: h.f.organization.id,
				registrationId: reassigned.registration.id,
				actor: aActor,
			});
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: cReassigned.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				registrationId: reassigned.registration.id,
				shopifyOrderGid: "gid://shopify/Order/reassigned-1",
				shopifyOrderLineGid: "gid://shopify/LineItem/reassigned-1",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: sActor,
				details: {
					teacherMembershipId: t2Grant.id,
					accompanistMembershipId: a2Grant.id,
					repertoireJson: [],
				},
			});

			// Teacher 1 sees only C6 Registered and C7 Post-Reg Withdrawn
			const t1JsonRes = await getReport(h, {
				sessionId: "sess-teacher-1",
				query: "role=teacher",
			});
			expect(t1JsonRes.status).toBe(200);
			const t1RawJson = await t1JsonRes.text();
			const { report: t1Report } = JSON.parse(t1RawJson) as {
				report: RegistrationReportResponse;
			};
			expect(t1Report.rows.map((r) => r.className)).toEqual([
				"C6 Registered",
				"C7 Post-Reg Withdrawn",
			]);
			expect(t1Report.rows.every((r) => !r.isCollaborativeDraft)).toBe(true);

			// Teacher 2 sees only C8 Reassigned Teacher
			const t2Report = (
				(await (
					await getReport(h, {
						sessionId: "sess-teacher-2",
						query: "role=teacher",
					})
				).json()) as { report: RegistrationReportResponse }
			).report;
			expect(t2Report.rows.map((r) => r.className)).toEqual([
				"C8 Reassigned Teacher",
			]);

			// Accompanist 1 sees only C6 Registered and C7 Post-Reg Withdrawn
			const a1JsonRes = await getReport(h, {
				sessionId: "sess-accomp-1",
				query: "role=accompanist",
			});
			expect(a1JsonRes.status).toBe(200);
			const a1RawJson = await a1JsonRes.text();
			const { report: a1Report } = JSON.parse(a1RawJson) as {
				report: RegistrationReportResponse;
			};
			expect(a1Report.rows.map((r) => r.className)).toEqual([
				"C6 Registered",
				"C7 Post-Reg Withdrawn",
			]);

			// Accompanist 2 sees only C8 Reassigned Teacher
			const a2Report = (
				(await (
					await getReport(h, {
						sessionId: "sess-accomp-2",
						query: "role=accompanist",
					})
				).json()) as { report: RegistrationReportResponse }
			).report;
			expect(a2Report.rows.map((r) => r.className)).toEqual([
				"C8 Reassigned Teacher",
			]);

			// CSV parity and privacy check for both Teacher 1 and Accompanist 1
			const t1Csv = await (
				await getReport(h, {
					sessionId: "sess-teacher-1",
					query: "role=teacher",
					csv: true,
				})
			).text();
			const a1Csv = await (
				await getReport(h, {
					sessionId: "sess-accomp-1",
					query: "role=accompanist",
					csv: true,
				})
			).text();
			assertCsvMatchesJson(t1Csv, t1Report);
			assertCsvMatchesJson(a1Csv, a1Report);

			for (const payload of [t1RawJson, t1Csv, a1RawJson, a1Csv]) {
				expect(payload).not.toContain("private-parent@secret.test");
				expect(payload).not.toContain("555-867-5309");
				expect(payload).not.toContain("Secretville");
				expect(payload).not.toContain("secret-order-99");
				expect(payload).not.toContain("7777");
				expect(payload).not.toContain("paidAmountCents");
				expect(payload).not.toContain("parentEmail");
				expect(payload).not.toContain("birthDate");
			}
		});
	});

	describe("multi-role switching, festival filtering, CSV headers & formula-injection safety", () => {
		it("supports multi-role switching, festival filtering, exact CSV headers/defaults, and 1-to-1 parity", async () => {
			const h = await createMetadataHarness();
			// Default customer (sess-p3) already has child Aria Pianist -> Parent + Teacher + Accompanist
			const multiEmail = "multi@festival.test";
			const multiTeacherGrant = await grantTeacher(
				h,
				h.f.customer.id,
				"Multi Role Teacher",
				"multi-t",
				multiEmail,
			);
			const multiAccompGrant = await grantAccompanist(
				h,
				h.f.customer.id,
				"Multi Role Accompanist",
				"multi-a",
				multiEmail,
			);

			const otherParent = await createCustomerSession(h, {
				sessionId: "sess-other-parent",
				shopifyCustomerGid: "gid://shopify/Customer/850",
				name: "Other Parent",
				email: "other@household.test",
			});
			const teacherStudent = await h.f.customers.createChild({
				organizationId: h.f.organization.id,
				parentCustomerId: otherParent.id,
				displayName: "Taught Student",
			});
			const accompStudent = await h.f.customers.createChild({
				organizationId: h.f.organization.id,
				parentCustomerId: otherParent.id,
				displayName: "Accompanied Student",
			});

			const fest2 = await h.f.organizations.createFestival({
				id: "fest-winter",
				organizationId: h.f.organization.id,
				code: "WIN2026",
				shortName: "winter-2026",
				name: "Winter Festival 2026",
				startDate: "2026-12-01",
				endDate: "2026-12-05",
				registrationOpensAt: "2026-05-01T00:00:00.000Z",
				registrationClosesAt: "2026-11-01T00:00:00.000Z",
			});
			const clsFest1Parent = await addFestivalClass(h, {
				displayName: "F1 Parent Class",
				suffix: "m1",
			});
			const clsFest2Parent = await addFestivalClass(h, {
				festivalId: fest2.id,
				displayName: "F2 Parent Class",
				suffix: "m2",
			});
			const clsTaught = await addFestivalClass(h, {
				displayName: "F1 Taught Class",
				suffix: "m3",
			});
			const clsAccomp = await addFestivalClass(h, {
				displayName: "F1 Accompanied Class",
				suffix: "m4",
			});

			const sysActor = { actorType: "system" as const, actorId: "sys" };
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: clsFest1Parent.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				shopifyOrderGid: "gid://shopify/Order/m1",
				shopifyOrderLineGid: "gid://shopify/LineItem/m1",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: sysActor,
			});
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: fest2.id,
				festivalClassId: clsFest2Parent.id,
				parentCustomerId: h.f.customer.id,
				childId: h.f.child.id,
				shopifyOrderGid: "gid://shopify/Order/m2",
				shopifyOrderLineGid: "gid://shopify/LineItem/m2",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: sysActor,
			});
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: clsTaught.id,
				parentCustomerId: otherParent.id,
				childId: teacherStudent.id,
				shopifyOrderGid: "gid://shopify/Order/m3",
				shopifyOrderLineGid: "gid://shopify/LineItem/m3",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: sysActor,
				details: {
					teacherMembershipId: multiTeacherGrant.id,
					accompanistMembershipId: null,
					repertoireJson: [],
				},
			});
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: clsAccomp.id,
				parentCustomerId: otherParent.id,
				childId: accompStudent.id,
				shopifyOrderGid: "gid://shopify/Order/m4",
				shopifyOrderLineGid: "gid://shopify/LineItem/m4",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: sysActor,
				details: {
					teacherMembershipId: "other-teacher",
					accompanistMembershipId: multiAccompGrant.id,
					repertoireJson: [],
				},
			});

			for (const [role, expectedStudents] of [
				["parent", ["Aria Pianist", "Aria Pianist"]],
				["teacher", ["Taught Student"]],
				["accompanist", ["Accompanied Student"]],
			] as const) {
				const jsonRes = await getReport(h, {
					sessionId: "sess-p3",
					query: `role=${role}`,
				});
				expect(jsonRes.status).toBe(200);
				const { report } = (await jsonRes.json()) as {
					report: RegistrationReportResponse;
				};
				expect(report.role).toBe(role);
				expect(report.availableRoles).toEqual([
					"parent",
					"teacher",
					"accompanist",
				]);
				expect(report.rows.map((r) => r.studentName)).toEqual([
					...expectedStudents,
				]);
				for (const row of report.rows) {
					expect(row.classTime).toBe(SCHEDULE_NOT_YET_AVAILABLE);
					expect(row.room).toBe(SCHEDULE_NOT_YET_AVAILABLE);
				}

				const csvRes = await getReport(h, {
					sessionId: "sess-p3",
					query: `role=${role}`,
					csv: true,
				});
				expect(csvRes.status).toBe(200);
				expect(csvRes.headers.get("Content-Type")).toBe(
					"text/csv; charset=utf-8",
				);
				expect(csvRes.headers.get("Cache-Control")).toBe("no-store");
				expect(csvRes.headers.get("Content-Disposition")).toBe(
					`attachment; filename="my-registrations-${role}-all.csv"`,
				);
				assertCsvMatchesJson(await csvRes.text(), report);
			}

			// Festival filter restricts both JSON and CSV to winter-2026
			const festJsonRes = await getReport(h, {
				sessionId: "sess-p3",
				query: "role=parent&festival=winter-2026",
			});
			const { report: festReport } = (await festJsonRes.json()) as {
				report: RegistrationReportResponse;
			};
			expect(festReport.festivalShortName).toBe("winter-2026");
			expect(festReport.rows.map((r) => r.className)).toEqual([
				"F2 Parent Class",
			]);

			const festCsvRes = await getReport(h, {
				sessionId: "sess-p3",
				query: "role=parent&festival=winter-2026",
				csv: true,
			});
			expect(festCsvRes.headers.get("Content-Disposition")).toBe(
				'attachment; filename="my-registrations-parent-winter-2026.csv"',
			);
			assertCsvMatchesJson(await festCsvRes.text(), festReport);
		});

		it("neutralizes spreadsheet formula-injection payloads and RFC 4180 quotes special characters", async () => {
			const h = await createMetadataHarness();
			const accompCustomer = await createCustomerSession(h, {
				sessionId: "sess-evil-acc",
				shopifyCustomerGid: "gid://shopify/Customer/888",
				name: "Evil Accompanist",
				email: "evil@accompanists.test",
			});
			const evilAccompGrant = await grantAccompanist(
				h,
				accompCustomer.id,
				'@HYPERLINK("http://evil.example","x")',
				"evil-acc",
			);

			const cases = [
				{
					student: "=CMD|' /C calc'!A0",
					cls: "+SUM(A1:A2)",
					accompanistId: evilAccompGrant.id,
				},
				{
					student: "-2+3",
					cls: "\t=1+1",
					accompanistId: null,
				},
				{
					student: "\r=1+1",
					cls: 'Quote "A", Comma\nLine2',
					accompanistId: null,
				},
			];

			for (let i = 0; i < cases.length; i += 1) {
				const c = cases[i];
				const child = await h.f.customers.createChild({
					organizationId: h.f.organization.id,
					parentCustomerId: h.f.customer.id,
					displayName: c.student,
				});
				const fc = await addFestivalClass(h, {
					displayName: c.cls,
					suffix: `evil-${i}`,
				});
				await h.f.registrationService.confirmVerifiedPayment({
					organizationId: h.f.organization.id,
					festivalId: h.f.festival.id,
					festivalClassId: fc.id,
					parentCustomerId: h.f.customer.id,
					childId: child.id,
					shopifyOrderGid: `gid://shopify/Order/evil-${i}`,
					shopifyOrderLineGid: `gid://shopify/LineItem/evil-${i}`,
					paidAmountCents: 5000,
					paidCurrencyCode: "USD",
					actor: { actorType: "system", actorId: "sys" },
					details: {
						teacherMembershipId: "t-any",
						accompanistMembershipId: c.accompanistId,
						repertoireJson: [],
					},
				});
			}

			const csvRes = await getReport(h, { sessionId: "sess-p3", csv: true });
			expect(csvRes.status).toBe(200);
			const csvText = await csvRes.text();
			const rows = parseCsvRows(csvText).slice(1);
			expect(rows).toHaveLength(3);

			const byClass = new Map(rows.map((r) => [r[2], r]));
			const cmdRow = byClass.get("'+SUM(A1:A2)");
			expect(cmdRow?.[0]).toBe("'=CMD|' /C calc'!A0");
			expect(cmdRow?.[4]).toBe('\'@HYPERLINK("http://evil.example","x")');

			const tabRow = byClass.get("'\t=1+1");
			expect(tabRow?.[0]).toBe("'-2+3");
			expect(tabRow?.[4]).toBe(ACCOMPANIST_NOT_ASSIGNED);

			const crRow = byClass.get('Quote "A", Comma\nLine2');
			expect(crRow?.[0]).toBe("'\r=1+1");

			// Verify raw CSV contains RFC 4180 escaped quotes for comma/quote/newline values
			expect(csvText).toContain(
				'"\'@HYPERLINK(""http://evil.example"",""x"")"',
			);
			expect(csvText).toContain('"Quote ""A"", Comma\nLine2"');
		});
	});

	describe("revoked entitlements, rejected profiles & historical expired grants", () => {
		it("denies teacher report and CSV access when teacher grant is revoked and profile is rejected or absent", async () => {
			const h = await createMetadataHarness();
			const division = await getDefaultDivision(h);

			const teacherWithRejected = await createCustomerSession(h, {
				sessionId: "sess-rev-t-rej",
				shopifyCustomerGid: "gid://shopify/Customer/9101",
				name: "Revoked Rejected Teacher",
				email: "rev-t-rej@teachers.test",
			});
			const grant1 = await grantTeacher(
				h,
				teacherWithRejected.id,
				"Revoked Rejected Teacher",
				"rev-t-rej",
				"rev-t-rej@teachers.test",
			);
			await h.f.organizations.revokeEntitlement({
				organizationId: h.f.organization.id,
				entitlementId: grant1.id,
				actorUserId: "admin-1",
				reason: "Revoked in test",
				revokedAtIso: NOW_ISO,
			});
			const profile1 = await h.f.organizations.getTeacherProfile(
				h.f.organization.id,
				teacherWithRejected.id,
			);
			expect(profile1).not.toBeNull();
			await h.f.organizations.updateTeacherProfileApproval(
				h.f.organization.id,
				profile1?.id ?? "",
				"rejected",
			);

			const teacherNoProfile = await createCustomerSession(h, {
				sessionId: "sess-rev-t-noprof",
				shopifyCustomerGid: "gid://shopify/Customer/9102",
				name: "Revoked No-Profile Teacher",
				email: "rev-t-noprof@teachers.test",
			});
			const offerings = await h.f.organizations.listMembershipProductRecords(
				h.f.organization.id,
			);
			const offering =
				offerings.find(
					(p) => p.entitlementClass === "teacher_membership" && p.isActive,
				) ??
				(await h.f.organizations.createMembershipProductRecord({
					organizationId: h.f.organization.id,
					entitlementClass: "teacher_membership",
					durationDays: 365,
					isActive: true,
					shopifyProductGid: "gid://shopify/Product/t-rev-noprof",
					shopifyVariantGid: "gid://shopify/ProductVariant/t-rev-noprof",
					productNameSnapshot: "Teacher Revoked NoProf",
				}));
			const grant2 = await h.f.organizations.createEntitlementGrantSnapshot({
				organizationId: h.f.organization.id,
				customerId: teacherNoProfile.id,
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "50.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "t-intent-rev-noprof",
				shopifyOrderGid: "gid://shopify/Order/t-rev-noprof",
				shopifyOrderLineGid: "gid://shopify/LineItem/t-rev-noprof",
				startsOn: "2026-01-01",
				endsOn: "2027-01-01",
				status: "active",
				verifiedIdentityEmail: "rev-t-noprof@teachers.test",
			});
			await h.f.organizations.revokeEntitlement({
				organizationId: h.f.organization.id,
				entitlementId: grant2.id,
				actorUserId: "admin-1",
				reason: "Revoked in test",
				revokedAtIso: NOW_ISO,
			});

			for (const sessionId of ["sess-rev-t-rej", "sess-rev-t-noprof"]) {
				const defaultRes = await getReport(h, { sessionId });
				expect(defaultRes.status).toBe(200);
				const { report } = (await defaultRes.json()) as {
					report: RegistrationReportResponse;
				};
				expect(report.availableRoles).not.toContain("teacher");

				const teacherJson = await getReport(h, {
					sessionId,
					query: "role=teacher",
				});
				const teacherCsv = await getReport(h, {
					sessionId,
					query: "role=teacher",
					csv: true,
				});
				expect(teacherJson.status).toBe(403);
				expect(teacherCsv.status).toBe(403);
			}
		});

		it("denies accompanist report and CSV access when accompanist grant is revoked and profile is rejected or absent", async () => {
			const h = await createMetadataHarness();
			const division = await getDefaultDivision(h);

			const accompWithRejected = await createCustomerSession(h, {
				sessionId: "sess-rev-a-rej",
				shopifyCustomerGid: "gid://shopify/Customer/9103",
				name: "Revoked Rejected Accompanist",
				email: "rev-a-rej@accompanists.test",
			});
			const grant1 = await grantAccompanist(
				h,
				accompWithRejected.id,
				"Revoked Rejected Accompanist",
				"rev-a-rej",
				"rev-a-rej@accompanists.test",
			);
			await h.f.organizations.revokeEntitlement({
				organizationId: h.f.organization.id,
				entitlementId: grant1.id,
				actorUserId: "admin-1",
				reason: "Revoked in test",
				revokedAtIso: NOW_ISO,
			});
			const profile1 = await h.f.organizations.getAccompanistProfile(
				h.f.organization.id,
				accompWithRejected.id,
			);
			expect(profile1).not.toBeNull();
			await h.f.organizations.updateAccompanistProfileApproval(
				h.f.organization.id,
				profile1?.id ?? "",
				"rejected",
			);

			const accompNoProfile = await createCustomerSession(h, {
				sessionId: "sess-rev-a-noprof",
				shopifyCustomerGid: "gid://shopify/Customer/9104",
				name: "Revoked No-Profile Accompanist",
				email: "rev-a-noprof@accompanists.test",
			});
			const grant2 = await h.f.organizations.createAccompanistMembershipGrant({
				organizationId: h.f.organization.id,
				customerId: accompNoProfile.id,
				normalizedEmail: "rev-a-noprof@accompanists.test",
				offeringNameSnapshot: "Accompanist Membership",
				source: "accompanist_form",
				contact: {
					name: "Revoked No-Profile Accompanist",
					email: "rev-a-noprof@accompanists.test",
					city: "Denver",
					phone: "303-555-0199",
				},
				divisions: [
					{ divisionId: division.id, divisionName: division.displayName },
				],
				startsOn: "2026-01-01",
				endsOn: "2027-01-01",
			});
			await h.f.organizations.revokeEntitlement({
				organizationId: h.f.organization.id,
				entitlementId: grant2.id,
				actorUserId: "admin-1",
				reason: "Revoked in test",
				revokedAtIso: NOW_ISO,
			});

			for (const sessionId of ["sess-rev-a-rej", "sess-rev-a-noprof"]) {
				const defaultRes = await getReport(h, { sessionId });
				expect(defaultRes.status).toBe(200);
				const { report } = (await defaultRes.json()) as {
					report: RegistrationReportResponse;
				};
				expect(report.availableRoles).not.toContain("accompanist");

				const accompJson = await getReport(h, {
					sessionId,
					query: "role=accompanist",
				});
				const accompCsv = await getReport(h, {
					sessionId,
					query: "role=accompanist",
					csv: true,
				});
				expect(accompJson.status).toBe(403);
				expect(accompCsv.status).toBe(403);
			}
		});

		it("retains report and CSV access for expired non-revoked grants while excluding registrations on revoked grants", async () => {
			const h = await createMetadataHarness();
			const division = await getDefaultDivision(h);
			const sysActor = { actorType: "system" as const, actorId: "sys" };

			const teacherCustomer = await createCustomerSession(h, {
				sessionId: "sess-exp-rev-teacher",
				shopifyCustomerGid: "gid://shopify/Customer/9105",
				name: "Historical Teacher",
				email: "hist-teacher@teachers.test",
			});
			const offerings = await h.f.organizations.listMembershipProductRecords(
				h.f.organization.id,
			);
			const offering =
				offerings.find(
					(p) => p.entitlementClass === "teacher_membership" && p.isActive,
				) ??
				(await h.f.organizations.createMembershipProductRecord({
					organizationId: h.f.organization.id,
					entitlementClass: "teacher_membership",
					durationDays: 365,
					isActive: true,
					shopifyProductGid: "gid://shopify/Product/t-hist",
					shopifyVariantGid: "gid://shopify/ProductVariant/t-hist",
					productNameSnapshot: "Teacher Historical",
				}));
			const expiredTeacherGrant =
				await h.f.organizations.createEntitlementGrantSnapshot({
					organizationId: h.f.organization.id,
					customerId: teacherCustomer.id,
					entitlementClass: "teacher_membership",
					offeringId: offering.id,
					durationDays: 365,
					divisionId: division.id,
					divisionNameSnapshot: division.displayName,
					paidAmount: "50.00",
					paidCurrencyCode: "USD",
					checkoutIntentId: "t-intent-exp",
					shopifyOrderGid: "gid://shopify/Order/t-exp",
					shopifyOrderLineGid: "gid://shopify/LineItem/t-exp",
					startsOn: "2021-01-01",
					endsOn: "2022-01-01",
					status: "expired",
					verifiedIdentityEmail: "hist-teacher@teachers.test",
				});
			expect(expiredTeacherGrant.status).toBe("expired");
			const revokedTeacherGrant =
				await h.f.organizations.createEntitlementGrantSnapshot({
					organizationId: h.f.organization.id,
					customerId: teacherCustomer.id,
					entitlementClass: "teacher_membership",
					offeringId: offering.id,
					durationDays: 365,
					divisionId: division.id,
					divisionNameSnapshot: division.displayName,
					paidAmount: "50.00",
					paidCurrencyCode: "USD",
					checkoutIntentId: "t-intent-rev2",
					shopifyOrderGid: "gid://shopify/Order/t-rev2",
					shopifyOrderLineGid: "gid://shopify/LineItem/t-rev2",
					startsOn: "2026-01-01",
					endsOn: "2027-01-01",
					status: "active",
					verifiedIdentityEmail: "hist-teacher@teachers.test",
				});
			await h.f.organizations.revokeEntitlement({
				organizationId: h.f.organization.id,
				entitlementId: revokedTeacherGrant.id,
				actorUserId: "admin-1",
				reason: "Revoked second grant",
				revokedAtIso: NOW_ISO,
			});

			const accompCustomer = await createCustomerSession(h, {
				sessionId: "sess-exp-rev-accomp",
				shopifyCustomerGid: "gid://shopify/Customer/9106",
				name: "Historical Accompanist",
				email: "hist-accomp@accompanists.test",
			});
			const expiredAccompGrant =
				await h.f.organizations.createAccompanistMembershipGrant({
					organizationId: h.f.organization.id,
					customerId: accompCustomer.id,
					normalizedEmail: "hist-accomp@accompanists.test",
					offeringNameSnapshot: "Accompanist Membership",
					source: "accompanist_form",
					contact: {
						name: "Historical Accompanist",
						email: "hist-accomp@accompanists.test",
						city: "Denver",
						phone: "303-555-0199",
					},
					divisions: [
						{ divisionId: division.id, divisionName: division.displayName },
					],
					startsOn: "2021-01-01",
					endsOn: "2022-01-01",
				});
			expect(expiredAccompGrant.status).toBe("expired");
			const revokedAccompGrant =
				await h.f.organizations.createAccompanistMembershipGrant({
					organizationId: h.f.organization.id,
					customerId: accompCustomer.id,
					normalizedEmail: "hist-accomp@accompanists.test",
					offeringNameSnapshot: "Accompanist Membership",
					source: "accompanist_form",
					contact: {
						name: "Historical Accompanist",
						email: "hist-accomp@accompanists.test",
						city: "Denver",
						phone: "303-555-0199",
					},
					divisions: [
						{ divisionId: division.id, divisionName: division.displayName },
					],
					startsOn: "2026-01-01",
					endsOn: "2027-01-01",
				});
			await h.f.organizations.revokeEntitlement({
				organizationId: h.f.organization.id,
				entitlementId: revokedAccompGrant.id,
				actorUserId: "admin-1",
				reason: "Revoked second accompanist grant",
				revokedAtIso: NOW_ISO,
			});

			const clsExp = await addFestivalClass(h, {
				displayName: "Expired Grant Class",
				suffix: "exp-1",
			});
			const clsRev = await addFestivalClass(h, {
				displayName: "Revoked Grant Class",
				suffix: "rev-1",
			});
			const childExp = await h.f.customers.createChild({
				organizationId: h.f.organization.id,
				parentCustomerId: h.f.customer.id,
				displayName: "Expired Grant Student",
			});
			const childRev = await h.f.customers.createChild({
				organizationId: h.f.organization.id,
				parentCustomerId: h.f.customer.id,
				displayName: "Revoked Grant Student",
			});

			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: clsExp.id,
				parentCustomerId: h.f.customer.id,
				childId: childExp.id,
				shopifyOrderGid: "gid://shopify/Order/exp-1",
				shopifyOrderLineGid: "gid://shopify/LineItem/exp-1",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: sysActor,
				details: {
					teacherMembershipId: expiredTeacherGrant.id,
					accompanistMembershipId: expiredAccompGrant.id,
					repertoireJson: [],
				},
			});
			await h.f.registrationService.confirmVerifiedPayment({
				organizationId: h.f.organization.id,
				festivalId: h.f.festival.id,
				festivalClassId: clsRev.id,
				parentCustomerId: h.f.customer.id,
				childId: childRev.id,
				shopifyOrderGid: "gid://shopify/Order/rev-1",
				shopifyOrderLineGid: "gid://shopify/LineItem/rev-1",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				actor: sysActor,
				details: {
					teacherMembershipId: revokedTeacherGrant.id,
					accompanistMembershipId: revokedAccompGrant.id,
					repertoireJson: [],
				},
			});

			for (const [sessionId, role] of [
				["sess-exp-rev-teacher", "teacher"],
				["sess-exp-rev-accomp", "accompanist"],
			] as const) {
				const jsonRes = await getReport(h, {
					sessionId,
					query: `role=${role}`,
				});
				expect(jsonRes.status).toBe(200);
				const { report } = (await jsonRes.json()) as {
					report: RegistrationReportResponse;
				};
				expect(report.availableRoles).toContain(role);
				expect(report.rows.map((r) => r.studentName)).toEqual([
					"Expired Grant Student",
				]);

				const csvRes = await getReport(h, {
					sessionId,
					query: `role=${role}`,
					csv: true,
				});
				expect(csvRes.status).toBe(200);
				assertCsvMatchesJson(await csvRes.text(), report);
			}
		});
	});

	describe("SQL query predicates", () => {
		it("enforces revoked_at IS NULL and non-rejected profile approval in queryCustomerReportRoleFlagsSql", async () => {
			const unsafeSpy = spyOn(sql, "unsafe").mockResolvedValueOnce([] as never);
			try {
				await queryCustomerReportRoleFlagsSql("public", "org-1", "cust-1");
				expect(unsafeSpy).toHaveBeenCalledTimes(1);
				const querySql = String(unsafeSpy.mock.calls[0]?.[0] ?? "");
				const revokedMatches = querySql.match(/revoked_at\s+IS\s+NULL/gi) ?? [];
				expect(revokedMatches.length).toBeGreaterThanOrEqual(2);
				expect(querySql).toMatch(
					/tp\.approval_status\s*(?:<>|!=)\s*'rejected'/i,
				);
				expect(querySql).toMatch(
					/ap\.approval_status\s*(?:<>|!=)\s*'rejected'/i,
				);
			} finally {
				unsafeSpy.mockRestore();
			}
		});

		it("enforces tme.revoked_at IS NULL and festival_id join predicates in teacher report SQL", async () => {
			const unsafeSpy = spyOn(sql, "unsafe").mockResolvedValueOnce([] as never);
			try {
				await queryProfessionalRegistrationReportSql(
					"public",
					"org-1",
					"cust-1",
					"teacher",
				);
				expect(unsafeSpy).toHaveBeenCalledTimes(1);
				const querySql = String(unsafeSpy.mock.calls[0]?.[0] ?? "");
				expect(querySql).toMatch(/tme\.revoked_at\s+IS\s+NULL/i);
				expect(querySql).toMatch(/fc\.festival_id\s*=\s*r\.festival_id/i);
				expect(querySql).toMatch(/rm\.festival_id\s*=\s*r\.festival_id/i);
			} finally {
				unsafeSpy.mockRestore();
			}
		});

		it("enforces ame.revoked_at IS NULL and festival_id join predicates in accompanist report SQL", async () => {
			const unsafeSpy = spyOn(sql, "unsafe").mockResolvedValueOnce([] as never);
			try {
				await queryProfessionalRegistrationReportSql(
					"public",
					"org-1",
					"cust-1",
					"accompanist",
				);
				expect(unsafeSpy).toHaveBeenCalledTimes(1);
				const querySql = String(unsafeSpy.mock.calls[0]?.[0] ?? "");
				expect(querySql).toMatch(/ame\.revoked_at\s+IS\s+NULL/i);
				expect(querySql).toMatch(/fc\.festival_id\s*=\s*r\.festival_id/i);
				expect(querySql).toMatch(/rm\.festival_id\s*=\s*r\.festival_id/i);
			} finally {
				unsafeSpy.mockRestore();
			}
		});

		it("enforces festival_id join predicates in queryParentRegistrationReportSql", async () => {
			const unsafeSpy = spyOn(sql, "unsafe").mockResolvedValueOnce([] as never);
			try {
				await queryParentRegistrationReportSql("public", "org-1", "cust-1");
				expect(unsafeSpy).toHaveBeenCalledTimes(1);
				const querySql = String(unsafeSpy.mock.calls[0]?.[0] ?? "");
				expect(querySql).toMatch(/fc\.festival_id\s*=\s*r\.festival_id/i);
				expect(querySql).toMatch(/rm\.festival_id\s*=\s*r\.festival_id/i);
			} finally {
				unsafeSpy.mockRestore();
			}
		});
	});

	describe("response security headers", () => {
		it("sets Cache-Control: no-store on JSON report and X-Content-Type-Options: nosniff + Cache-Control: no-store on CSV export", async () => {
			const h = await createMetadataHarness();

			const jsonRes = await getReport(h, { sessionId: "sess-p3" });
			expect(jsonRes.status).toBe(200);
			expect(jsonRes.headers.get("Cache-Control")).toBe("no-store");

			const csvRes = await getReport(h, { sessionId: "sess-p3", csv: true });
			expect(csvRes.status).toBe(200);
			expect(csvRes.headers.get("Cache-Control")).toBe("no-store");
			expect(csvRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
		});
	});
});
