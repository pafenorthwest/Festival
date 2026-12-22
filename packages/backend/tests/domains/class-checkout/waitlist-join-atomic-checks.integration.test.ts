import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "bun";
import { PostgresWaitlistRepository } from "../../../src/waitlist/index.js";
import { currentPostgresFixture } from "../../postgres-test-fixture.js";
import { createPhase2PostgresFixture } from "./phase2-postgres-checkout-payment-fixture.js";

const currentSchema = currentPostgresFixture("waitlist_join_atomic");
const integrationTest = process.env.POSTGRES_INTEGRATION_URL ? test : test.skip;

type WaitlistStatus = "confirmed" | "waitlisted" | "cancelled" | "revoked";

async function seedEntitlement(params: {
	schema: string;
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	parentCustomerId: string;
	childId: string;
	status: WaitlistStatus;
}): Promise<void> {
	const intentId = `ci-${randomUUID()}`;
	await sql.unsafe(
		`INSERT INTO ${params.schema}.checkout_intents (
			id, correlation_id, organization_id, customer_id, session_id,
			idempotency_key, intent_type, festival_class_id, child_id,
			shopify_product_gid, shopify_variant_gid, amount, currency_code,
			status, expires_at
		) VALUES (
			$1, $2, $3, $4, 'sess-test', $5, 'class_entry', $6, $7,
			'gid://shopify/Product/1', 'gid://shopify/Variant/1', '25.00', 'USD',
			'approved', NOW() + INTERVAL '1 hour'
		)`,
		[
			intentId,
			`corr-${randomUUID()}`,
			params.organizationId,
			params.parentCustomerId,
			`idem-${randomUUID()}`,
			params.festivalClassId,
			params.childId,
		],
	);
	await sql.unsafe(
		`INSERT INTO ${params.schema}.class_entitlements (
			id, organization_id, festival_id, festival_class_id,
			parent_customer_id, child_id, checkout_intent_id,
			shopify_order_gid, shopify_order_line_gid,
			paid_amount_cents, paid_currency_code, status
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, $9, 2500, 'USD', $10
		)`,
		[
			`ent-${randomUUID()}`,
			params.organizationId,
			params.festivalId,
			params.festivalClassId,
			params.parentCustomerId,
			params.childId,
			intentId,
			`gid://shopify/Order/${randomUUID()}`,
			`gid://shopify/LineItem/${randomUUID()}`,
			params.status,
		],
	);
}

async function seedOtherChild(params: {
	schema: string;
	organizationId: string;
	parentCustomerId: string;
}): Promise<string> {
	const childId = `child-${randomUUID()}`;
	await sql.unsafe(
		`INSERT INTO ${params.schema}.festival_children (
			id, organization_id, parent_customer_id, display_name, created_at
		) VALUES ($1, $2, $3, $4, NOW())`,
		[
			childId,
			params.organizationId,
			params.parentCustomerId,
			`Other Performer ${childId.slice(-6)}`,
		],
	);
	return childId;
}

async function createTargetSelection(
	f: Awaited<ReturnType<typeof createPhase2PostgresFixture>>,
	cls: Awaited<ReturnType<typeof f.addClass>>,
) {
	const { registration } = await f.createDraftReg(cls);
	await f.registrationService.discardDraft({
		organizationId: registration.organizationId,
		registrationId: registration.id,
		actor: f.parentActor,
	});
	return registration;
}

