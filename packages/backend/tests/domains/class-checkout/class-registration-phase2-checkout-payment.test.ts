import { describe, expect, it } from "bun:test";
import { createPhase2Fixture } from "./phase2-checkout-payment-fixture.js";

describe("Phase 2: Class registration checkout & payment integration", () => {
	describe("1. Mixed cart (ordinary + promoted available_for_registration)", () => {
		it("promoted line bypasses full class capacity while ordinary line enforces capacity", async () => {
			const f = await createPhase2Fixture();
			const fullClass = await f.addClass({
				displayName: "Promoted Full",
				capacity: 1,
			});
			const openClass = await f.addClass({
				displayName: "Ordinary Open",
				capacity: 2,
			});
			await f.fillClassCapacity(fullClass, 1);
			await f.fillClassCapacity(openClass, 1);

			const promoted = await f.createPromotedReg(fullClass);
			const mixed = await f.startCheckout([
				f.makeLine(fullClass, {
					classRegistrationId: promoted.registration.id,
				}),
				f.makeLine(openClass),
			]);
			expect(mixed.checkoutUrl).toContain("/checkouts/");

			// Ordinary line at capacity still blocks mixed cart
			const f2 = await createPhase2Fixture();
			const fullPromoted = await f2.addClass({
				displayName: "Promoted Full 2",
				capacity: 1,
			});
			const fullOrdinary = await f2.addClass({
				displayName: "Ordinary Full",
				capacity: 1,
			});
			await f2.fillClassCapacity(fullPromoted, 1);
			await f2.fillClassCapacity(fullOrdinary, 1);
			const offer2 = await f2.createPromotedReg(fullPromoted);

			await expect(
				f2.startCheckout([
					f2.makeLine(fullPromoted, {
						classRegistrationId: offer2.registration.id,
					}),
					f2.makeLine(fullOrdinary),
				]),
			).rejects.toMatchObject({ code: "sold_out" });
		});

		it("enforces same-cart prerequisite for promoted line (fails when missing, succeeds when ordinary line satisfies it)", async () => {
			const f = await createPhase2Fixture();
			const dependentSubtype = await f.addSubtype({
				displayName: "Advanced Concerto",
				normalizedName: "advanced-concerto",
				requiredSubtypeId: f.subtype.id,
			});
			const prereq = await f.addClass({
				displayName: "Prerequisite",
				capacity: 5,
			});
			const target = await f.addClass({
				displayName: "Promoted Target",
				capacity: 1,
				classSubtypeId: dependentSubtype.id,
			});
			await f.fillClassCapacity(target, 1);
			const promoted = await f.createPromotedReg(target);

			await expect(
				f.startCheckout([
					f.makeLine(target, { classRegistrationId: promoted.registration.id }),
				]),
			).rejects.toThrow(/Missing prerequisite/i);

			const result = await f.startCheckout([
				f.makeLine(prereq),
				f.makeLine(target, { classRegistrationId: promoted.registration.id }),
			]);
			expect(result.checkoutUrl).toContain("/checkouts/");
		});
	});

	describe("2. Closing boundary for promoted vs mixed cart", () => {
		it("allows promoted-only checkout after general closing and blocks mixed cart with registration_closed", async () => {
			const f = await createPhase2Fixture({
				now: new Date("2026-06-20T12:00:00.000Z"),
				registrationOpensAt: "2026-05-01T00:00:00.000Z",
				registrationClosesAt: "2026-06-15T00:00:00.000Z",
			});
			const promotedClass = await f.addClass({
				displayName: "Post-Close Promoted",
				capacity: 1,
			});
			const ordinaryClass = await f.addClass({
				displayName: "Post-Close Ordinary",
				capacity: 5,
			});
			await f.fillClassCapacity(promotedClass, 1);
			const promoted = await f.createPromotedReg(promotedClass);

			await expect(
				f.startCheckout([
					f.makeLine(promotedClass, {
						classRegistrationId: promoted.registration.id,
					}),
					f.makeLine(ordinaryClass),
				]),
			).rejects.toMatchObject({ code: "registration_closed" });

			const promotedOnly = await f.startCheckout([
				f.makeLine(promotedClass, {
					classRegistrationId: promoted.registration.id,
				}),
			]);
			expect(promotedOnly.checkoutUrl).toContain("/checkouts/");
		});
	});

	describe("3. Pre-closing checkout paid after closing & webhook retry idempotency", () => {
		it("completes verified payment after general closing within intent deadline and confirms exactly once on webhook retry", async () => {
			const f = await createPhase2Fixture({
				now: new Date("2026-06-15T17:45:00.000Z"),
				registrationOpensAt: "2026-05-01T00:00:00.000Z",
				registrationClosesAt: "2026-06-15T18:00:00.000Z",
			});
			const cls = await f.addClass({
				displayName: "Closing Boundary Solo",
				capacity: 5,
			});
			const { intent } = await f.startAndGetIntent([f.makeLine(cls)]);

			// Advance past general closing, still within intent expiry
			f.setNow(new Date("2026-06-15T18:05:00.000Z"));
			const orderGid = "gid://shopify/Order/3001";
			expect(
				await f.deliverPaidOrder({
					intent,
					orderGid,
					webhookId: "wh-closing-1",
					fullyPaidAtIso: "2026-06-15T18:04:00.000Z",
				}),
			).toBe("processed");

			const secondClass = await f.addClass({
				displayName: "Post-Close Ordinary 2",
				capacity: 5,
			});
			await expect(
				f.startCheckout([f.makeLine(secondClass)]),
			).rejects.toMatchObject({ code: "registration_closed" });

			const regs = await f.registrationService.listByClass(
				f.organization.id,
				cls.id,
			);
			expect(regs).toHaveLength(1);
			expect(regs[0]?.state).toBe("registered");
			expect(regs[0]?.shopifyOrderGid).toBe(orderGid);
			const regId = regs[0]?.id ?? "";
			expect(
				await f.registrationService.listTransitions(f.organization.id, regId),
			).toHaveLength(1);

			// Retried payment webhook confirms exactly once
			await f.deliverPaidOrder({
				intent,
				orderGid,
				webhookId: "wh-closing-retry-2",
				fullyPaidAtIso: "2026-06-15T18:04:00.000Z",
			});
			expect(
				await f.registrationService.listByClass(f.organization.id, cls.id),
			).toHaveLength(1);
			expect(
				await f.registrationService.listTransitions(f.organization.id, regId),
			).toHaveLength(1);
		});
	});

	describe("4. Collaborative draft registration carried through checkout and payment", () => {
		it("transitions draft -> registered in place preserving registration.id and confirms once on retry", async () => {
			const f = await createPhase2Fixture();
			const collab = await f.addClass({
				displayName: "Collaborative Chamber",
				capacity: 5,
				collaborative: true,
			});
			const draft = await f.createDraftReg(collab);
			const { intent } = await f.startAndGetIntent([
				f.makeLine(collab, { classRegistrationId: draft.registration.id }),
			]);

			const orderGid = "gid://shopify/Order/4001";
			await f.deliverPaidOrder({ intent, orderGid, webhookId: "wh-draft-1" });

			const confirmed = await f.registrationService.findById(
				f.organization.id,
				draft.registration.id,
			);
			expect(confirmed?.id).toBe(draft.registration.id);
			expect(confirmed?.state).toBe("registered");
			expect(confirmed?.shopifyOrderGid).toBe(orderGid);
			expect(
				await f.registrationService.listByClass(f.organization.id, collab.id),
			).toHaveLength(1);

			await f.deliverPaidOrder({
				intent,
				orderGid,
				webhookId: "wh-draft-retry-2",
			});
			const transitions = await f.registrationService.listTransitions(
				f.organization.id,
				draft.registration.id,
			);
			expect(transitions.map((t) => `${t.fromState}->${t.toState}`)).toEqual([
				"null->draft",
				"draft->registered",
			]);
		});
	});

	describe("5. Stale cart cannot purchase waitlist, discarded, or withdrawn registration IDs", () => {
		it("rejects checkout for waitlist, discarded, and withdrawn registration IDs without reviving terminal records", async () => {
			const f = await createPhase2Fixture();
			const clsWl = await f.addClass({
				displayName: "Waitlist Block",
				capacity: 5,
			});
			const clsDisc = await f.addClass({
				displayName: "Discarded Draft",
				capacity: 5,
				collaborative: true,
			});
			const clsWith = await f.addClass({
				displayName: "Withdrawn Class",
				capacity: 5,
			});

			const wl = await f.createWaitlistReg(clsWl);
			const draft = await f.createDraftReg(clsDisc);
			await f.registrationService.discardDraft({
				organizationId: f.organization.id,
				registrationId: draft.registration.id,
				actor: f.parentActor,
			});
			const withdrawn = await f.createWaitlistReg(clsWith);
			await f.registrationService.withdraw({
				organizationId: f.organization.id,
				registrationId: withdrawn.registration.id,
				actor: f.parentActor,
			});

			await expect(
				f.startCheckout([
					f.makeLine(clsWl, { classRegistrationId: wl.registration.id }),
				]),
			).rejects.toMatchObject({ status: 409 });
			await expect(
				f.startCheckout([
					f.makeLine(clsDisc, { classRegistrationId: draft.registration.id }),
				]),
			).rejects.toMatchObject({ status: 409 });
			await expect(
				f.startCheckout([
					f.makeLine(clsWith, {
						classRegistrationId: withdrawn.registration.id,
					}),
				]),
			).rejects.toMatchObject({ status: 409 });

			expect(
				(
					await f.registrationService.findById(
						f.organization.id,
						draft.registration.id,
					)
				)?.state,
			).toBe("discarded");
			expect(
				(
					await f.registrationService.findById(
						f.organization.id,
						withdrawn.registration.id,
					)
				)?.state,
			).toBe("withdrawn");
		});
	});

	describe("6. Race outcomes & lock serialization", () => {
		it("Draft class correction wins before checkout -> stale cart rejected (registration_class_changed), refreshed cart succeeds", async () => {
			const f = await createPhase2Fixture();
			const oldClass = await f.addClass({
				displayName: "Original Draft Class",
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
				f.startCheckout([
					f.makeLine(oldClass, { classRegistrationId: draft.registration.id }),
				]),
			).rejects.toMatchObject({
				status: 409,
				code: "registration_class_changed",
			});

			const { intent } = await f.startAndGetIntent([
				f.makeLine(newClass, { classRegistrationId: draft.registration.id }),
			]);
			expect(intent.lines?.[0]?.festivalClassId).toBe(newClass.id);
			expect(intent.lines?.[0]?.amount).toBe("65.00");
		});

		it("Checkout wins -> Draft class correction, waitlist submission, discard, unpaid withdrawal, and offer reversal are all blocked (409)", async () => {
			const f = await createPhase2Fixture();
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
				f.makeLine(promoCls, { classRegistrationId: promoted.registration.id }),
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
		});
	});

	describe("7. Whole-order staff review (needs_review)", () => {
		it("routes paid 2-line order with mismatched line 2 variant/price to needs_review (not rejected) with zero confirmations and zero capacity changes", async () => {
			const f = await createPhase2Fixture();
			const c1 = await f.addClass({
				displayName: "Review 1",
				capacity: 4,
				price: "50.00",
			});
			const c2 = await f.addClass({
				displayName: "Review 2",
				capacity: 4,
				price: "60.00",
			});
			const { intent } = await f.startAndGetIntent([
				f.makeLine(c1),
				f.makeLine(c2),
			]);

			const orderGid = "gid://shopify/Order/7001";
			await f.deliverPaidOrder({
				intent,
				orderGid,
				webhookId: "wh-mismatch-1",
				lineOverrides: {
					1: {
						variantGid: "gid://shopify/ProductVariant/999999",
						paidAmount: "10.00",
					},
				},
			});

			expect((await f.getDecision(orderGid))?.status).toBe("needs_review");
			const projections = await f.commerce.listOrderProjectionsByGids(
				f.organization.id,
				[orderGid],
			);
			expect(projections).toHaveLength(1);
			expect(projections[0]?.fullyPaidAtIso).toBeTruthy();
			expect(
				await f.commerce.listClassEntitlements({
					organizationId: f.organization.id,
				}),
			).toHaveLength(0);
			expect(await f.registeredCount(c1.id)).toBe(0);
			expect(await f.registeredCount(c2.id)).toBe(0);
		});

		it("routes late/delayed payment for a discarded draft or withdrawn registration to needs_review without confirming or changing capacity", async () => {
			const f = await createPhase2Fixture();
			const draftCls = await f.addClass({
				displayName: "Delayed Draft",
				capacity: 3,
				collaborative: true,
			});

			const draft = await f.createDraftReg(draftCls);
			const { intent: draftIntent } = await f.startAndGetIntent([
				f.makeLine(draftCls, { classRegistrationId: draft.registration.id }),
			]);
			const draftPaidBeforeExpiryIso = new Date(
				Date.parse(draftIntent.expiresAtIso) - 60_000,
			).toISOString();
			// Expire and explicitly clear abandoned cart so draft is unblocked, then discard before delayed webhook arrives
			f.setNow(new Date(Date.parse(draftIntent.expiresAtIso) + 60_000));
			const draftExecution = await f.checkout.classExecutions.get(
				f.organization.id,
				draftIntent.id,
			);
			expect(draftExecution).toBeTruthy();
			if (!draftExecution) {
				throw new Error("Expected draft execution.");
			}
			expect(
				await f.checkout.classExecutions.clearAbandonedCart({
					organizationId: f.organization.id,
					recoveryReference: draftExecution.recoveryReference,
					expectedGeneration: draftExecution.generation,
					actorId: f.adminActor.actorId,
				}),
			).toBeTruthy();
			await f.registrationService.discardDraft({
				organizationId: f.organization.id,
				registrationId: draft.registration.id,
				actor: f.adminActor,
				reason: "Admin cleanup before delayed payment",
			});

			const draftOrderGid = "gid://shopify/Order/7002";
			await f.deliverPaidOrder({
				intent: draftIntent,
				orderGid: draftOrderGid,
				webhookId: "wh-late-draft-1",
				fullyPaidAtIso: draftPaidBeforeExpiryIso,
			});
			expect((await f.getDecision(draftOrderGid))?.status).toBe("needs_review");
			expect(
				(
					await f.registrationService.findById(
						f.organization.id,
						draft.registration.id,
					)
				)?.state,
			).toBe("discarded");
			expect(await f.registeredCount(draftCls.id)).toBe(0);

			// Fresh fixture for withdrawn sub-case (first customer is now in recovery_required)
			const f2 = await createPhase2Fixture();
			const withCls = await f2.addClass({
				displayName: "Delayed Withdrawn",
				capacity: 3,
			});
			const promoted = await f2.createPromotedReg(withCls);
			const { intent: withIntent } = await f2.startAndGetIntent([
				f2.makeLine(withCls, { classRegistrationId: promoted.registration.id }),
			]);
			const withPaidBeforeExpiryIso = new Date(
				Date.parse(withIntent.expiresAtIso) - 60_000,
			).toISOString();
			// Expire and explicitly clear abandoned cart so promoted registration is unblocked, then withdraw before delayed webhook arrives
			f2.setNow(new Date(Date.parse(withIntent.expiresAtIso) + 60_000));
			const withExecution = await f2.checkout.classExecutions.get(
				f2.organization.id,
				withIntent.id,
			);
			expect(withExecution).toBeTruthy();
			if (!withExecution) {
				throw new Error("Expected withdrawn execution.");
			}
			expect(
				await f2.checkout.classExecutions.clearAbandonedCart({
					organizationId: f2.organization.id,
					recoveryReference: withExecution.recoveryReference,
					expectedGeneration: withExecution.generation,
					actorId: f2.adminActor.actorId,
				}),
			).toBeTruthy();
			await f2.registrationService.withdraw({
				organizationId: f2.organization.id,
				registrationId: promoted.registration.id,
				actor: f2.parentActor,
			});

			const withOrderGid = "gid://shopify/Order/7003";
			await f2.deliverPaidOrder({
				intent: withIntent,
				orderGid: withOrderGid,
				webhookId: "wh-late-withdrawn-1",
				fullyPaidAtIso: withPaidBeforeExpiryIso,
			});
			expect((await f2.getDecision(withOrderGid))?.status).toBe("needs_review");
			expect(
				(
					await f2.registrationService.findById(
						f2.organization.id,
						promoted.registration.id,
					)
				)?.state,
			).toBe("withdrawn");
			expect(await f2.registeredCount(withCls.id)).toBe(0);
		});

		it("routes paid 2-line order to needs_review (policy_mismatch) when an existing line entitlement mismatches child/class/parent/festival", async () => {
			const f = await createPhase2Fixture();
			const c1 = await f.addClass({
				displayName: "Line Conflict 1",
				capacity: 4,
				price: "50.00",
			});
			const c2 = await f.addClass({
				displayName: "Line Conflict 2",
				capacity: 4,
				price: "60.00",
			});
			const { intent } = await f.startAndGetIntent([
				f.makeLine(c1),
				f.makeLine(c2),
			]);

			const orderGid = "gid://shopify/Order/7004";
			const conflictingLineGid = "gid://shopify/LineItem/7004-1";
			const preExisting = await f.commerce.createClassEntitlement({
				organizationId: f.organization.id,
				festivalId: f.festival.id,
				festivalClassId: c2.id,
				parentCustomerId: f.customer.id,
				childId: "different-child-id",
				checkoutIntentId: "other-intent-id",
				shopifyOrderGid: "gid://shopify/Order/other-7004",
				shopifyOrderLineGid: conflictingLineGid,
				paidAmountCents: 6000,
				paidCurrencyCode: "USD",
				status: "confirmed",
			});

			expect(
				await f.deliverPaidOrder({
					intent,
					orderGid,
					webhookId: "wh-line-ent-mismatch-1",
				}),
			).toBe("processed");

			expect(await f.getDecision(orderGid)).toMatchObject({
				status: "needs_review",
				reasonCode: "policy_mismatch",
			});
			const projections = await f.commerce.listOrderProjectionsByGids(
				f.organization.id,
				[orderGid],
			);
			expect(projections).toHaveLength(1);
			expect(projections[0]?.fullyPaidAtIso).toBeTruthy();
			const entitlements = await f.commerce.listClassEntitlements({
				organizationId: f.organization.id,
			});
			expect(entitlements.map((e) => e.id)).toEqual([preExisting.id]);
			expect(await f.registeredCount(c1.id)).toBe(0);
			expect(await f.registeredCount(c2.id)).toBe(0);
		});
	});
});
