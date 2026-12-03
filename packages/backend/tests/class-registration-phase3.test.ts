import { describe, expect, it, spyOn } from "bun:test";
import type {
	AdminBlockingDraftDto,
	AdminClassRegistrationsResponse,
	ClassRegistrationMetadata,
} from "@festival/common";
import { sql } from "bun";
import {
	createAdminPhase3App,
	createBandedClass,
	createMetadataHarness,
	makeAdminClassRegRow,
	makeCanonicalWork,
	patchRepertoirePieces,
	seedConfirmedEntitlement,
} from "./class-registration-phase3-fixture.js";
import { createPhase2Fixture } from "./domains/class-checkout/phase2-checkout-payment-fixture.js";

describe("Phase 3: Waitlist metadata edits, prerequisites, admin class views & blocking drafts", () => {
	it("1. edits waitlist metadata in place, canonicalizes catalog works, preserves manual pieces, rejects invalid links (400) & withdrawn edits (409)", async () => {
		const { f, repertoire, app } = await createMetadataHarness();
		const soloClass = await f.addClass({
			displayName: "Piano Solo",
			capacity: 1,
		});
		const concertoSubtype = await f.addSubtype({
			displayName: "Concerto",
			normalizedName: "concerto",
		});
		const concertoClass = await f.addClass({
			displayName: "Piano Concerto",
			capacity: 1,
			classSubtypeId: concertoSubtype.id,
		});
		repertoire.seedCanonicalWork(
			makeCanonicalWork({
				id: "work-sonata",
				organizationId: f.organization.id,
				title: "Piano Sonata No. 14",
				displayTitle: "Piano Sonata No. 14",
				composerName: "Ludwig van Beethoven",
				classifications: ["sonata"],
			}),
		);
		repertoire.seedCanonicalWork(
			makeCanonicalWork({
				id: "work-concerto",
				organizationId: f.organization.id,
				title: "Piano Concerto No. 21",
				displayTitle: "Piano Concerto No. 21 in C major",
				composerName: "Wolfgang Amadeus Mozart",
				classifications: ["concerto"],
			}),
		);
		repertoire.seedCanonicalWork(
			makeCanonicalWork({
				id: "work-inactive",
				organizationId: f.organization.id,
				isActive: false,
			}),
		);
		repertoire.seedCanonicalWork(
			makeCanonicalWork({ id: "work-other-org", organizationId: "other-org" }),
		);

		const wl = await f.createWaitlistReg(soloClass);
		const origId = wl.registration.id;
		const origQueuedAt = wl.registration.queuedAt;
		const base = `/organizations/${f.organization.slug}/customer/festivals/${f.festival.shortName}/registration/class-registrations`;
		const patchUrl = `${base}/${origId}/metadata`;

		const okRes = await patchRepertoirePieces(app, patchUrl, [
			{
				catalogWorkId: "work-sonata",
				title: "Wrong",
				composer: "Wrong",
				durationSeconds: 240,
			},
			{
				title: "Manual Nocturne",
				composer: "Frederic Chopin",
				durationSeconds: 180,
			},
		]);
		expect(okRes.status).toBe(200);
		const okBody = (await okRes.json()) as {
			metadata: ClassRegistrationMetadata;
		};
		expect(okBody.metadata.repertoireJson).toEqual([
			{
				catalogWorkId: "work-sonata",
				title: "Piano Sonata No. 14",
				composer: "Ludwig van Beethoven",
				durationSeconds: 240,
			},
			{
				title: "Manual Nocturne",
				composer: "Frederic Chopin",
				durationSeconds: 180,
			},
		]);
		const preserved = await f.registrationService.findById(
			f.organization.id,
			origId,
		);
		expect(preserved).toMatchObject({
			id: origId,
			childId: f.child.id,
			festivalClassId: soloClass.id,
			queuedAt: origQueuedAt,
		});

		for (const badId of ["work-missing", "work-inactive", "work-other-org"]) {
			const badRes = await patchRepertoirePieces(app, patchUrl, [
				{
					catalogWorkId: badId,
					title: "Bad",
					composer: "Bad",
					durationSeconds: 120,
				},
			]);
			expect(badRes.status).toBe(400);
		}

		const concertoWl = await f.createWaitlistReg(concertoClass);
		const concertoUrl = `${base}/${concertoWl.registration.id}/metadata`;
		const incompatRes = await patchRepertoirePieces(app, concertoUrl, [
			{
				catalogWorkId: "work-sonata",
				title: "Sonata",
				composer: "Beethoven",
				durationSeconds: 200,
			},
		]);
		expect(incompatRes.status).toBe(400);

		const compatRes = await patchRepertoirePieces(app, concertoUrl, [
			{
				catalogWorkId: "work-concerto",
				title: "Wrong",
				composer: "Wrong",
				durationSeconds: 300,
			},
		]);
		expect(compatRes.status).toBe(200);
		const compatBody = (await compatRes.json()) as {
			metadata: ClassRegistrationMetadata;
		};
		expect(compatBody.metadata.repertoireJson[0]).toMatchObject({
			title: "Piano Concerto No. 21 in C major",
			composer: "Wolfgang Amadeus Mozart",
		});

		await f.registrationService.withdraw({
			organizationId: f.organization.id,
			registrationId: origId,
			actor: f.parentActor,
		});
		const withdrawnRes = await patchRepertoirePieces(app, patchUrl, [
			{ title: "After Withdraw", composer: "Bach", durationSeconds: 90 },
		]);
		expect(withdrawnRes.status).toBe(409);
	});

	it("2a. matches exact performer, festival, division, and age band for confirmed & cart evidence and returns matchingClassIds/Names", async () => {
		const f = await createPhase2Fixture();
		const pianoDiv = (
			await f.organizations.listDivisions(f.organization.id)
		)[0];
		if (!pianoDiv) throw new Error("Expected piano division");
		const stringsDiv = await f.organizations.createDivision({
			organizationId: f.organization.id,
			displayName: "Strings",
			normalizedName: "strings",
		});
		const dependentSubtype = await f.addSubtype({
			displayName: "Honors Concerto",
			normalizedName: "honors-concerto",
			requiredSubtypeId: f.subtype.id,
		});
		const target = await createBandedClass(f, {
			displayName: "Honors Piano 10-12",
			divisionId: pianoDiv.id,
			classSubtypeId: dependentSubtype.id,
			minimumAge: 10,
			maximumAge: 12,
		});
		const wrongAge = await createBandedClass(f, {
			displayName: "Solo Piano 8-12",
			divisionId: pianoDiv.id,
			classSubtypeId: f.subtype.id,
			minimumAge: 8,
			maximumAge: 12,
		});
		await createBandedClass(f, {
			displayName: "Solo Strings 10-12",
			divisionId: stringsDiv.id,
			classSubtypeId: f.subtype.id,
			minimumAge: 10,
			maximumAge: 12,
		});

		const evalAll = async (
			items: Array<{ childId: string; festivalClassId: string }>,
		) =>
			f.checkoutService.evaluateEligibility(
				{
					organizationId: f.organization.id,
					customerId: f.customer.id,
					festivalShortName: f.festival.shortName,
					items,
				},
				{
					classes: await f.organizations.listFestivalClassConfigurations(
						f.organization.id,
						f.festival.id,
					),
				},
			);

		const noMatch = await evalAll([
			{ childId: f.child.id, festivalClassId: target.id },
		]);
		expect(noMatch.results[0]?.reasonCode).toBe("MISSING_PREREQUISITE");
		expect(
			noMatch.results[0]?.missingPrerequisite?.matchingClassIds,
		).toBeUndefined();
		expect(
			noMatch.results[0]?.missingPrerequisite?.matchingClassNames,
		).toBeUndefined();

		const exactPrereq = await createBandedClass(f, {
			displayName: "Solo Piano 10-12",
			divisionId: pianoDiv.id,
			classSubtypeId: f.subtype.id,
			minimumAge: 10,
			maximumAge: 12,
		});
		const match = await evalAll([
			{ childId: f.child.id, festivalClassId: target.id },
		]);
		expect(match.results[0]?.missingPrerequisite?.matchingClassIds).toEqual([
			exactPrereq.id,
		]);
		expect(match.results[0]?.missingPrerequisite?.matchingClassNames).toEqual([
			"Solo Piano 10-12",
		]);

		const wrongCart = await evalAll([
			{ childId: f.child.id, festivalClassId: wrongAge.id },
			{ childId: f.child.id, festivalClassId: target.id },
		]);
		expect(wrongCart.results[1]?.eligible).toBe(false);

		const validCart = await evalAll([
			{ childId: f.child.id, festivalClassId: exactPrereq.id },
			{ childId: f.child.id, festivalClassId: target.id },
		]);
		expect(validCart.results[1]?.eligible).toBe(true);

		await seedConfirmedEntitlement(f, exactPrereq.id, "prereq-1");
		const confirmed = await evalAll([
			{ childId: f.child.id, festivalClassId: target.id },
		]);
		expect(confirmed.results[0]?.eligible).toBe(true);
	});

	it("2b. offered registration bypasses capacity & closing window while enforcing prerequisites", async () => {
		const f = await createPhase2Fixture({
			now: new Date("2026-06-20T12:00:00.000Z"),
			registrationOpensAt: "2026-05-01T00:00:00.000Z",
			registrationClosesAt: "2026-06-15T00:00:00.000Z",
		});
		const depSubtype = await f.addSubtype({
			displayName: "Post-Close Concerto",
			normalizedName: "post-close-concerto",
			requiredSubtypeId: f.subtype.id,
		});
		const prereqClass = await f.addClass({
			displayName: "Solo Prereq",
			capacity: 5,
		});
		const targetClass = await f.addClass({
			displayName: "Full Target",
			capacity: 1,
			classSubtypeId: depSubtype.id,
		});
		await f.fillClassCapacity(targetClass, 1);
		const promoted = await f.createPromotedReg(targetClass);

		await expect(
			f.startCheckout([
				f.makeLine(targetClass, {
					classRegistrationId: promoted.registration.id,
				}),
			]),
		).rejects.toThrow(/Missing prerequisite/i);

		await seedConfirmedEntitlement(f, prereqClass.id, "prereq-closed");
		const started = await f.startCheckout([
			f.makeLine(targetClass, {
				classRegistrationId: promoted.registration.id,
			}),
		]);
		expect(started.checkoutUrl).toContain("/checkouts/");
	});

	it("3. admin class-filtered registrations returns 3 active counts, withdrawnEntries, queuedAt ASC, offeredAt, deduplicated openOfferContacts & hasBlockingCheckout", async () => {
		const { app, org, festival, cls } = await createAdminPhase3App({
			schema: "phase3_test",
		});
		const unsafeSpy = spyOn(sql, "unsafe");
		try {
			unsafeSpy.mockResolvedValueOnce([
				makeAdminClassRegRow({
					id: "reg-wl-2",
					state: "waitlist",
					festival_class_id: cls.id,
					queued_at: "2026-06-02T10:00:00.000Z",
				}),
				makeAdminClassRegRow({
					id: "reg-wl-1",
					state: "waitlist",
					festival_class_id: cls.id,
					queued_at: "2026-06-01T08:00:00.000Z",
				}),
				makeAdminClassRegRow({
					id: "reg-off-1",
					state: "available_for_registration",
					festival_class_id: cls.id,
					parent_customer_id: "p-shared",
					parent_name: "Shared Parent",
					parent_email: "shared@test.com",
					parent_phone: "555-9999",
					offered_at: "2026-06-03T09:00:00.000Z",
					has_blocking_checkout: true,
				}),
				makeAdminClassRegRow({
					id: "reg-off-2",
					state: "available_for_registration",
					festival_class_id: cls.id,
					parent_customer_id: "p-shared",
					parent_name: "Shared Parent",
					parent_email: "shared@test.com",
					parent_phone: "555-9999",
					offered_at: "2026-06-04T15:00:00.000Z",
					has_blocking_checkout: false,
				}),
				makeAdminClassRegRow({
					id: "reg-paid-1",
					state: "registered",
					festival_class_id: cls.id,
					registered_at: "2026-06-01T12:00:00.000Z",
				}),
				makeAdminClassRegRow({
					id: "reg-withdrawn-1",
					state: "withdrawn",
					festival_class_id: cls.id,
					withdrawn_at: "2026-06-05T12:00:00.000Z",
				}),
			]);

			const res = await app.request(
				`/api/organizations/${org.slug}/festivals/${festival.shortName}/classes/${cls.id}/registrations`,
				{ headers: { Authorization: "Bearer admin-token" } },
			);
			expect(res.status).toBe(200);
			const body = (await res.json()) as AdminClassRegistrationsResponse;
			expect(body.counts).toEqual({
				waitlist: 2,
				availableForRegistration: 2,
				registered: 1,
				withdrawn: 1,
			});
			expect(body.activeEntries.map((e) => e.id)).toEqual([
				"reg-wl-1",
				"reg-wl-2",
				"reg-off-1",
				"reg-off-2",
				"reg-paid-1",
			]);
			expect(body.activeEntries[2]).toMatchObject({
				offeredAt: "2026-06-03T09:00:00.000Z",
				hasBlockingCheckout: true,
			});
			expect(body.activeEntries[3]?.hasBlockingCheckout).toBe(false);
			expect(body.withdrawnEntries.map((e) => e.id)).toEqual([
				"reg-withdrawn-1",
			]);
			expect(body.openOfferContacts).toEqual([
				{
					parentCustomerId: "p-shared",
					parentName: "Shared Parent",
					parentEmail: "shared@test.com",
					parentPhone: "555-9999",
					offerCount: 2,
					lastOfferedAt: "2026-06-04T15:00:00.000Z",
				},
			]);
		} finally {
			unsafeSpy.mockRestore();
		}
	});

	it("4. returns collaborative subtype blocking drafts & requires non-empty reason on admin draft discard even in a closed festival", async () => {
		const { app, org, festival, subtype, cls, registrationService } =
			await createAdminPhase3App({
				schema: "phase3_test",
				registrationClosesAt: "2026-06-01T00:00:00.000Z",
			});
		const unsafeSpy = spyOn(sql, "unsafe");
		try {
			unsafeSpy.mockResolvedValueOnce([
				{
					id: "draft-block-1",
					festival_id: festival.id,
					festival_short_name: festival.shortName,
					festival_name: festival.name,
					festival_class_id: cls.id,
					class_name: cls.displayName,
					child_id: "ch-1",
					child_name: "Aria",
					parent_customer_id: "p-1",
					parent_name: "Parent Aria",
					parent_email: "parent@test.com",
					has_blocking_checkout: true,
					created_at: "2026-05-15T10:00:00.000Z",
					updated_at: "2026-05-15T10:00:00.000Z",
				},
			]);
			const blockingRes = await app.request(
				`/api/organizations/${org.slug}/admin/class-subtypes/${subtype.id}/blocking-drafts`,
				{ headers: { Authorization: "Bearer admin-token" } },
			);
			expect(blockingRes.status).toBe(200);
			const blockingBody = (await blockingRes.json()) as {
				blockingDrafts: AdminBlockingDraftDto[];
			};
			expect(blockingBody.blockingDrafts[0]).toMatchObject({
				id: "draft-block-1",
				festivalShortName: festival.shortName,
				className: cls.displayName,
				hasBlockingCheckout: true,
			});
			expect(unsafeSpy.mock.calls[0]?.[1]).toEqual([org.id, subtype.id]);
		} finally {
			unsafeSpy.mockRestore();
		}

		const draft = await registrationService.createDraft({
			organizationId: org.id,
			festivalId: festival.id,
			festivalClassId: cls.id,
			parentCustomerId: "p-1",
			childId: "ch-1",
			actor: { actorType: "parent", actorId: "p-1" },
		});
		const discardUrl = `/api/organizations/${org.slug}/festivals/${festival.shortName}/registrations/${draft.registration.id}/discard`;
		const adminHeaders = {
			Authorization: "Bearer admin-token",
			"Content-Type": "application/json",
		};
		const emptyRes = await app.request(discardUrl, {
			method: "POST",
			headers: adminHeaders,
			body: JSON.stringify({ reason: "   " }),
		});
		expect(emptyRes.status).toBe(400);
		const okRes = await app.request(discardUrl, {
			method: "POST",
			headers: adminHeaders,
			body: JSON.stringify({
				reason: "Unblocking subtype after festival close",
			}),
		});
		expect(okRes.status).toBe(200);
		expect(
			(await registrationService.findById(org.id, draft.registration.id))
				?.state,
		).toBe("discarded");
	});
});
