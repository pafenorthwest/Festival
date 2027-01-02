import { expect, test } from "bun:test";
import { sql } from "bun";
import { PostgresCheckoutRepository } from "../src/checkout/postgres-checkout-repository.js";
import { countConfirmedClassEntitlements } from "../src/commerce/postgres-class-entitlement-count.js";
import { PostgresOrganizationRepository } from "../src/repo/postgres-organization-repository.js";
import {
	currentPostgresFixture,
	resetPostgresFixture,
} from "./postgres-test-fixture.js";

const currentSchema = currentPostgresFixture("class_capacity_cutoff");
const postgresTest = process.env.POSTGRES_INTEGRATION_URL ? test : test.skip;
type Runner = { unsafe(query: string, values?: unknown[]): Promise<unknown> };

async function fixture() {
	const schema = await currentSchema();
	try {
		await sql.unsafe(`
		INSERT INTO ${schema}.organizations (id, name, slug) VALUES ('org', 'Organization', 'org');
		INSERT INTO ${schema}.organization_divisions (id, organization_id, display_name, normalized_name, display_order) VALUES ('division', 'org', 'Piano', 'piano', 0);
		INSERT INTO ${schema}.registration_catalog_values (id, organization_id, kind, display_name, normalized_name, display_order) VALUES ('subtype', 'org', 'class_subtype', 'Solo', 'solo', 0);
		INSERT INTO ${schema}.festivals (id, organization_id, code, short_name, is_primary, name, start_date, end_date) VALUES ('festival', 'org', 'FEST', 'fest', TRUE, 'Festival', '2027-01-01', '2027-01-02');
		INSERT INTO ${schema}.festival_customers (id, organization_id, shopify_customer_gid, created_at, updated_at) VALUES ('parent', 'org', 'gid://shopify/Customer/1', NOW(), NOW());
		INSERT INTO ${schema}.festival_children (id, organization_id, parent_customer_id, display_name, created_at) VALUES ('child', 'org', 'parent', 'Child', NOW());
		INSERT INTO ${schema}.festival_class_configurations (id, organization_id, festival_id, display_name, class_subtype_id, division_id, minimum_age, maximum_age, price, maximum_performance_pieces, performance_minutes, capacity, shopify_product_gid, shopify_variant_gid)
		VALUES ('class-a', 'org', 'festival', 'Piano A', 'subtype', 'division', 5, 18, '50.00', 2, 10, 1, 'product-a', 'variant-a'), ('class-b', 'org', 'festival', 'Piano B', 'subtype', 'division', 5, 18, '50.00', 2, 10, 1, 'product-b', 'variant-b');
	`);
		const repository = new PostgresCheckoutRepository(schema);
		const expiresAtIso = new Date(Date.now() + 3_600_000).toISOString();
		const intent = async (id: string, classes = ["class-a"]) => {
			await sql.unsafe(
				`INSERT INTO ${schema}.checkout_intents (id, correlation_id, organization_id, customer_id, session_id, idempotency_key, intent_type, festival_class_id, child_id, shopify_product_gid, shopify_variant_gid, amount, currency_code, status, expires_at) VALUES ($1, $1, 'org', 'parent', $1, $1, 'class_entry', $2, 'child', 'product-a', 'variant-a', '50.00', 'USD', 'creating', $3)`,
				[id, classes[0], expiresAtIso],
			);
			// Physical insertion order deliberately differs from cart line order.
			for (const [index, classId] of [...classes.entries()].reverse()) {
				await sql.unsafe(
					`INSERT INTO ${schema}.checkout_intent_lines (id, checkout_intent_id, line_index, line_type, festival_class_id, child_id, shopify_product_gid, shopify_variant_gid, amount, currency_code) VALUES ($1, $2, $3, 'class_entry', $4, 'child', 'product-a', 'variant-a', '50.00', 'USD')`,
					[`${id}-line-${index}`, id, index, classId],
				);
			}
		};
		const attach = (id: string) =>
			repository.markIntentReady({
				intentId: id,
				organizationId: "org",
				customerId: "parent",
				sessionId: id,
				shopifyCartId: `gid://shopify/Cart/${id}`,
				integrationVersion: 1,
				expiresAtIso,
			});
		const place = async (
			runner: Runner,
			id: string,
			classId = "class-a",
			childId = "child",
		) => {
			await runner.unsafe(
				`INSERT INTO ${schema}.festival_children (id, organization_id, parent_customer_id, display_name, created_at) VALUES ($1, 'org', 'parent', $1, NOW()) ON CONFLICT DO NOTHING`,
				[childId],
			);
			await runner.unsafe(
				`INSERT INTO ${schema}.class_registrations (id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id, checkout_intent_id, shopify_order_gid, shopify_order_line_gid, paid_amount_cents, paid_currency_code, state, registered_at) VALUES ($1, 'org', 'festival', $2, 'parent', $3, $1, $1, $1, 5000, 'USD', 'registered', NOW())`,
				[id, classId, childId],
			);
		};
		const persisted = async (id: string) => {
			const rows = await sql.unsafe(
				`SELECT status, cart_reference FROM ${schema}.checkout_intents WHERE id = $1`,
				[id],
			);
			return rows[0];
		};
		return { schema, intent, attach, place, persisted };
	} catch (error) {
		await resetPostgresFixture(schema);
		throw error;
	}
}

