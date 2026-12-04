import { describe, expect, test } from "bun:test";
import {
	formatPublishedSectionStart,
	parseCsvRfc4180,
	SCHEDULE_NOT_YET_AVAILABLE,
	SCHEDULE_ROSTER_CSV_HEADERS,
} from "@festival/common";
import { sql } from "bun";
import { PostgresCustomerAvailabilityRepository } from "../src/customer/customer-availability-repository.js";
import {
	queryParentRegistrationReportSql,
	queryProfessionalRegistrationReportSql,
} from "../src/customer/customer-registration-report-queries.js";
import { PostgresCustomerAccountRepository } from "../src/customer/postgres-customer-account-repository.js";
import {
	ClassRegistrationService,
	PostgresClassRegistrationRepository,
} from "../src/domains/class-registration/index.js";
import { PostgresOrganizationRepository } from "../src/repo/postgres-organization-repository.js";
import { PostgresRoomRepository } from "../src/rooms/postgres-room-repository.js";
import { PostgresScheduleRepository } from "../src/scheduling/postgres-schedule-repository.js";
import { ScheduleValidationResultError } from "../src/scheduling/schedule-repository.js";
import { ScheduleService } from "../src/scheduling/schedule-service.js";
import {
	SHOPIFY_CUSTOMER_CLIENT_SECRET_PURPOSE,
	SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
	ShopifySecretKeyring,
} from "../src/shopify/encryption.js";
import {
	currentPostgresFixture,
	resetPostgresFixture,
} from "./postgres-test-fixture.js";

const hasPostgres = Boolean(
	process.env.POSTGRES_INTEGRATION_URL || process.env.DATABASE_URL,
);
const integrationDescribe = hasPostgres ? describe : describe.skip;
const integrationTest = hasPostgres ? test : test.skip;
const currentSchema = currentPostgresFixture("festival_scheduling");

const AES_KEY = Buffer.alloc(32, 11).toString("base64");
const KEYRING = (() => {
	const k = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ test: AES_KEY }),
		"test",
	);
	if (!k) throw new Error("Failed to create test keyring.");
	return k;
})();
const TZ = "America/Los_Angeles";

function formatSqlSchedule(
	raw:
		| {
				state: string;
				published_section_start_local: string | null;
				published_room_name: string | null;
				organization_timezone: string | null;
		  }
		| undefined,
): { classTime: string; room: string } {
	if (!raw) throw new Error("Expected SQL report row to be defined.");
	const published =
		raw.state === "registered" &&
		Boolean(raw.published_section_start_local) &&
		Boolean(raw.published_room_name);
	return {
		classTime:
			published && raw.published_section_start_local
				? formatPublishedSectionStart(
						raw.published_section_start_local,
						raw.organization_timezone ?? "UTC",
					)
				: SCHEDULE_NOT_YET_AVAILABLE,
		room:
			published && raw.published_room_name
				? raw.published_room_name
				: SCHEDULE_NOT_YET_AVAILABLE,
	};
}

