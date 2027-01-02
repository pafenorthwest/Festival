import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { sql } from "bun";
import { PostgresWaitlistRepository } from "../../../src/waitlist/index.js";
import { currentPostgresFixture } from "../../postgres-test-fixture.js";
import { createPhase2PostgresFixture } from "./phase2-postgres-checkout-payment-fixture.js";

const currentSchema = currentPostgresFixture("waitlist_join_atomic");
const integrationTest = process.env.POSTGRES_INTEGRATION_URL ? test : test.skip;

type RegistrationState =
	| "registered"
	| "waitlist"
	| "available_for_registration"
	| "withdrawn"
	| "discarded";

async function seedClassRegistration(params: {
	schema: string;
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	parentCustomerId: string;
	childId: string;
	state: RegistrationState;
}): Promise<string> {
	const registrationId = `reg-${randomUUID()}`;
	const isRegistered = params.state === "registered";
	let intentId: string | null = null;
	if (isRegistered) {
		intentId = `ci-${randomUUID()}`;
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
	}
	await sql.unsafe(
		`INSERT INTO ${params.schema}.class_registrations (
			id, organization_id, festival_id, festival_class_id,
			parent_customer_id, child_id, state, checkout_intent_id,
			shopify_order_gid, shopify_order_line_gid,
			paid_amount_cents, paid_currency_code,
			queued_at, offered_at, registered_at, withdrawn_at, discarded_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7, $8,
			$9, $10, $11, $12,
			CASE WHEN $7 IN ('waitlist', 'available_for_registration') THEN NOW() ELSE NULL END,
			CASE WHEN $7 = 'available_for_registration' THEN NOW() ELSE NULL END,
			CASE WHEN $7 = 'registered' THEN NOW() ELSE NULL END,
			CASE WHEN $7 = 'withdrawn' THEN NOW() ELSE NULL END,
			CASE WHEN $7 = 'discarded' THEN NOW() ELSE NULL END
		)`,
		[
			registrationId,
			params.organizationId,
			params.festivalId,
			params.festivalClassId,
			params.parentCustomerId,
			params.childId,
			params.state,
			intentId,
			isRegistered ? `gid://shopify/Order/${randomUUID()}` : null,
			isRegistered ? `gid://shopify/LineItem/${randomUUID()}` : null,
			isRegistered ? 2500 : null,
			isRegistered ? "USD" : null,
		],
	);
	return registrationId;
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
		"rejects registered class_registrations with 409 already_enrolled and stays idempotent for active waitlist rows",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const cls = await f.addClass({
				displayName: "Enrolled registered",
				capacity: 1,
				collaborative: true,
			});
			const registration = await createTargetSelection(f, cls);
			const otherChildId = await seedOtherChild({
				schema: f.schema,
				organizationId: registration.organizationId,
				parentCustomerId: registration.parentCustomerId,
			});
			await seedClassRegistration({
				schema: f.schema,
				organizationId: registration.organizationId,
				festivalId: registration.festivalId,
				festivalClassId: cls.id,
				parentCustomerId: registration.parentCustomerId,
				childId: otherChildId,
				state: "registered",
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

			const duplicate = await repo.createOrReactivateEntry(waitlistInput);
			expect(duplicate.alreadyJoined).toBe(true);
			expect(duplicate.action).toBe("none");

			await sql.unsafe(
				`UPDATE ${f.schema}.class_registrations
				 SET state = 'registered', registered_at = NOW()
				 WHERE organization_id = $1 AND id = $2`,
				[registration.organizationId, created.entry.id],
			);

			await expect(
				repo.createOrReactivateEntry(waitlistInput),
			).rejects.toMatchObject({
				status: 409,
				code: "already_enrolled",
			});
		},
	);

	integrationTest(
		"allows joining when existing class_registrations are withdrawn or discarded",
		async () => {
			for (const state of ["withdrawn", "discarded"] as const) {
				const f = await createPhase2PostgresFixture({
					schema: await currentSchema(),
				});
				const cls = await f.addClass({
					displayName: `Allowed ${state}`,
					capacity: 1,
					collaborative: true,
				});
				const registration = await createTargetSelection(f, cls);
				const otherChildId = await seedOtherChild({
					schema: f.schema,
					organizationId: registration.organizationId,
					parentCustomerId: registration.parentCustomerId,
				});
				await seedClassRegistration({
					schema: f.schema,
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: otherChildId,
					state: "registered",
				});
				await seedClassRegistration({
					schema: f.schema,
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: registration.childId,
					state,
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
			await seedClassRegistration({
				schema: f.schema,
				organizationId: registration.organizationId,
				festivalId: registration.festivalId,
				festivalClassId: cls.id,
				parentCustomerId: registration.parentCustomerId,
				childId: otherChildId,
				state: "registered",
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
				`UPDATE ${f.schema}.class_registrations
				 SET state = 'withdrawn', withdrawn_at = NOW()
				 WHERE organization_id = $1 AND festival_class_id = $2 AND state = 'registered'`,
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
				await seedClassRegistration({
					schema: f.schema,
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: otherChildId,
					state: "registered",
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
		"does not block on class-capacity advisory lock during waitlist join",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const cls = await f.addClass({
				displayName: "Lock Scope Class",
				capacity: 1,
				collaborative: true,
			});
			const registration = await createTargetSelection(f, cls);
			const otherChildId = await seedOtherChild({
				schema: f.schema,
				organizationId: registration.organizationId,
				parentCustomerId: registration.parentCustomerId,
			});
			await seedClassRegistration({
				schema: f.schema,
				organizationId: registration.organizationId,
				festivalId: registration.festivalId,
				festivalClassId: cls.id,
				parentCustomerId: registration.parentCustomerId,
				childId: otherChildId,
				state: "registered",
			});

			const repo = new PostgresWaitlistRepository(f.schema);
			const blocker = await sql.reserve();
			try {
				await blocker.unsafe("BEGIN");
				await blocker.unsafe(
					`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
					[`${f.schema}:class-capacity-cutoff`],
				);
				const result = await repo.createOrReactivateEntry({
					organizationId: registration.organizationId,
					festivalId: registration.festivalId,
					festivalClassId: cls.id,
					parentCustomerId: registration.parentCustomerId,
					childId: registration.childId,
				});
				expect(result.alreadyJoined).toBe(false);
				await blocker.unsafe("COMMIT");
			} finally {
				try {
					await blocker.unsafe("ROLLBACK");
				} finally {
					blocker.release();
				}
			}
		},
	);

	integrationTest(
		"takes FOR SHARE lock on class configuration before running waitlist checks",
		async () => {
			const f = await createPhase2PostgresFixture({
				schema: await currentSchema(),
			});
			const cls = await f.addClass({
				displayName: "Class Row Share Lock Class",
				capacity: 1,
				collaborative: true,
			});
			const registration = await createTargetSelection(f, cls);
			const otherChildId = await seedOtherChild({
				schema: f.schema,
				organizationId: registration.organizationId,
				parentCustomerId: registration.parentCustomerId,
			});
			await seedClassRegistration({
				schema: f.schema,
				organizationId: registration.organizationId,
				festivalId: registration.festivalId,
				festivalClassId: cls.id,
				parentCustomerId: registration.parentCustomerId,
				childId: otherChildId,
				state: "registered",
			});

			const repo = new PostgresWaitlistRepository(f.schema);
			const blocker = await sql.reserve();
			let pending: ReturnType<typeof repo.createOrReactivateEntry> | undefined;
			try {
				await blocker.unsafe("BEGIN");
				const [{ pid }] = (await blocker.unsafe(
					`SELECT pg_backend_pid() AS pid FROM ${f.schema}.festival_class_configurations
					 WHERE organization_id = $1 AND festival_id = $2 AND id = $3
					 FOR UPDATE`,
					[registration.organizationId, registration.festivalId, cls.id],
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