// A database-observed lock barrier: no timing assumption about how long an
// attachment or payment takes. Return the blocked backend so a second writer
// can be checked against it too.
async function blockedBy(pid: number) {
	const deadline = Date.now() + 5_000;
	do {
		const rows = await sql.unsafe(
			"SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))",
			[pid],
		);
		if (rows[0]) return Number(rows[0].pid);
		await Bun.sleep(5);
	} while (Date.now() < deadline);
	return null;
}

postgresTest(
	"confirmed entitlement count uses the supplied transaction and class filter",
	async () => {
		const f = await fixture();
		const transaction = await sql.reserve();
		try {
			await f.intent("uncommitted");
			await f.intent("other-class", ["class-b"]);
			await f.intent("cancelled");
			await f.place(sql, "other-class", "class-b");
			await f.place(sql, "cancelled");
			await sql.unsafe(
				`UPDATE ${f.schema}.class_registrations SET state = 'withdrawn', withdrawn_at = NOW() WHERE id = 'cancelled'`,
			);
			await transaction.unsafe("BEGIN");
			await f.place(transaction, "uncommitted");
			expect(
				await countConfirmedClassEntitlements(
					transaction,
					f.schema,
					"org",
					"class-a",
				),
			).toBe(1);
			expect(
				await countConfirmedClassEntitlements(sql, f.schema, "org", "class-a"),
			).toBe(0);
			expect(
				await countConfirmedClassEntitlements(
					transaction,
					f.schema,
					"other-org",
					"class-a",
				),
			).toBe(0);
			expect(
				await countConfirmedClassEntitlements(
					transaction,
					f.schema,
					"org",
					"class-b",
				),
			).toBe(1);
		} finally {
			await transaction.unsafe("ROLLBACK");
			transaction.release();
			await resetPostgresFixture(f.schema);
		}
	},
);

for (const cutoff of ["capacity decrease", "confirmed placement"] as const) {
	postgresTest(
		`PostgreSQL attachment waits for ${cutoff} then rejects the new cart`,
		async () => {
			const f = await fixture();
			const blocker = await sql.reserve();
			let blockerInTransaction = false;
			let attachment: ReturnType<typeof f.attach> | undefined;
			try {
				await f.intent("candidate");
				await f.intent("paid");
				if (cutoff === "capacity decrease") {
					await sql.unsafe(
						`UPDATE ${f.schema}.festival_class_configurations SET capacity = 2 WHERE id = 'class-a'`,
					);
					await f.place(sql, "paid");
				}
				await blocker.unsafe("BEGIN");
				blockerInTransaction = true;
				const [{ pid }] = await blocker.unsafe(
					"SELECT pg_backend_pid() AS pid",
				);
				if (cutoff === "capacity decrease") {
					await blocker.unsafe(
						`UPDATE ${f.schema}.festival_class_configurations SET capacity = 1 WHERE id = 'class-a'`,
					);
				} else {
					await f.place(blocker, "paid");
				}
				attachment = f.attach("candidate");
				// Handle rejection immediately while the transaction is held.
				const outcome = attachment.then(
					(cart) => ({ cart, error: null }),
					(error: unknown) => ({ cart: null, error }),
				);
				const blockedPid = await blockedBy(Number(pid));
				await blocker.unsafe("COMMIT");
				blockerInTransaction = false;
				expect(blockedPid).not.toBeNull();
				expect(await outcome).toMatchObject({
					cart: null,
					error: { code: "sold_out" },
				});
				expect(await f.persisted("candidate")).toMatchObject({
					status: "creating",
					cart_reference: null,
				});
				const carts = await sql.unsafe(
					`SELECT * FROM ${f.schema}.checkout_carts`,
				);
				expect(carts).toHaveLength(0);
			} finally {
				if (blockerInTransaction) await blocker.unsafe("ROLLBACK");
				blocker.release();
				await attachment?.catch(() => undefined);
				await resetPostgresFixture(f.schema);
			}
		},
		20_000,
	);
}