integrationDescribe(
	"Festival Scheduling Postgres Integration (Issue #495 Part 2)",
	() => {
		integrationTest(
			"rehearses roster export, dry-run validation, post-export withdrawal rollback, atomic publish/retry, and same-class section move",
			async () => {
				const schema = await currentSchema();
				await resetPostgresFixture(schema);

				const organizations = new PostgresOrganizationRepository(schema);
				const customers = new PostgresCustomerAccountRepository(schema);
				const availability = new PostgresCustomerAvailabilityRepository(schema);
				const rooms = new PostgresRoomRepository(schema);
				const schedules = new PostgresScheduleRepository(schema);
				const registrations = new PostgresClassRegistrationRepository(schema);
				const registrationService = new ClassRegistrationService(registrations);
				const scheduleService = new ScheduleService({
					repository: schedules,
					organizations,
					rooms,
					availability,
					customers,
					classRegistrations: registrationService,
				});

				const org = await organizations.createOrganization({
					name: "Postgres Festival Org",
					slug: "pg-pafe",
				});
				await organizations.updateOrganizationTimezone(org.id, TZ);
				await customers.upsertIntegration({
					organizationId: org.id,
					storefrontDomain: "pg-pafe.myshopify.com",
					clientId: "pg-client",
					encryptedClientSecret: KEYRING.encrypt("pg-secret", {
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
				const concertoSubtype =
					await organizations.createRegistrationCatalogValue({
						organizationId: org.id,
						kind: "class_subtype",
						displayName: "Concerto",
						normalizedName: "concerto",
						collaborative: false,
					});
				const ensembleSubtype =
					await organizations.createRegistrationCatalogValue({
						organizationId: org.id,
						kind: "class_subtype",
						displayName: "Ensemble",
						normalizedName: "ensemble",
						collaborative: true,
					});

				const festival = await organizations.createFestival({
					id: "pg-fest-2026",
					organizationId: org.id,
					code: "PG2026",
					shortName: "pg-2026",
					name: "PG 2026 Festival",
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

				const nowIso = new Date().toISOString();
				async function createCustomer(
					sessionId: string,
					name: string,
					email: string,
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
						createdAtIso: nowIso,
						lastSeenAtIso: nowIso,
						expiresAtIso: "2030-01-01T00:00:00.000Z",
					});
					await customers.applyCustomerProfile({
						organizationId: org.id,
						customerId: customer.id,
						source: "festival",
						updatedAtIso: nowIso,
						profile: { name, email },
					});
					return customer;
				}

				const parent = await createCustomer(
					"pg-parent",
					"Pat Parent",
					"pg-parent@pafe.test",
				);
				const teacher = await createCustomer(
					"pg-teacher",
					"Terry Teacher",
					"pg-teacher@pafe.test",
				);
				const acc = await createCustomer(
					"pg-acc",
					"Alex Accompanist",
					"pg-acc@pafe.test",
				);

				const teacherProd = await organizations.createMembershipProductRecord({
					organizationId: org.id,
					entitlementClass: "teacher_membership",
					durationDays: 365,
					isActive: true,
					shopifyProductGid: "gid://shopify/Product/pg-t",
					shopifyVariantGid: "gid://shopify/ProductVariant/pg-t",
					productNameSnapshot: "Teacher Membership",
				});
				const teacherGrant = await organizations.createEntitlementGrantSnapshot(
					{
						organizationId: org.id,
						customerId: teacher.id,
						entitlementClass: "teacher_membership",
						offeringId: teacherProd.id,
						durationDays: 365,
						divisionId: division.id,
						divisionNameSnapshot: division.displayName,
						paidAmount: "50.00",
						paidCurrencyCode: "USD",
						checkoutIntentId: "pg-t-intent",
						shopifyOrderGid: "gid://shopify/Order/pg-t",
						shopifyOrderLineGid: "gid://shopify/LineItem/pg-t",
						startsOn: "2026-01-01",
						endsOn: "2027-01-01",
						status: "active",
						verifiedIdentityEmail: "pg-teacher@pafe.test",
					},
				);
				await organizations.upsertTeacherProfile({
					organizationId: org.id,
					customerId: teacher.id,
					displayName: "Terry Teacher",
					divisionIds: [division.id],
					publicDirectoryOptIn: true,
				});

				const accGrant = await organizations.createAccompanistMembershipGrant({
					organizationId: org.id,
					customerId: acc.id,
					normalizedEmail: "pg-acc@pafe.test",
					offeringNameSnapshot: "Accompanist Membership",
					source: "accompanist_form",
					contact: {
						name: "Alex Accompanist",
						email: "pg-acc@pafe.test",
						city: "Portland",
						phone: "503-555-0199",
					},
					divisions: [
						{ divisionId: division.id, divisionName: division.displayName },
					],
					startsOn: "2026-01-01",
					endsOn: "2027-01-01",
				});
				await organizations.upsertAccompanistProfile({
					organizationId: org.id,
					customerId: acc.id,
					displayName: "Alex Accompanist",
					divisionIds: [division.id],
					publicDirectoryOptIn: true,
				});

				const childSaved = await customers.createChild({
					organizationId: org.id,
					parentCustomerId: parent.id,
					displayName: "Alice Solo",
				});
				const childMissing = await customers.createChild({
					organizationId: org.id,
					parentCustomerId: parent.id,
					displayName: "Ben Concerto",
				});
				const childUnassigned = await customers.createChild({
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
						availableHours: [9, 10],
					},
					{
						organizationId: org.id,
						festivalId: festival.id,
						customerId: acc.id,
						subjectType: "accompanist",
						subjectId: acc.id,
						festivalDate: "2026-07-10",
						availableHours: [9, 10],
					},
				]);

				async function addClass(
					displayName: string,
					classSubtypeId: string,
					suffix: string,
				) {
					return organizations.createFestivalClassConfiguration({
						organizationId: org.id,
						festivalId: festival.id,
						displayName,
						classSubtypeId,
						divisionId: division.id,
						minimumAge: 8,
						maximumAge: 14,
						price: "50.00",
						maximumPerformancePieces: 2,
						performanceMinutes: 10,
						capacity: 10,
						isActive: true,
						shopifyProductGid: `gid://shopify/Product/pg-${suffix}`,
						shopifyVariantGid: `gid://shopify/ProductVariant/pg-${suffix}`,
					});
				}

				const soloClass = await addClass(
					"Solo Baroque",
					soloSubtype.id,
					"solo",
				);
				const concertoClass = await addClass(
					"Concerto Youth",
					concertoSubtype.id,
					"conc",
				);
				const ensClass = await addClass(
					"Chamber Ensemble",
					ensembleSubtype.id,
					"ens",
				);

				const sys = { actorType: "system" as const, actorId: "seed" };
				const par = { actorType: "parent" as const, actorId: parent.id };

				const soloReg = (
					await registrationService.confirmVerifiedPayment({
						organizationId: org.id,
						festivalId: festival.id,
						festivalClassId: soloClass.id,
						parentCustomerId: parent.id,
						childId: childSaved.id,
						shopifyOrderGid: "gid://shopify/Order/pg-secret-order",
						shopifyOrderLineGid: "gid://shopify/LineItem/pg-secret-line",
						paidAmountCents: 7777,
						paidCurrencyCode: "USD",
						actor: sys,
						details: {
							teacherMembershipId: teacherGrant.id,
							accompanistMembershipId: accGrant.id,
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
						shopifyOrderGid: "gid://shopify/Order/pg-conc-order",
						shopifyOrderLineGid: "gid://shopify/LineItem/pg-conc-line",
						paidAmountCents: 6500,
						paidCurrencyCode: "USD",
						actor: sys,
						details: {
							teacherMembershipId: teacherGrant.id,
							repertoireJson: [],
						},
					})
				).registration;

				const unassignedReg = (
					await registrationService.confirmVerifiedPayment({
						organizationId: org.id,
						festivalId: festival.id,
						festivalClassId: soloClass.id,
						parentCustomerId: parent.id,
						childId: childUnassigned.id,
						shopifyOrderGid: "gid://shopify/Order/pg-unassigned",
						shopifyOrderLineGid: "gid://shopify/LineItem/pg-unassigned",
						paidAmountCents: 5000,
						paidCurrencyCode: "USD",
						actor: sys,
						details: {
							teacherMembershipId: teacherGrant.id,
							repertoireJson: [],
						},
					})
				).registration;

				const ensReg = (
					await registrationService.confirmVerifiedPayment({
						organizationId: org.id,
						festivalId: festival.id,
						festivalClassId: ensClass.id,
						parentCustomerId: parent.id,
						childId: childSaved.id,
						shopifyOrderGid: "gid://shopify/Order/pg-ens",
						shopifyOrderLineGid: "gid://shopify/LineItem/pg-ens",
						paidAmountCents: 5000,
						paidCurrencyCode: "USD",
						actor: sys,
					})
				).registration;

				// 1. Eligible roster export excludes Ensemble, distinguishes Saved vs Missing, omits PII/payment
				const exported = await scheduleService.exportEligibleRosterCsv(
					org.id,
					festival.shortName,
				);
				const parsedRoster = parseCsvRfc4180(exported.csv);
				expect(parsedRoster.error).toBeNull();
				expect(parsedRoster.rows[0]).toEqual([...SCHEDULE_ROSTER_CSV_HEADERS]);
				const rosterById = new Map(
					parsedRoster.rows.slice(1).map((r) => [r[0], r]),
				);
				expect(rosterById.has(soloReg.id)).toBe(true);
				expect(rosterById.has(concertoReg.id)).toBe(true);
				expect(rosterById.has(unassignedReg.id)).toBe(true);
				expect(rosterById.has(ensReg.id)).toBe(false);
				expect(rosterById.get(soloReg.id)?.[9]).toBe("Saved");
				expect(rosterById.get(soloReg.id)?.[11]).toBe("Saved");
				expect(rosterById.get(concertoReg.id)?.[9]).toBe("Missing");
				expect(rosterById.get(concertoReg.id)?.[11]).toBe("Not applicable");
				expect(exported.csv.toLowerCase()).not.toContain("birth");
				expect(exported.csv).not.toContain("pg-secret-order");
				expect(exported.csv).not.toContain("7777");

				// 2. Dry-run rejects Ensemble, invalid room, out-of-window date, duplicate ID
				const badDraft = await scheduleService.createDraft(
					org.id,
					festival.shortName,
					"uid-admin",
					{
						sourceFilename: "bad.csv",
						rows: [
							{
								rowNumber: 2,
								registrationId: soloReg.id,
								sectionStart: "2026-07-10 09:00",
								room: roomA.name,
							},
							{
								rowNumber: 3,
								registrationId: soloReg.id,
								sectionStart: "2026-07-15 09:00",
								room: "Nonexistent Room",
							},
							{
								rowNumber: 4,
								registrationId: ensReg.id,
								sectionStart: "2026-07-10 10:00",
								room: roomA.name,
							},
						],
					},
				);
				const badDryRun = await scheduleService.validateDraft(
					org.id,
					festival.shortName,
					badDraft.id,
				);
				expect(badDryRun.valid).toBe(false);
				const badCodes = badDryRun.issues.map((i) => i.code);
				expect(badCodes).toContain("duplicate_registration");
				expect(badCodes).toContain("outside_festival_dates");
				expect(badCodes).toContain("invalid_room");
				expect(badCodes).toContain("ensemble_excluded");

				// Participant SQL reports remain unpublished during dry-run
				const parentDryRows = await queryParentRegistrationReportSql(
					schema,
					org.id,
					parent.id,
					festival.id,
				);
				for (const r of parentDryRows) {
					expect(formatSqlSchedule(r)).toEqual({
						classTime: SCHEDULE_NOT_YET_AVAILABLE,
						room: SCHEDULE_NOT_YET_AVAILABLE,
					});
				}

				// 3. Post-export withdrawal rejected inside publish transaction & rolled back cleanly
				const preWithdrawDraft = await scheduleService.createDraft(
					org.id,
					festival.shortName,
					"uid-admin",
					{
						sourceFilename: "pre-wd.csv",
						rows: [
							{
								rowNumber: 2,
								registrationId: soloReg.id,
								sectionStart: "2026-07-10 09:30",
								room: roomA.name,
							},
							{
								rowNumber: 3,
								registrationId: concertoReg.id,
								sectionStart: "2026-07-11 11:00",
								room: roomB.name,
							},
						],
					},
				);
				await registrationService.withdraw({
					organizationId: org.id,
					registrationId: concertoReg.id,
					actor: par,
				});

				let caughtError: unknown;
				try {
					await scheduleService.publishDraft(
						org.id,
						festival.shortName,
						preWithdrawDraft.id,
						"uid-admin",
						"pg-pub-wd",
					);
				} catch (err) {
					caughtError = err;
				}
				expect(caughtError).toBeInstanceOf(ScheduleValidationResultError);
				const valErr = caughtError as ScheduleValidationResultError;
				expect(valErr.status).toBe(422);
				expect(valErr.issues).toEqual(
					expect.arrayContaining([
						expect.objectContaining({
							code: "ineligible_registration",
							registrationId: concertoReg.id,
						}),
					]),
				);
				// Verify transaction rolled back cleanly
				const afterRollbackCount = (await sql.unsafe(
					`SELECT COUNT(*)::int AS cnt FROM ${schema}.schedule_assignments WHERE schedule_version_id = $1`,
					[preWithdrawDraft.id],
				)) as Array<{ cnt: number }>;
				expect(afterRollbackCount[0]?.cnt).toBe(0);
				const draftStatusAfterRollback = await schedules.getVersion(
					org.id,
					festival.id,
					preWithdrawDraft.id,
				);
				expect(draftStatusAfterRollback?.status).toBe("draft");

				// 4. Atomic publish v1 + idempotent retry (0 duplicate rows)
				const v1Draft = await scheduleService.createDraft(
					org.id,
					festival.shortName,
					"uid-admin",
					{
						sourceFilename: "v1.csv",
						rows: [
							{
								rowNumber: 2,
								registrationId: soloReg.id,
								sectionStart: "2026-07-10 09:30",
								room: roomA.name,
							},
						],
					},
				);
				const v1Pub = await scheduleService.publishDraft(
					org.id,
					festival.shortName,
					v1Draft.id,
					"uid-admin",
					"pg-pub-v1",
				);
				expect(v1Pub.status).toBe("published");
				expect(v1Pub.assignmentCount).toBe(1);

				const v1Retry = await scheduleService.publishDraft(
					org.id,
					festival.shortName,
					v1Draft.id,
					"uid-admin",
					"pg-pub-v1",
				);
				expect(v1Retry.id).toBe(v1Pub.id);
				expect(v1Retry.assignmentCount).toBe(1);

				const v1AssignCount = (await sql.unsafe(
					`SELECT COUNT(*)::int AS cnt FROM ${schema}.schedule_assignments WHERE schedule_version_id = $1`,
					[v1Draft.id],
				)) as Array<{ cnt: number }>;
				expect(v1AssignCount[0]?.cnt).toBe(1);

				// Verify Parent, Teacher, and Accompanist SQL reports show published v1
				const expectedV1Time = formatPublishedSectionStart(
					"2026-07-10 09:30",
					TZ,
				);
				const [parentV1, teacherV1, accV1] = await Promise.all([
					queryParentRegistrationReportSql(
						schema,
						org.id,
						parent.id,
						festival.id,
					),
					queryProfessionalRegistrationReportSql(
						schema,
						org.id,
						teacher.id,
						"teacher",
						festival.id,
					),
					queryProfessionalRegistrationReportSql(
						schema,
						org.id,
						acc.id,
						"accompanist",
						festival.id,
					),
				]);
				for (const list of [parentV1, teacherV1, accV1]) {
					const soloRow = list.find((r) => r.registration_id === soloReg.id);
					expect(soloRow).toBeDefined();
					expect(formatSqlSchedule(soloRow)).toEqual({
						classTime: expectedV1Time,
						room: roomA.name,
					});
				}
				const unassignedRow = parentV1.find(
					(r) => r.registration_id === unassignedReg.id,
				);
				expect(formatSqlSchedule(unassignedRow)).toEqual({
					classTime: SCHEDULE_NOT_YET_AVAILABLE,
					room: SCHEDULE_NOT_YET_AVAILABLE,
				});
				const withdrawnRow = parentV1.find(
					(r) => r.registration_id === concertoReg.id,
				);
				expect(withdrawnRow?.state).toBe("withdrawn");
				expect(formatSqlSchedule(withdrawnRow)).toEqual({
					classTime: SCHEDULE_NOT_YET_AVAILABLE,
					room: SCHEDULE_NOT_YET_AVAILABLE,
				});

				// Snapshot class_registrations and class_entitlements before v2 section move
				const regBefore = await sql.unsafe(
					`SELECT id, state, paid_amount_cents, paid_currency_code, shopify_order_gid, shopify_order_line_gid
				FROM ${schema}.class_registrations WHERE id = $1`,
					[soloReg.id],
				);
				const entBefore = await sql.unsafe(
					`SELECT id, status, paid_amount_cents, paid_currency_code, shopify_order_gid, shopify_order_line_gid
				FROM ${schema}.class_entitlements WHERE organization_id = $1 ORDER BY id`,
					[org.id],
				);

				// 5. Same-class section move publishes v2 atomically -> v1 superseded, v2 published
				const v2Draft = await scheduleService.createDraft(
					org.id,
					festival.shortName,
					"uid-admin",
					{
						sourceFilename: "v2.csv",
						rows: [
							{
								rowNumber: 2,
								registrationId: soloReg.id,
								sectionStart: "2026-07-12 13:15",
								room: roomB.name,
							},
						],
					},
				);
				// Reusing v1's publish idempotency key on a different draft while v1 is published throws 409
				await expect(
					scheduleService.publishDraft(
						org.id,
						festival.shortName,
						v2Draft.id,
						"uid-admin",
						"pg-pub-v1",
					),
				).rejects.toMatchObject({ status: 409 });

				const v2Pub = await scheduleService.publishDraft(
					org.id,
					festival.shortName,
					v2Draft.id,
					"uid-admin",
					"pg-pub-v2",
				);
				expect(v2Pub.status).toBe("published");

				const v1After = await schedules.getVersion(
					org.id,
					festival.id,
					v1Draft.id,
				);
				expect(v1After?.status).toBe("superseded");
				expect(v1After?.supersededAt).not.toBeNull();

				// Reusing v1's publish idempotency key after v1 is superseded throws 409
				await expect(
					scheduleService.publishDraft(
						org.id,
						festival.shortName,
						v1Draft.id,
						"uid-admin",
						"pg-pub-v1",
					),
				).rejects.toMatchObject({ status: 409 });

				// Partial unique index enforces at most 1 published version per festival
				let dupPubError: unknown;
				try {
					await sql.unsafe(
						`INSERT INTO ${schema}.schedule_versions (
						id, organization_id, festival_id, version_number, status, created_by_uid
					) VALUES ('dup-pub-version', $1, $2, 999, 'published', 'uid-admin')`,
						[org.id, festival.id],
					);
				} catch (err) {
					dupPubError = err;
				}
				expect(dupPubError).toMatchObject({ errno: "23505" });

				// Participant SQL reports reflect v2
				const expectedV2Time = formatPublishedSectionStart(
					"2026-07-12 13:15",
					TZ,
				);
				const [parentV2, teacherV2, accV2] = await Promise.all([
					queryParentRegistrationReportSql(
						schema,
						org.id,
						parent.id,
						festival.id,
					),
					queryProfessionalRegistrationReportSql(
						schema,
						org.id,
						teacher.id,
						"teacher",
						festival.id,
					),
					queryProfessionalRegistrationReportSql(
						schema,
						org.id,
						acc.id,
						"accompanist",
						festival.id,
					),
				]);
				for (const list of [parentV2, teacherV2, accV2]) {
					const soloRow = list.find((r) => r.registration_id === soloReg.id);
					expect(formatSqlSchedule(soloRow)).toEqual({
						classTime: expectedV2Time,
						room: roomB.name,
					});
				}

				// class_registrations, class_entitlements, and payment columns remain identical
				const regAfter = await sql.unsafe(
					`SELECT id, state, paid_amount_cents, paid_currency_code, shopify_order_gid, shopify_order_line_gid
				FROM ${schema}.class_registrations WHERE id = $1`,
					[soloReg.id],
				);
				const entAfter = await sql.unsafe(
					`SELECT id, status, paid_amount_cents, paid_currency_code, shopify_order_gid, shopify_order_line_gid
				FROM ${schema}.class_entitlements WHERE organization_id = $1 ORDER BY id`,
					[org.id],
				);
				expect(regAfter).toEqual(regBefore);
				expect(entAfter).toEqual(entBefore);
			},
		);
	},
);
