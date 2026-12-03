import { describe, expect, test } from "bun:test";
import { sql } from "bun";
import { currentPostgresFixture } from "../../postgres-test-fixture.js";
import { createPhase2PostgresFixture } from "./phase2-postgres-checkout-payment-fixture.js";

const currentSchema = currentPostgresFixture("class_reg_checkout_pay");
const integrationTest = process.env.POSTGRES_INTEGRATION_URL ? test : test.skip;

describe("Phase 2 Postgres integration: class registration checkout & payment", () => {
	integrationTest(
		"1. createIntent persists checkout_intent_lines.class_registration_id and atomically links class_registrations",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const collab = await f.addClass({
				displayName: "Atomic Link Duet",
				capacity: 4,
				collaborative: true,
			});
			const draft = await f.createDraftReg(collab);

			const outcome = await f.checkout.createIntent(
				f.makeDirectIntentInput(collab, draft.registration.id),
			);
			expect(outcome.kind).toBe("created");
			if (outcome.kind !== "created") return;

			const lineId = outcome.intent.lines?.[0]?.id;
			expect(lineId).toBeTruthy();

			const lineRows = (await sql.unsafe(
				`SELECT class_registration_id
				 FROM ${f.schema}.checkout_intent_lines
				 WHERE checkout_intent_id = $1 AND id = $2`,
				[outcome.intent.id, lineId],
			)) as Array<{ class_registration_id: string | null }>;
			expect(lineRows).toEqual([
				{ class_registration_id: draft.registration.id },
			]);

			const regRows = (await sql.unsafe(
				`SELECT checkout_intent_id, checkout_intent_line_id
				 FROM ${f.schema}.class_registrations
				 WHERE organization_id = $1 AND id = $2`,
				[f.organization.id, draft.registration.id],
			)) as Array<{
				checkout_intent_id: string | null;
				checkout_intent_line_id: string | null;
			}>;
			expect(regRows).toEqual([
				{
					checkout_intent_id: outcome.intent.id,
					checkout_intent_line_id: lineId ?? null,
				},
			]);
		},
	);

	integrationTest(
		"2a. Draft class correction wins before checkout -> createIntent rejects 409 registration_class_changed; refreshed checkout succeeds",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const oldClass = await f.addClass({
				displayName: "Old Draft Class",
				capacity: 5,
				price: "50.00",
				collaborative: true,
			});
			const newClass = await f.addClass({
				displayName: "Corrected Draft Class",
				capacity: 5,
				price: "65.00",
				collaborative: true,
			});
			const draft = await f.createDraftReg(oldClass);

			await f.registrationService.changeDraftClass({
				organizationId: f.organization.id,
				registrationId: draft.registration.id,
				newFestivalClassId: newClass.id,
				actor: f.parentActor,
			});

			await expect(
				f.checkout.createIntent(
					f.makeDirectIntentInput(oldClass, draft.registration.id),
				),
			).rejects.toMatchObject({
				status: 409,
				code: "registration_class_changed",
			});

			const { intent } = await f.startAndGetIntent([
				f.makeLine(newClass, { classRegistrationId: draft.registration.id }),
			]);
			expect(intent.lines?.[0]?.festivalClassId).toBe(newClass.id);
			expect(intent.lines?.[0]?.amount).toBe("65.00");
			expect(intent.lines?.[0]?.classRegistrationId).toBe(
				draft.registration.id,
			);
		},
	);

	integrationTest(
		"2b. Checkout wins -> changeDraftClass, submitDraftToWaitlist, discardDraft, withdraw, and reverseOffer all fail 409",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const draftA = await f.addClass({
				displayName: "Draft Lock A",
				capacity: 5,
				collaborative: true,
			});
			const draftB = await f.addClass({
				displayName: "Draft Lock B",
				capacity: 5,
				collaborative: true,
			});
			const promoCls = await f.addClass({
				displayName: "Promoted Lock",
				capacity: 1,
			});
			await f.fillClassCapacity(promoCls, 1);

			const draft = await f.createDraftReg(draftA);
			const promoted = await f.createPromotedReg(promoCls);
			await f.startCheckout([
				f.makeLine(draftA, { classRegistrationId: draft.registration.id }),
				f.makeLine(promoCls, {
					classRegistrationId: promoted.registration.id,
				}),
			]);

			const orgId = f.organization.id;
			await expect(
				f.registrationService.changeDraftClass({
					organizationId: orgId,
					registrationId: draft.registration.id,
					newFestivalClassId: draftB.id,
					actor: f.parentActor,
				}),
			).rejects.toMatchObject({ status: 409 });
			await expect(
				f.registrationService.submitDraftToWaitlist({
					organizationId: orgId,
					registrationId: draft.registration.id,
					actor: f.parentActor,
				}),
			).rejects.toMatchObject({ status: 409 });
			await expect(
				f.registrationService.discardDraft({
					organizationId: orgId,
					registrationId: draft.registration.id,
					actor: f.parentActor,
				}),
			).rejects.toMatchObject({ status: 409 });
			await expect(
				f.registrationService.withdraw({
					organizationId: orgId,
					registrationId: promoted.registration.id,
					actor: f.parentActor,
				}),
			).rejects.toMatchObject({ status: 409 });
			await expect(
				f.registrationService.reverseOffer({
					organizationId: orgId,
					registrationId: promoted.registration.id,
					actor: f.adminActor,
				}),
			).rejects.toMatchObject({ status: 409 });
		},
	);

	integrationTest(
		"2c. Concurrent changeDraftClass vs createIntent serializes cleanly with mutually exclusive outcome",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const oldClass = await f.addClass({
				displayName: "Race Class A",
				capacity: 5,
				collaborative: true,
			});
			const newClass = await f.addClass({
				displayName: "Race Class B",
				capacity: 5,
				collaborative: true,
			});
			const draft = await f.createDraftReg(oldClass);

			const [changeOutcome, intentOutcome] = await Promise.allSettled([
				f.registrationService.changeDraftClass({
					organizationId: f.organization.id,
					registrationId: draft.registration.id,
					newFestivalClassId: newClass.id,
					actor: f.parentActor,
				}),
				f.checkout.createIntent(
					f.makeDirectIntentInput(oldClass, draft.registration.id),
				),
			]);

			const succeededCount = [changeOutcome, intentOutcome].filter(
				(r) => r.status === "fulfilled",
			).length;
			expect(succeededCount).toBe(1);

			const latest = await f.registrationService.findById(
				f.organization.id,
				draft.registration.id,
			);
			if (changeOutcome.status === "fulfilled") {
				expect(intentOutcome.status).toBe("rejected");
				if (intentOutcome.status === "rejected") {
					expect(intentOutcome.reason).toMatchObject({
						status: 409,
						code: "registration_class_changed",
					});
				}
				expect(latest?.festivalClassId).toBe(newClass.id);
				expect(latest?.checkoutIntentId).toBeNull();
			} else {
				expect(intentOutcome.status).toBe("fulfilled");
				expect(changeOutcome.reason).toMatchObject({ status: 409 });
				expect(latest?.festivalClassId).toBe(oldClass.id);
				expect(latest?.checkoutIntentId).toBeTruthy();
			}
		},
	);

	integrationTest(
		"3. Promoted checkout on FULL class after general closing succeeds, payment confirms in place, retry confirms once",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
				closed: true,
			});
			const fullClass = await f.addClass({
				displayName: "Full Closed Promoted",
				capacity: 1,
			});
			await f.fillClassCapacity(fullClass, 1);

			const promoted = await f.createPromotedReg(fullClass);
			expect(promoted.registration.state).toBe("available_for_registration");

			const { started, intent } = await f.startAndGetIntent([
				f.makeLine(fullClass, {
					classRegistrationId: promoted.registration.id,
				}),
			]);
			expect(started.checkoutUrl).toContain("/checkouts/");

			const orderGid = "gid://shopify/Order/9301";
			expect(
				await f.deliverPaidOrder({
					intent,
					orderGid,
					webhookId: "wh-pg-promo-1",
				}),
			).toBe("processed");

			const confirmed = await f.registrationService.findById(
				f.organization.id,
				promoted.registration.id,
			);
			expect(confirmed?.id).toBe(promoted.registration.id);
			expect(confirmed?.state).toBe("registered");
			expect(confirmed?.shopifyOrderGid).toBe(orderGid);

			await f.deliverPaidOrder({
				intent,
				orderGid,
				webhookId: "wh-pg-promo-retry-2",
			});

			const transitions = await f.registrationService.listTransitions(
				f.organization.id,
				promoted.registration.id,
			);
			const confirmTransitions = transitions.filter(
				(t) =>
					t.fromState === "available_for_registration" &&
					t.toState === "registered",
			);
			expect(confirmTransitions).toHaveLength(1);
			expect(await f.registeredCount(fullClass.id)).toBe(2);
		},
	);

	integrationTest(
		"4. Collaborative draft checkout + verified payment transitions draft -> registered in place once on retry",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const collab = await f.addClass({
				displayName: "Collaborative Chamber",
				capacity: 5,
				collaborative: true,
			});
			const draft = await f.createDraftReg(collab);
			const { intent } = await f.startAndGetIntent([
				f.makeLine(collab, { classRegistrationId: draft.registration.id }),
			]);

			const orderGid = "gid://shopify/Order/9401";
			expect(
				await f.deliverPaidOrder({
					intent,
					orderGid,
					webhookId: "wh-pg-draft-1",
				}),
			).toBe("processed");

			const confirmed = await f.registrationService.findById(
				f.organization.id,
				draft.registration.id,
			);
			expect(confirmed?.id).toBe(draft.registration.id);
			expect(confirmed?.state).toBe("registered");
			expect(confirmed?.shopifyOrderGid).toBe(orderGid);

			await f.deliverPaidOrder({
				intent,
				orderGid,
				webhookId: "wh-pg-draft-retry-2",
			});

			const transitions = await f.registrationService.listTransitions(
				f.organization.id,
				draft.registration.id,
			);
			expect(transitions.map((t) => `${t.fromState}->${t.toState}`)).toEqual([
				"null->draft",
				"draft->registered",
			]);
			expect(
				await f.registrationService.listByClass(f.organization.id, collab.id),
			).toHaveLength(1);
		},
	);

	integrationTest(
		"5a. Whole-order staff review: paid 2-line order with line 2 mismatch routes to needs_review with zero confirmations",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const c1 = await f.addClass({
				displayName: "Review Line 1",
				capacity: 4,
				price: "50.00",
			});
			const c2 = await f.addClass({
				displayName: "Review Line 2",
				capacity: 4,
				price: "60.00",
			});
			const { intent } = await f.startAndGetIntent([
				f.makeLine(c1),
				f.makeLine(c2),
			]);

			const orderGid = "gid://shopify/Order/9501";
			await f.deliverPaidOrder({
				intent,
				orderGid,
				webhookId: "wh-pg-mismatch-1",
				lineOverrides: {
					1: {
						variantGid: "gid://shopify/ProductVariant/999999",
						paidAmount: "10.00",
					},
				},
			});

			const decisions = (await sql.unsafe(
				`SELECT status FROM ${f.schema}.membership_validation_decisions
				 WHERE organization_id = $1 AND shopify_order_gid = $2`,
				[f.organization.id, orderGid],
			)) as Array<{ status: string }>;
			expect(decisions).toEqual([{ status: "needs_review" }]);

			const intents = (await sql.unsafe(
				`SELECT status FROM ${f.schema}.checkout_intents WHERE id = $1`,
				[intent.id],
			)) as Array<{ status: string }>;
			expect(intents).toEqual([{ status: "needs_review" }]);

			const projections = (await sql.unsafe(
				`SELECT shopify_order_gid, fully_paid_at
				 FROM ${f.schema}.shopify_order_projections
				 WHERE organization_id = $1 AND shopify_order_gid = $2`,
				[f.organization.id, orderGid],
			)) as Array<{ shopify_order_gid: string; fully_paid_at: unknown }>;
			expect(projections).toHaveLength(1);
			expect(projections[0]?.fully_paid_at).toBeTruthy();

			const confirmedRows = (await sql.unsafe(
				`SELECT id FROM ${f.schema}.class_registrations
				 WHERE organization_id = $1 AND state = 'registered'`,
				[f.organization.id],
			)) as Array<{ id: string }>;
			expect(confirmedRows).toHaveLength(0);
			expect(await f.registeredCount(c1.id)).toBe(0);
			expect(await f.registeredCount(c2.id)).toBe(0);
		},
	);

	integrationTest(
		"5b. Delayed payment for discarded Draft routes whole order to needs_review (upstream_invalid) without reviving Draft",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const draftCls = await f.addClass({
				displayName: "Delayed Discarded Draft",
				capacity: 3,
				collaborative: true,
			});
			const draft = await f.createDraftReg(draftCls);
			const { intent } = await f.startAndGetIntent([
				f.makeLine(draftCls, { classRegistrationId: draft.registration.id }),
			]);

			const [timing] = (await sql.unsafe(
				`UPDATE ${f.schema}.checkout_intents
				 SET expires_at = NOW() - INTERVAL '2 minutes',
				     status = 'superseded'
				 WHERE id = $1
				 RETURNING to_char(
					(NOW() - INTERVAL '3 minutes') AT TIME ZONE 'UTC',
					'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'
				 ) AS paid_iso`,
				[intent.id],
			)) as Array<{ paid_iso: string }>;
			if (!timing?.paid_iso) throw new Error("Expected paid_iso timestamp.");

			await sql.unsafe(
				`UPDATE ${f.schema}.class_checkout_executions
				 SET state = 'rejected',
				     result_code = 'abandoned_cart_cleared',
				     updated_at = clock_timestamp()
				 WHERE organization_id = $1 AND intent_id = $2`,
				[f.organization.id, intent.id],
			);

			await f.registrationService.discardDraft({
				organizationId: f.organization.id,
				registrationId: draft.registration.id,
				actor: f.adminActor,
				reason: "Admin cleanup before delayed webhook",
			});

			const orderGid = "gid://shopify/Order/9502";
			await f.deliverPaidOrder({
				intent,
				orderGid,
				webhookId: "wh-pg-late-draft-1",
				fullyPaidAtIso: timing.paid_iso,
			});

			const decisions = (await sql.unsafe(
				`SELECT status, reason_code
				 FROM ${f.schema}.membership_validation_decisions
				 WHERE organization_id = $1 AND shopify_order_gid = $2`,
				[f.organization.id, orderGid],
			)) as Array<{ status: string; reason_code: string | null }>;
			// Abandoned cart was cleared/superseded (execution rejected) before discardDraft,
			// so applyClassExecutionGuardTx routes the delayed webhook to needs_review / upstream_invalid.
			expect(decisions).toEqual([
				{ status: "needs_review", reason_code: "upstream_invalid" },
			]);

			const intents = (await sql.unsafe(
				`SELECT status FROM ${f.schema}.checkout_intents WHERE id = $1`,
				[intent.id],
			)) as Array<{ status: string }>;
			expect(intents).toEqual([{ status: "needs_review" }]);

			const afterDraft = await f.registrationService.findById(
				f.organization.id,
				draft.registration.id,
			);
			expect(afterDraft?.state).toBe("discarded");

			const projections = (await sql.unsafe(
				`SELECT shopify_order_gid
				 FROM ${f.schema}.shopify_order_projections
				 WHERE organization_id = $1 AND shopify_order_gid = $2`,
				[f.organization.id, orderGid],
			)) as Array<{ shopify_order_gid: string }>;
			expect(projections).toHaveLength(1);
			expect(await f.registeredCount(draftCls.id)).toBe(0);
		},
	);
});