for (const cutoff of ["capacity decrease", "confirmed placement"] as const) {
	postgresTest(
		`PostgreSQL ${cutoff} cannot cross admission while durable attachment is pending`,
		async () => {
			const f = await fixture();
			const blocker = await sql.reserve();
			const writer = await sql.reserve();
			let blockerInTransaction = false;
			let attachment: ReturnType<typeof f.attach> | undefined;
			let change: Promise<unknown> | undefined;
			try {
				await f.intent("candidate");
				await f.intent("paid");
				if (cutoff === "capacity decrease") {
					await sql.unsafe(
						`UPDATE ${f.schema}.festival_class_configurations SET capacity = 2 WHERE id = 'class-a'`,
					);
					await f.place(sql, "paid");
				}
				// Pause at the actual INSERT, after the capacity read but before
				// the durable cart is committed, using a test-only trigger.
				const barrier = Math.floor(Math.random() * 1_000_000_000);
				await sql.unsafe(
					`CREATE FUNCTION ${f.schema}.pause_cart_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(${barrier}); RETURN NEW; END $$; CREATE TRIGGER pause_cart_insert BEFORE INSERT ON ${f.schema}.checkout_carts FOR EACH ROW EXECUTE FUNCTION ${f.schema}.pause_cart_insert()`,
				);
				await blocker.unsafe("BEGIN");
				blockerInTransaction = true;
				await blocker.unsafe("SELECT pg_advisory_xact_lock($1)", [barrier]);
				const [{ pid }] = await blocker.unsafe(
					"SELECT pg_backend_pid() AS pid",
				);
				attachment = f.attach("candidate");
				// Observe failures while waiting at the database barrier so the
				// test runner lets finally release connections and remove schema.
				void attachment.catch(() => undefined);
				const attachingPid = await blockedBy(Number(pid));
				expect(attachingPid).not.toBeNull();
				if (cutoff === "capacity decrease") {
					change = Promise.resolve(
						writer.unsafe(
							`UPDATE ${f.schema}.festival_class_configurations SET capacity = 1 WHERE id = 'class-a'`,
						),
					);
				} else {
					change = f.place(writer, "paid");
				}
				void change.catch(() => undefined);
				const writerBlocked = await blockedBy(attachingPid as number);
				await blocker.unsafe("COMMIT");
				blockerInTransaction = false;
				expect(writerBlocked).not.toBeNull();
				const cart = await attachment;
				await change;
				expect(await f.persisted("candidate")).toMatchObject({
					status: "ready",
					cart_reference: cart.reference,
				});
			} finally {
				if (blockerInTransaction) await blocker.unsafe("ROLLBACK");
				blocker.release();
				await attachment?.catch(() => undefined);
				await change?.catch(() => undefined);
				writer.release();
				await resetPostgresFixture(f.schema);
			}
		},
		20_000,
	);
}