describe("PostgresWaitlistRepository.createOrReactivateEntry atomic checks", () => {
	integrationTest(
		"rejects active confirmed and waitlisted entitlements with 409 already_enrolled even when an active waitlist row exists",
		async () => {
			for (const status of ["confirmed", "waitlisted"] as const) {
				const f = await createPhase2PostgresFixture({
					schema: await currentSchema(),
				});
				const cls = await f.addClass({
					displayName: `Enrolled ${status}`,
					capacity: 1,
					collaborative: true,
				});
				const registration = await createTargetSelection(f, cls);
				const otherChildId = await seedOtherChild({
					schema: f.schema,
					organizationId: registration.organizationId,
					parentCustomerId: registration.parentCustomerId,
				});
				await seedEntitlement({
					schema: f.schema,
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: otherChildId,
					status: "confirmed",
				});
				const repo = new PostgresWaitlistRepository(f.schema);
				const waitlistInput = {
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: registration.childId,
				};
				const created = await repo.createOrReactivateEntry(waitlistInput);
				expect(created.alreadyJoined).toBe(false);

				await seedEntitlement({
					schema: f.schema,
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: registration.childId,
					status,
				});

				await expect(
					repo.createOrReactivateEntry(waitlistInput),
				).rejects.toMatchObject({
					status: 409,
					code: "already_enrolled",
				});
			}
		},
	);

	integrationTest(
		"allows joining when existing entitlements are cancelled or revoked",
		async () => {
			for (const status of ["cancelled", "revoked"] as const) {
				const f = await createPhase2PostgresFixture({
					schema: await currentSchema(),
				});
				const cls = await f.addClass({
					displayName: `Allowed ${status}`,
					capacity: 1,
					collaborative: true,
				});
				const registration = await createTargetSelection(f, cls);
				const otherChildId = await seedOtherChild({
					schema: f.schema,
					organizationId: registration.organizationId,
					parentCustomerId: registration.parentCustomerId,
				});
				await seedEntitlement({
					schema: f.schema,
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: otherChildId,
					status: "confirmed",
				});
				await seedEntitlement({
					schema: f.schema,
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: registration.childId,
					status,
				});
				const repo = new PostgresWaitlistRepository(f.schema);
				const result = await repo.createOrReactivateEntry({
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: registration.childId,
				});
				expect(result.alreadyJoined).toBe(false);
				expect(result.action).toBe("joined");
			}
		},
	);

	integrationTest(
		"rejects confirmedCount < capacity with 400 waitlist_not_open for both new insert and post-withdrawal rejoin",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const cls = await f.addClass({
				displayName: "Open Capacity Class",
				capacity: 1,
				collaborative: true,
			});
			const registration = await createTargetSelection(f, cls);
			const repo = new PostgresWaitlistRepository(f.schema);
			const waitlistInput = {
				organizationId: registration.organizationId,
				festivalId: registration.festivalId,
				festivalClassId: cls.id,
				parentCustomerId: registration.parentCustomerId,
				childId: registration.childId,
			};

			await expect(
				repo.createOrReactivateEntry(waitlistInput),
			).rejects.toMatchObject({
				status: 400,
				code: "waitlist_not_open",
			});

			const otherChildId = await seedOtherChild({
				schema: f.schema,
				organizationId: registration.organizationId,
				parentCustomerId: registration.parentCustomerId,
			});
			await seedEntitlement({
				schema: f.schema,
				organizationId: registration.organizationId,
				festivalId: registration.festivalId,
				festivalClassId: cls.id,
				parentCustomerId: registration.parentCustomerId,
				childId: otherChildId,
				status: "confirmed",
			});
			const joined = await repo.createOrReactivateEntry(waitlistInput);
			expect(joined.alreadyJoined).toBe(false);

			const withdrawn = await repo.withdrawEntry(
				registration.organizationId,
				cls.id,
				registration.childId,
				"parent",
				registration.parentCustomerId,
			);
			expect(withdrawn.alreadyWithdrawn).toBe(false);

			await sql.unsafe(
				`UPDATE ${f.schema}.class_entitlements
				 SET status = 'cancelled'
				 WHERE organization_id = $1 AND festival_class_id = $2`,
				[registration.organizationId, cls.id],
			);

			await expect(
				repo.createOrReactivateEntry(waitlistInput),
			).rejects.toMatchObject({
				status: 400,
				code: "waitlist_not_open",
			});
		},
	);

	integrationTest(
		"allows joining when confirmedCount >= capacity",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const cls = await f.addClass({
				displayName: "Full Class",
				capacity: 1,
				collaborative: true,
			});
			const registration = await createTargetSelection(f, cls);
			for (let i = 0; i < 2; i += 1) {
				const otherChildId = await seedOtherChild({
					schema: f.schema,
					organizationId: registration.organizationId,
					parentCustomerId: registration.parentCustomerId,
				});
				await seedEntitlement({
					schema: f.schema,
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: otherChildId,
					status: "confirmed",
				});
			}
			const repo = new PostgresWaitlistRepository(f.schema);
			const result = await repo.createOrReactivateEntry({
				organizationId: registration.organizationId,
				festivalId: registration.festivalId,
				festivalClassId: cls.id,
				parentCustomerId: registration.parentCustomerId,
				childId: registration.childId,
			});
			expect(result.alreadyJoined).toBe(false);
			expect(result.action).toBe("joined");
		},
	);

	integrationTest(
		"throws 404 class_not_found when class configuration row is missing",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const cls = await f.addClass({
				displayName: "Missing Class Fixture",
				capacity: 1,
				collaborative: true,
			});
			const registration = await createTargetSelection(f, cls);
			const repo = new PostgresWaitlistRepository(f.schema);
			await expect(
				repo.createOrReactivateEntry({
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: `missing-${randomUUID()}`,
					parentCustomerId: registration.parentCustomerId,
					childId: registration.childId,
				}),
			).rejects.toMatchObject({
				status: 404,
				code: "class_not_found",
			});
		},
	);

	integrationTest(
		"acquires class-capacity advisory lock before running checks",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const cls = await f.addClass({
				displayName: "Lock Order Class",
				capacity: 1,
				collaborative: true,
			});
			const registration = await createTargetSelection(f, cls);
			const otherChildId = await seedOtherChild({
				schema: f.schema,
				organizationId: registration.organizationId,
				parentCustomerId: registration.parentCustomerId,
			});
			await seedEntitlement({
				schema: f.schema,
				organizationId: registration.organizationId,
				festivalId: registration.festivalId,
				festivalClassId: cls.id,
				parentCustomerId: registration.parentCustomerId,
				childId: otherChildId,
				status: "confirmed",
			});

			const repo = new PostgresWaitlistRepository(f.schema);
			const blocker = await sql.reserve();
			let pending: ReturnType<typeof repo.createOrReactivateEntry> | undefined;
			try {
				await blocker.unsafe("BEGIN");
				const [{ pid }] = (await blocker.unsafe(
					`SELECT pg_backend_pid() AS pid,
					        pg_advisory_xact_lock(hashtextextended($1, 0))`,
					[`${f.schema}:class-capacity-cutoff`],
				)) as Array<{ pid: number }>;
				pending = repo.createOrReactivateEntry({
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: registration.childId,
				});
				void pending.catch(() => undefined);
				let waiting = false;
				const deadline = Date.now() + 2_000;
				do {
					const rows = await sql.unsafe(
						"SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))",
						[pid],
					);
					waiting = rows.length > 0;
					if (!waiting) await Bun.sleep(5);
				} while (!waiting && Date.now() < deadline);
				expect(waiting).toBe(true);
				await blocker.unsafe("COMMIT");
			} finally {
				try {
					await blocker.unsafe("ROLLBACK");
				} finally {
					blocker.release();
					await pending?.catch(() => undefined);
				}
			}
			const result = await pending;
			expect(result?.alreadyJoined).toBe(false);
		},
	);
});