postgresTest(
	"PostgreSQL audited and direct capacity writers acquire admission lock before row locks",
	async () => {
		const f = await fixture();
		const blocker = await sql.reserve();
		const writer = await sql.reserve();
		let blockerInTransaction = false;
		let audited: Promise<unknown> | undefined;
		let direct: Promise<unknown> | undefined;
		try {
			await blocker.unsafe("BEGIN");
			blockerInTransaction = true;
			await blocker.unsafe(
				"SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
				[`${f.schema}:class-capacity-cutoff`],
			);
			const [{ pid }] = await blocker.unsafe("SELECT pg_backend_pid() AS pid");
			audited = new PostgresOrganizationRepository(
				f.schema,
			).updateFestivalClassConfigurationWithCapacityAudit(
				{
					organizationId: "org",
					festivalId: "festival",
					id: "class-a",
					capacity: 2,
				},
				"admin",
			);
			void audited.catch(() => undefined);
			expect(await blockedBy(Number(pid))).not.toBeNull();
			// The audited writer must still be waiting before acquiring its row
			// lock. Otherwise this lock holder recreates the advisory/row cycle.
			await blocker.unsafe("SET LOCAL lock_timeout = '1s'");
			const locked = await blocker.unsafe(
				`SELECT id FROM ${f.schema}.festival_class_configurations WHERE id = 'class-a' FOR UPDATE`,
			);
			expect(locked).toHaveLength(1);
			const [{ pid: writerPid }] = await writer.unsafe(
				"SELECT pg_backend_pid() AS pid",
			);
			direct = Promise.resolve(
				writer.unsafe(
					`UPDATE ${f.schema}.festival_class_configurations SET capacity = 3 WHERE id = 'class-a'`,
				),
			);
			void direct.catch(() => undefined);
			const deadline = Date.now() + 5_000;
			let blockers: number[] = [];
			do {
				const rows = await sql.unsafe(
					"SELECT pg_blocking_pids($1::int) AS blockers",
					[writerPid],
				);
				blockers = rows[0]?.blockers ?? [];
				if (blockers.length) break;
			} while (Date.now() < deadline);
			expect(blockers.map(Number)).toContain(Number(pid));
			await blocker.unsafe("COMMIT");
			blockerInTransaction = false;
			await Promise.all([audited, direct]);
		} finally {
			if (blockerInTransaction) await blocker.unsafe("ROLLBACK");
			blocker.release();
			await Promise.allSettled([audited, direct]);
			writer.release();
			await resetPostgresFixture(f.schema);
		}
	},
	20_000,
);

postgresTest(
	"PostgreSQL multi-class cutoff rejects the whole cart without partial attachment",
	async () => {
		const f = await fixture();
		try {
			await f.intent("mixed", ["class-a", "class-b"]);
			await f.intent("paid", ["class-b"]);
			await f.place(sql, "paid", "class-b");
			await f.intent("paid-a", ["class-a"]);
			await f.place(sql, "paid-a", "class-a");
			await expect(f.attach("mixed")).rejects.toMatchObject({
				code: "sold_out",
				details: {
					failures: [
						{ festivalClassId: "class-a" },
						{ festivalClassId: "class-b" },
					],
				},
			});
			expect(await f.persisted("mixed")).toMatchObject({
				status: "creating",
				cart_reference: null,
			});
			expect(
				await sql.unsafe(`SELECT * FROM ${f.schema}.checkout_carts`),
			).toHaveLength(0);
		} finally {
			await resetPostgresFixture(f.schema);
		}
	},
);

postgresTest(
	"PostgreSQL attachment rolls back persistence failure and allows a safe retry",
	async () => {
		const f = await fixture();
		try {
			await f.intent("candidate");
			await sql.unsafe(
				`CREATE FUNCTION ${f.schema}.reject_cart_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.cart_reference IS NOT NULL THEN RAISE EXCEPTION 'injected cart link failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_cart_link BEFORE UPDATE ON ${f.schema}.checkout_intents FOR EACH ROW EXECUTE FUNCTION ${f.schema}.reject_cart_link()`,
			);
			await expect(f.attach("candidate")).rejects.toThrow(
				"injected cart link failure",
			);
			expect(await f.persisted("candidate")).toMatchObject({
				status: "creating",
				cart_reference: null,
			});
			expect(
				await sql.unsafe(`SELECT * FROM ${f.schema}.checkout_carts`),
			).toHaveLength(0);
			await sql.unsafe(
				`DROP TRIGGER reject_cart_link ON ${f.schema}.checkout_intents`,
			);
			const cart = await f.attach("candidate");
			expect(await f.persisted("candidate")).toMatchObject({
				status: "ready",
				cart_reference: cart.reference,
			});
			expect(
				await sql.unsafe(`SELECT * FROM ${f.schema}.checkout_carts`),
			).toHaveLength(1);
		} finally {
			await resetPostgresFixture(f.schema);
		}
	},
);

postgresTest(
	"PostgreSQL soft capacity admits multiple open carts and preserves paid placements above capacity",
	async () => {
		const f = await fixture();
		try {
			await f.intent("first");
			await f.intent("second");
			const first = await f.attach("first");
			const second = await f.attach("second");
			expect(first.reference).not.toBe(second.reference);
			await f.place(sql, "first", "class-a", "child");
			await f.place(sql, "second", "class-a", "child-2");
			const rows = await sql.unsafe(
				`SELECT COUNT(*)::int AS count FROM ${f.schema}.class_registrations WHERE state = 'registered'`,
			);
			expect(rows[0]?.count).toBe(2);
			await f.intent("third");
			await expect(f.attach("third")).rejects.toMatchObject({
				code: "sold_out",
			});
			expect(await f.persisted("first")).toMatchObject({
				cart_reference: first.reference,
			});
			expect(await f.persisted("second")).toMatchObject({
				cart_reference: second.reference,
			});
		} finally {
			await resetPostgresFixture(f.schema);
		}
	},
);

postgresTest(
	"idx_class_entitlements_active_child_class rejects duplicate active rows and allows re-insert after cancel or revoke",
	async () => {
		const f = await fixture();
		const insertEntitlement = (id: string, status: string) =>
			sql.unsafe(
				`INSERT INTO ${f.schema}.class_entitlements (id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id, checkout_intent_id, shopify_order_gid, shopify_order_line_gid, paid_amount_cents, paid_currency_code, status)
				VALUES ($1, 'org', 'festival', 'class-a', 'parent', 'child', $1, $1, $1, 5000, 'USD', $2)`,
				[id, status],
			);
		const expectDuplicateActive = async (id: string, status: string) => {
			let error: unknown;
			try {
				await insertEntitlement(id, status);
			} catch (caught) {
				error = caught;
			}
			expect(error).toBeDefined();
			expect((error as { errno?: string }).errno).toBe("23505");
		};
		try {
			await f.intent("ent-confirmed-1");
			await f.intent("ent-confirmed-2");
			await f.intent("ent-waitlisted");
			await f.intent("ent-reinsert-after-cancel");
			await f.intent("ent-reinsert-after-revoke");

			await insertEntitlement("ent-confirmed-1", "confirmed");
			await expectDuplicateActive("ent-confirmed-2", "confirmed");
			await expectDuplicateActive("ent-waitlisted", "waitlisted");

			await sql.unsafe(
				`UPDATE ${f.schema}.class_entitlements SET status = 'cancelled' WHERE id = 'ent-confirmed-1'`,
			);
			await insertEntitlement("ent-reinsert-after-cancel", "confirmed");

			await sql.unsafe(
				`UPDATE ${f.schema}.class_entitlements SET status = 'revoked' WHERE id = 'ent-reinsert-after-cancel'`,
			);
			await insertEntitlement("ent-reinsert-after-revoke", "waitlisted");

			const active = await sql.unsafe(
				`SELECT id, status FROM ${f.schema}.class_entitlements WHERE status IN ('confirmed', 'waitlisted')`,
			);
			expect(active).toEqual([
				{ id: "ent-reinsert-after-revoke", status: "waitlisted" },
			]);
		} finally {
			await resetPostgresFixture(f.schema);
		}
	},
	20_000,
);

postgresTest(
	"lock_class_capacity_cutoff trigger serializes against non-orgs schema advisory lock key",
	async () => {
		const f = await fixture();
		const blocker = await sql.reserve();
		const writer = await sql.reserve();
		let blockerInTransaction = false;
		let insertPromise: Promise<unknown> | undefined;
		try {
			expect(f.schema).not.toBe("orgs");
			await f.intent("ent-lock-test");
			await blocker.unsafe("BEGIN");
			blockerInTransaction = true;
			await blocker.unsafe(
				"SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
				[`${f.schema}:class-capacity-cutoff`],
			);
			const [{ pid }] = await blocker.unsafe("SELECT pg_backend_pid() AS pid");
			insertPromise = Promise.resolve(
				writer.unsafe(
					`INSERT INTO ${f.schema}.class_entitlements (id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id, checkout_intent_id, shopify_order_gid, shopify_order_line_gid, paid_amount_cents, paid_currency_code, status)
					VALUES ('ent-lock-test', 'org', 'festival', 'class-a', 'parent', 'child', 'ent-lock-test', 'ent-lock-test', 'ent-lock-test', 5000, 'USD', 'confirmed')`,
				),
			);
			void insertPromise.catch(() => undefined);
			const waiterPid = await blockedBy(Number(pid));
			await blocker.unsafe("COMMIT");
			blockerInTransaction = false;
			expect(waiterPid).not.toBeNull();
			await insertPromise;
		} finally {
			try {
				if (blockerInTransaction) await blocker.unsafe("ROLLBACK");
			} finally {
				blocker.release();
				await insertPromise?.catch(() => undefined);
				writer.release();
				await resetPostgresFixture(f.schema);
			}
		}
	},
	20_000,
);

postgresTest(
	"class_registrations row triggers scope class-capacity-cutoff lock to registered rows",
	async () => {
		const f = await fixture();
		const blocker = await sql.reserve();
		const writer = await sql.reserve();
		let blockerInTransaction = false;
		let pending: Promise<unknown> | undefined;
		try {
			await sql.unsafe(
				`INSERT INTO ${f.schema}.festival_children (id, organization_id, parent_customer_id, display_name, created_at)
				 VALUES
				   ('child-w', 'org', 'parent', 'Child W', NOW()),
				   ('child-p', 'org', 'parent', 'Child P', NOW()),
				   ('child-d', 'org', 'parent', 'Child D', NOW())`,
			);
			await sql.unsafe(
				`INSERT INTO ${f.schema}.class_registrations (id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id, state)
				 VALUES
				   ('reg-waitlist-withdraw', 'org', 'festival', 'class-a', 'parent', 'child-w', 'waitlist'),
				   ('reg-waitlist-promote', 'org', 'festival', 'class-a', 'parent', 'child-p', 'waitlist'),
				   ('reg-registered-delete', 'org', 'festival', 'class-a', 'parent', 'child-d', 'registered')`,
			);
			await blocker.unsafe("BEGIN");
			blockerInTransaction = true;
			await blocker.unsafe(
				"SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
				[`${f.schema}:class-capacity-cutoff`],
			);
			const [{ pid }] = await blocker.unsafe("SELECT pg_backend_pid() AS pid");

			// Non-capacity UPDATE (waitlist -> withdrawn) completes while lock is held.
			await writer.unsafe(
				`UPDATE ${f.schema}.class_registrations SET state = 'withdrawn' WHERE id = 'reg-waitlist-withdraw'`,
			);
			const [withdrawn] = await writer.unsafe(
				`SELECT state FROM ${f.schema}.class_registrations WHERE id = 'reg-waitlist-withdraw'`,
			);
			expect(withdrawn?.state).toBe("withdrawn");

			// Capacity-affecting UPDATE (waitlist -> registered) blocks on lock.
			pending = Promise.resolve(
				writer.unsafe(
					`UPDATE ${f.schema}.class_registrations SET state = 'registered' WHERE id = 'reg-waitlist-promote'`,
				),
			);
			void pending.catch(() => undefined);
			expect(await blockedBy(Number(pid))).not.toBeNull();
			await blocker.unsafe("COMMIT");
			blockerInTransaction = false;
			await pending;
			pending = undefined;

			// DELETE of a registered row blocks on lock.
			await blocker.unsafe("BEGIN");
			blockerInTransaction = true;
			await blocker.unsafe(
				"SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
				[`${f.schema}:class-capacity-cutoff`],
			);
			const [{ pid: deleteBlockerPid }] = await blocker.unsafe(
				"SELECT pg_backend_pid() AS pid",
			);
			pending = Promise.resolve(
				writer.unsafe(
					`DELETE FROM ${f.schema}.class_registrations WHERE id = 'reg-registered-delete'`,
				),
			);
			void pending.catch(() => undefined);
			expect(await blockedBy(Number(deleteBlockerPid))).not.toBeNull();
			await blocker.unsafe("COMMIT");
			blockerInTransaction = false;
			await pending;
			pending = undefined;
		} finally {
			try {
				if (blockerInTransaction) await blocker.unsafe("ROLLBACK");
			} finally {
				blocker.release();
				await pending?.catch(() => undefined);
				writer.release();
				await resetPostgresFixture(f.schema);
			}
		}
	},
	20_000,
);
