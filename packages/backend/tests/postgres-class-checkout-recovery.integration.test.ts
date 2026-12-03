import { expect, mock, test } from "bun:test";
import { sql } from "bun";
import { PostgresCheckoutRepository } from "../src/checkout/postgres-checkout-repository.js";
import { PostgresMembershipCommerceRepository } from "../src/commerce/postgres-membership-commerce-repository.js";
import {
	ClassCheckoutRecoveryRequiredError,
	silentClassCheckoutFailureLogger,
} from "../src/domains/class-checkout/class-checkout-errors.js";
import {
	preflightRecoveryOp,
	type RecoveryOpsDeps,
	recoveryStatusOp,
} from "../src/domains/class-checkout/class-checkout-recovery-ops.js";
import {
	currentPostgresFixture,
	resetPostgresFixture,
} from "./postgres-test-fixture.js";

function required<T>(value: T | null | undefined): T {
	if (value == null) throw new Error("Expected fixture value");
	return value;
}

const currentSchema = currentPostgresFixture("class_checkout_recovery");
const postgresTest = process.env.POSTGRES_INTEGRATION_URL ? test : test.skip;
async function fixture() {
	const schema = await currentSchema();
	await resetPostgresFixture(schema);
	await sql.unsafe(
		`INSERT INTO ${schema}.organizations (id,name,slug) VALUES ('org','Organization','org')`,
	);
	await sql.unsafe(
		`INSERT INTO ${schema}.checkout_intents (id,correlation_id,organization_id,customer_id,session_id,idempotency_key,intent_type,shopify_product_gid,shopify_variant_gid,amount,currency_code,status,expires_at) VALUES ('intent','correlation','org','customer','session','key','class_entry','product','variant','50.00','USD','creating',NOW()+INTERVAL '1 hour')`,
	);
	const checkout = new PostgresCheckoutRepository(schema);
	const repository = checkout.classExecutions;
	const input = {
		organizationId: "org",
		customerId: "customer",
		intentId: "intent",
		fingerprint: "fingerprint",
		requestSnapshot: {
			festivalShortName: "fest",
			lineItems: [{ classId: "class" }],
		},
	};
	await repository.prepare(input);
	return { schema, checkout, repository, input };
}

async function recordLegacyInvalidCart(f: Awaited<ReturnType<typeof fixture>>) {
	const worker = required(
		await f.repository.claim({ ...f.input, owner: "worker" }),
	);
	const claim = { ...f.input, owner: "worker", generation: worker.generation };
	await f.repository.transition({ claim, checkpoint: "create_dispatched" });
	expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
	await f.repository.transition({
		claim,
		checkpoint: "remote_cart_known",
		shopifyCartId: "invalid-cart",
		eventType: "invalid_remote_cart_observed",
	});
	return claim;
}

postgresTest(
	"expired admitted operation records recovery without extending its deadline or overriding payment",
	async () => {
		const f = await fixture();
		const worker = required(
			await f.repository.claim({ ...f.input, owner: "worker" }),
		);
		const claim = {
			...f.input,
			owner: "worker",
			generation: worker.generation,
		};
		await f.repository.transition({
			claim,
			checkpoint: "attached",
			shopifyCartId: "remote",
			state: "completed",
			releaseLease: true,
		});
		expect(
			await f.repository.recordApplicationExpiry({
				...f.input,
				expectedGeneration: worker.generation,
			}),
		).toBeNull();
		await sql.unsafe(
			`UPDATE ${f.schema}.checkout_intents SET expires_at=NOW()-INTERVAL '1 hour' WHERE id='intent'`,
		);
		const originalExpiry = (
			await f.checkout.findIntentByKey({
				organizationId: "org",
				customerId: "customer",
				sessionId: "session",
				idempotencyKey: "key",
			})
		)?.expiresAtIso;
		expect(await f.repository.findBlocking("org", "customer")).toMatchObject({
			state: "completed",
			checkpoint: "attached",
		});
		const fresh = {
			organizationId: "org",
			customerId: "customer",
			sessionId: "fresh-session",
			idempotencyKey: "fresh-key",
			intentType: "class_entry" as const,
			shopifyProductGid: "product",
			shopifyVariantGid: "variant",
			amount: "50.00",
			currencyCode: "USD",
			expiresAtIso: new Date(Date.now() + 3600000).toISOString(),
		};
		expect((await f.checkout.createIntent(fresh)).kind).toBe("in_progress");
		const result = await f.repository.recordApplicationExpiry({
			...f.input,
			expectedGeneration: worker.generation,
		});
		expect(result).toMatchObject({
			state: "recovery_required",
			checkpoint: "attached",
			shopifyCartId: "remote",
			resultCode: "checkout_expired",
			generation: worker.generation + 1,
			leaseOwner: null,
		});
		expect(
			(
				await f.checkout.findIntentByKey({
					organizationId: "org",
					customerId: "customer",
					sessionId: "session",
					idempotencyKey: "key",
				})
			)?.expiresAtIso,
		).toBe(originalExpiry);
		expect(
			await f.repository.recordApplicationExpiry({
				...f.input,
				expectedGeneration: required(result).generation,
			}),
		).toEqual(result);
		expect(
			(await f.repository.events("org", "intent")).filter(
				(event) => event.eventType === "application_checkout_expired",
			),
		).toHaveLength(1);
		await sql.unsafe(
			`UPDATE ${f.schema}.checkout_intents SET status='approved' WHERE id='intent'`,
		);
		expect(
			await f.repository.recordApplicationExpiry({
				...f.input,
				expectedGeneration: required(result).generation,
			}),
		).toBeNull();
		expect(await f.repository.get("org", "intent")).toEqual(result);
		const recoveryReference = required(result).recoveryReference;
		expect(
			await f.repository.getByRecoveryReference("org", recoveryReference),
		).toEqual(result);
		expect(
			await f.repository.getByRecoveryReference("other-org", recoveryReference),
		).toBeNull();
		expect(await f.repository.findBlocking("org", "customer")).toBeNull();
		expect((await f.checkout.createIntent(fresh)).kind).toBe("created");
	},
);

postgresTest(
	"concurrent database claims grant one lease and fence the expired worker",
	async () => {
		const f = await fixture();
		const results = await Promise.all([
			f.repository.claim({ ...f.input, owner: "one" }),
			f.repository.claim({ ...f.input, owner: "two" }),
		]);
		expect(results.filter(Boolean)).toHaveLength(1);
		const winner = required(results.find(Boolean));
		await sql.unsafe(
			`UPDATE ${f.schema}.class_checkout_executions SET lease_expires_at=clock_timestamp()-INTERVAL '1 second' WHERE intent_id='intent'`,
		);
		await f.repository.reapExpired("org");
		const next = await f.repository.claim({ ...f.input, owner: "next" });
		expect(next?.generation).toBe(winner.generation + 1);
		expect(
			await f.repository.transition({
				claim: {
					...f.input,
					owner: required(winner.leaseOwner),
					generation: winner.generation,
				},
				checkpoint: "create_dispatched",
			}),
		).toBe(false);
	},
);

postgresTest(
	"stores the dispatch binding and fences opt-in claims of a completed attachment",
	async () => {
		const f = await fixture();
		const storefrontBinding = {
			shopDomain: "festival.myshopify.com",
			integrationVersion: 4,
		};
		const worker = required(
			await f.repository.claim({ ...f.input, owner: "worker" }),
		);
		const claim = {
			...f.input,
			owner: "worker",
			generation: worker.generation,
		};
		expect(worker.storefrontBinding).toBeNull();
		expect(
			await f.repository.transition({
				claim,
				checkpoint: "create_dispatched",
				storefrontBinding,
			}),
		).toBe(true);
		expect(await f.repository.get("org", "intent")).toMatchObject({
			checkpoint: "create_dispatched",
			storefrontBinding,
		});
		expect(
			await f.repository.transition({
				claim,
				checkpoint: "prepared",
				storefrontBinding: null,
			}),
		).toBe(true);
		expect(await f.repository.get("org", "intent")).toMatchObject({
			checkpoint: "prepared",
			storefrontBinding: null,
		});
		await f.repository.transition({
			claim,
			checkpoint: "create_dispatched",
			storefrontBinding,
		});
		await f.repository.transition({
			claim,
			checkpoint: "remote_cart_known",
			shopifyCartId: "remote",
		});
		await f.repository.transition({
			claim,
			checkpoint: "attached",
			state: "completed",
		});
		expect(
			await f.checkout.getClassCheckoutReplayState("org", "intent"),
		).toEqual({
			intentStatus: "creating",
			state: "completed",
			generation: worker.generation,
			resultCode: null,
		});
		expect(
			await f.repository.claim({ ...f.input, owner: "without-opt-in" }),
		).toBeNull();
		const resumed = await Promise.all(
			["one", "two"].map((owner) =>
				f.repository.claim({ ...f.input, owner, allowCompleted: true }),
			),
		);
		expect(resumed.filter(Boolean)).toHaveLength(1);
		expect(resumed.find(Boolean)).toMatchObject({
			generation: worker.generation + 1,
			checkpoint: "attached",
			storefrontBinding,
		});
		expect(
			await f.repository.transition({ claim, storefrontBinding: null }),
		).toBe(false);
		await f.checkout.resolveIntent("intent", "approved");
		expect(
			await f.checkout.getClassCheckoutReplayState("org", "intent"),
		).toMatchObject({
			intentStatus: "approved",
			generation: worker.generation + 1,
		});
		expect(
			await f.checkout.getClassCheckoutReplayState("other-org", "intent"),
		).toBeNull();
	},
);

postgresTest(
	"self-service restart fences attachment and returns one replacement for a legacy unissued cart",
	async () => {
		const f = await fixture();
		const claim = await recordLegacyInvalidCart(f);
		await f.repository.transition({
			claim,
			storefrontBinding: {
				shopDomain: "festival.myshopify.com",
				integrationVersion: 4,
			},
			eventType: "storefront_binding_verified",
		});
		const discovery = {
			organizationId: "org",
			customerId: "customer",
			festivalShortName: "fest",
		};
		expect(
			await f.repository.findUnissuedInvalidCartRestart(discovery),
		).toMatchObject({
			intentId: "intent",
		});
		expect(
			await f.repository.findUnissuedInvalidCartRestart({
				...discovery,
				festivalShortName: "other-festival",
			}),
		).toBeNull();
		expect(
			await f.repository.restartUnissuedInvalidCart({
				...f.input,
				customerId: "other-customer",
			}),
		).toBeNull();
		const [first, second] = await Promise.all([
			f.repository.restartUnissuedInvalidCart(f.input),
			f.repository.restartUnissuedInvalidCart(f.input),
		]);
		expect(first).toEqual(second);
		const { replacementKey } = required(first);
		expect(await f.repository.get("org", "intent")).toMatchObject({
			state: "rejected",
			resultCode: "checkout_restarted_unissued",
			generation: claim.generation + 1,
			leaseOwner: null,
		});
		expect(await f.checkout.findIntentById("org", "intent")).toMatchObject({
			status: "superseded",
		});
		expect(
			(await f.repository.events("org", "intent")).filter(
				(event) => event.eventType === "customer_restarted_unissued",
			),
		).toMatchObject([
			{ id: replacementKey, evidence: { actorId: "customer" } },
		]);
		await expect(
			f.checkout.attachCart({
				...f.input,
				shopifyCartId: "invalid-cart",
				sessionId: "session",
				integrationVersion: 1,
				expiresAtIso: new Date(Date.now() + 3600000).toISOString(),
				executionClaim: claim,
			}),
		).rejects.toThrow("claim is stale");
		expect(
			await f.repository.findUnissuedInvalidCartRestart(discovery),
		).toMatchObject({
			intentId: "intent",
			resultCode: "checkout_restarted_unissued",
		});
		const replacement = await f.checkout.createIntent({
			organizationId: "org",
			customerId: "customer",
			sessionId: "session",
			idempotencyKey: replacementKey,
			intentType: "class_entry",
			shopifyProductGid: "product",
			shopifyVariantGid: "variant",
			amount: "50.00",
			currencyCode: "USD",
			expiresAtIso: new Date(Date.now() + 3600000).toISOString(),
		});
		expect(replacement.kind).toBe("created");
		expect(
			await f.repository.findUnissuedInvalidCartRestart(discovery),
		).toMatchObject({
			intentId: "intent",
		});
		if (replacement.kind !== "created")
			throw new Error("Expected replacement intent.");
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toEqual(
			first,
		);
		await sql.unsafe(
			`INSERT INTO ${f.schema}.shopify_order_projections (organization_id,shopify_order_gid,correlation_id,created_at,updated_at) VALUES ('org','replacement-order',$1,NOW(),NOW())`,
			[replacement.intent.correlationId],
		);
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
		await sql.unsafe(
			`DELETE FROM ${f.schema}.shopify_order_projections WHERE shopify_order_gid='replacement-order'`,
		);
		await f.checkout.resolveIntent(replacement.intent.id, "approved");
		expect(
			await f.repository.findUnissuedInvalidCartRestart(discovery),
		).toBeNull();
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
		const replacementInput = { ...f.input, replacementKey };
		expect(
			await f.repository.isUnissuedCartReplacementBlocked(replacementInput),
		).toBe(false);
		await f.repository.observePayment({
			...f.input,
			shopifyOrderGid: "gid://shopify/Order/1",
			approved: false,
		});
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
		expect(
			await f.repository.isUnissuedCartReplacementBlocked(replacementInput),
		).toBe(true);
		expect(
			await f.repository.isUnissuedCartReplacementBlocked({
				...replacementInput,
				replacementKey: "unknown-key",
			}),
		).toBe(false);
	},
);

postgresTest(
	"self-service restart rejects matched unpaid evidence and prior attachment",
	async () => {
		const f = await fixture();
		const claim = await recordLegacyInvalidCart(f);
		await sql.unsafe(
			`INSERT INTO ${f.schema}.membership_validation_decisions (id,organization_id,customer_id,checkout_intent_id,shopify_order_gid,status,created_at,updated_at) VALUES ('decision','org','customer','intent','order','pending_validation',NOW(),NOW())`,
		);
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
		await sql.unsafe(
			`DELETE FROM ${f.schema}.membership_validation_decisions WHERE id='decision'`,
		);
		await sql.unsafe(
			`INSERT INTO ${f.schema}.shopify_order_projections (organization_id,shopify_order_gid,correlation_id,created_at,updated_at) VALUES ('org','order','correlation',NOW(),NOW())`,
		);
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
		await sql.unsafe(
			`DELETE FROM ${f.schema}.shopify_order_projections WHERE shopify_order_gid='order'`,
		);
		await f.repository.transition({ claim, eventType: "cart_attached" });
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
		expect(await f.checkout.findIntentById("org", "intent")).toMatchObject({
			status: "creating",
		});
	},
);

postgresTest(
	"self-service restart leaves modern invalid cart recovery alone",
	async () => {
		const f = await fixture();
		const worker = required(
			await f.repository.claim({ ...f.input, owner: "worker" }),
		);
		const claim = {
			...f.input,
			owner: "worker",
			generation: worker.generation,
		};
		await f.repository.transition({
			claim,
			checkpoint: "remote_cart_known",
			shopifyCartId: "invalid-cart",
			state: "recovery_required",
			eventType: "invalid_remote_cart_observed",
			evidence: {
				code: "checkout_attachment_incomplete",
				shopifyCartId: "invalid-cart",
			},
		});
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
		expect(
			await f.repository.findUnissuedInvalidCartRestart({
				organizationId: "org",
				customerId: "customer",
				festivalShortName: "fest",
			}),
		).toBeNull();
	},
);

postgresTest(
	"recovery outcome, evidence and lease release commit together or all roll back",
	async () => {
		const f = await fixture();
		const worker = await f.repository.claim({ ...f.input, owner: "worker" });
		const claim = {
			...f.input,
			owner: "worker",
			generation: required(worker).generation,
		};
		await f.repository.transition({ claim, checkpoint: "create_dispatched" });
		await sql.unsafe(
			`CREATE FUNCTION ${f.schema}.reject_execution_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected evidence persistence failure'; END $$`,
		);
		await sql.unsafe(
			`CREATE TRIGGER reject_execution_event BEFORE INSERT ON ${f.schema}.class_checkout_execution_events FOR EACH ROW EXECUTE FUNCTION ${f.schema}.reject_execution_event()`,
		);
		try {
			await expect(
				f.repository.recordRecoveryRequired({
					claim,
					reason: "checkout_creation_unknown",
					evidence: { code: "timeout" },
				}),
			).rejects.toThrow("injected evidence persistence failure");
			expect(await f.repository.get("org", "intent")).toMatchObject({
				state: "running",
				leaseOwner: "worker",
				checkpoint: "create_dispatched",
			});
		} finally {
			await sql.unsafe(
				`DROP TRIGGER reject_execution_event ON ${f.schema}.class_checkout_execution_events`,
			);
			await sql.unsafe(`DROP FUNCTION ${f.schema}.reject_execution_event()`);
		}
		expect(
			await f.repository.recordRecoveryRequired({
				claim,
				reason: "checkout_creation_unknown",
				evidence: { code: "timeout" },
			}),
		).toBe(true);
		const value = await f.repository.get("org", "intent");
		expect(value).toMatchObject({
			state: "recovery_required",
			leaseOwner: null,
			leaseExpiresAtIso: null,
		});
		expect(
			(await f.repository.events("org", "intent")).at(-1)?.evidence.code,
		).toBe("timeout");
	},
);

postgresTest(
	"expired uncertain class intent blocks new class checkout but allows membership",
	async () => {
		const f = await fixture();
		const worker = await f.repository.claim({ ...f.input, owner: "worker" });
		const claim = {
			...f.input,
			owner: "worker",
			generation: required(worker).generation,
		};
		await f.repository.transition({ claim, checkpoint: "create_dispatched" });
		await f.repository.recordRecoveryRequired({
			claim,
			reason: "checkout_creation_unknown",
		});
		const newPurchase = {
			organizationId: "org",
			customerId: "customer",
			sessionId: "new-session",
			idempotencyKey: "new-key",
			shopifyProductGid: "product",
			shopifyVariantGid: "variant",
			amount: "50.00",
			currencyCode: "USD",
			expiresAtIso: new Date(Date.now() + 3_600_000).toISOString(),
		};
		const membership = { ...newPurchase, intentType: "membership" as const };
		const membershipIsBlocked = () =>
			f.checkout.hasProcessingIntent(
				"org",
				"customer",
				new Date().toISOString(),
				"membership",
			);
		expect(await membershipIsBlocked()).toBe(true);
		expect(await f.checkout.createIntent(membership)).toMatchObject({
			kind: "in_progress",
		});

		await sql.unsafe(
			`UPDATE ${f.schema}.checkout_intents SET expires_at=NOW()-INTERVAL '1 hour' WHERE id='intent'`,
		);
		expect(
			await f.checkout.hasProcessingIntent(
				"org",
				"customer",
				new Date().toISOString(),
			),
		).toBe(true);
		const result = await f.checkout.createIntent({
			...newPurchase,
			intentType: "class_entry",
		});
		expect(result.kind).toBe("in_progress");
		expect(await membershipIsBlocked()).toBe(false);
		expect(await f.checkout.createIntent(membership)).toMatchObject({
			kind: "created",
			intent: { intentType: "membership", status: "creating" },
		});
		expect(await membershipIsBlocked()).toBe(true);
		expect(
			await f.checkout.createIntent({
				...membership,
				idempotencyKey: "second-membership-key",
			}),
		).toMatchObject({ kind: "in_progress" });
		expect(await f.repository.get("org", "intent")).toMatchObject({
			state: "recovery_required",
			leaseOwner: null,
		});
	},
);

postgresTest(
	"expired dispatched lease records uncertainty once, late evidence cannot replace it",
	async () => {
		const f = await fixture();
		const worker = await f.repository.claim({ ...f.input, owner: "worker" });
		await f.repository.transition({
			claim: {
				...f.input,
				owner: "worker",
				generation: required(worker).generation,
			},
			checkpoint: "create_dispatched",
		});
		await sql.unsafe(
			`UPDATE ${f.schema}.class_checkout_executions SET lease_expires_at=NOW()-INTERVAL '1 second' WHERE intent_id='intent'`,
		);
		const counts = await Promise.all([
			f.repository.reapExpired("org"),
			f.repository.reapExpired("org"),
		]);
		expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
		const value = await f.repository.get("org", "intent");
		expect(value).toMatchObject({
			state: "recovery_required",
			leaseOwner: null,
			resultCode: "checkout_creation_unknown",
		});
		await f.repository.appendLateEvidence({
			...f.input,
			generation: required(worker).generation,
			eventType: "late_cart_observed",
			evidence: { shopifyCartId: "remote" },
		});
		await f.repository.appendLateEvidence({
			...f.input,
			generation: required(worker).generation,
			eventType: "late_cart_observed",
			evidence: { shopifyCartId: "remote" },
		});
		expect(
			(await f.repository.events("org", "intent")).filter(
				(event) => event.eventType === "late_cart_observed",
			),
		).toHaveLength(1);
		expect(await f.repository.get("org", "intent")).toEqual(value);
	},
);

postgresTest(
	"audited abandonment releases admission atomically while retaining unknown evidence",
	async () => {
		const f = await fixture();
		const worker = await f.repository.claim({ ...f.input, owner: "worker" });
		const claim = {
			...f.input,
			owner: "worker",
			generation: required(worker).generation,
		};
		await f.repository.transition({ claim, checkpoint: "create_dispatched" });
		await f.repository.recordRecoveryRequired({
			claim,
			reason: "checkout_creation_unknown",
		});
		const resolved = await f.repository.resolve({
			...f.input,
			expectedGeneration: required(worker).generation,
			actorId: "admin",
			reason: "Accept orphan risk explicitly",
			action: "abandon",
		});
		expect(resolved).toMatchObject({
			state: "rejected",
			resultCode: "abandoned_unknown",
			leaseOwner: null,
		});
		expect(
			await f.checkout.hasProcessingIntent(
				"org",
				"customer",
				new Date().toISOString(),
			),
		).toBe(false);
		expect(
			(
				await f.checkout.findIntentByKey({
					organizationId: "org",
					customerId: "customer",
					sessionId: "session",
					idempotencyKey: "key",
				})
			)?.status,
		).toBe("superseded");
		expect(
			(await f.repository.events("org", "intent")).at(-1)?.evidence,
		).toMatchObject({ actorId: "admin", resolution: "abandon" });
	},
);

postgresTest(
	"fenced cart attachment commits its admission checkpoint and is idempotent",
	async () => {
		const f = await fixture();
		await sql.unsafe(
			`INSERT INTO ${f.schema}.organization_divisions (id,organization_id,display_name,normalized_name,display_order) VALUES ('division','org','Piano','piano',0)`,
		);
		await sql.unsafe(
			`INSERT INTO ${f.schema}.registration_catalog_values (id,organization_id,kind,display_name,normalized_name,display_order) VALUES ('subtype','org','class_subtype','Solo','solo',0)`,
		);
		await sql.unsafe(
			`INSERT INTO ${f.schema}.festivals (id,organization_id,code,short_name,is_primary,name,start_date,end_date) VALUES ('festival','org','FEST','fest',TRUE,'Festival','2027-01-01','2027-01-02')`,
		);
		await sql.unsafe(
			`INSERT INTO ${f.schema}.festival_customers (id,organization_id,shopify_customer_gid,created_at,updated_at) VALUES ('customer','org','gid://shopify/Customer/1',NOW(),NOW())`,
		);
		await sql.unsafe(
			`INSERT INTO ${f.schema}.festival_children (id,organization_id,parent_customer_id,display_name,created_at) VALUES ('child','org','customer','Child',NOW())`,
		);
		await sql.unsafe(
			`INSERT INTO ${f.schema}.festival_class_configurations (id,organization_id,festival_id,display_name,class_subtype_id,division_id,minimum_age,maximum_age,price,maximum_performance_pieces,performance_minutes,capacity,shopify_product_gid,shopify_variant_gid) VALUES ('class','org','festival','Class','subtype','division',5,18,'50.00',2,10,1,'product','variant')`,
		);
		await sql.unsafe(
			`UPDATE ${f.schema}.checkout_intents SET festival_class_id='class',child_id='child' WHERE id='intent'`,
		);
		const worker = await f.repository.claim({ ...f.input, owner: "worker" });
		const claim = {
			...f.input,
			owner: "worker",
			generation: required(worker).generation,
		};
		await f.repository.transition({
			claim,
			checkpoint: "remote_cart_known",
			shopifyCartId: "remote",
		});
		const input = {
			organizationId: "org",
			customerId: "customer",
			sessionId: "session",
			intentId: "intent",
			shopifyCartId: "remote",
			integrationVersion: 1,
			expiresAtIso: new Date(Date.now() + 3600000).toISOString(),
			executionClaim: claim,
		};
		const cart = await f.checkout.attachCart(input);
		expect((await f.repository.get("org", "intent"))?.checkpoint).toBe(
			"attached",
		);
		expect((await f.checkout.attachCart(input)).reference).toBe(cart.reference);
		await f.repository.recordRecoveryRequired({
			claim,
			reason: "url_read_failure",
		});
		const resolved = await f.repository.resolve({
			...f.input,
			expectedGeneration: required(worker).generation,
			actorId: "admin",
			reason: "Retry same admitted cart",
			action: "resume_known_cart",
		});
		expect(resolved?.checkpoint).toBe("attached");
		await expect(
			f.checkout.attachCart({ ...input, shopifyCartId: "different" }),
		).rejects.toThrow("claim is stale");
	},
);

postgresTest(
	"new intent and initial execution evidence are one atomic write",
	async () => {
		const f = await fixture();
		const input = {
			organizationId: "org",
			customerId: "another",
			sessionId: "session",
			idempotencyKey: "atomic-key",
			intentType: "class_entry" as const,
			shopifyProductGid: "product",
			shopifyVariantGid: "variant",
			amount: "50.00",
			currencyCode: "USD",
			expiresAtIso: new Date(Date.now() + 3600000).toISOString(),
			classExecution: {
				fingerprint: "atomic",
				requestSnapshot: { lineItems: [] },
			},
		};
		await sql.unsafe(
			`CREATE FUNCTION ${f.schema}.reject_prepared_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected initial evidence failure'; END $$`,
		);
		await sql.unsafe(
			`CREATE TRIGGER reject_prepared_event BEFORE INSERT ON ${f.schema}.class_checkout_execution_events FOR EACH ROW EXECUTE FUNCTION ${f.schema}.reject_prepared_event()`,
		);
		try {
			await expect(f.checkout.createIntent(input)).rejects.toThrow(
				"initial evidence failure",
			);
			expect(await f.checkout.findIntentByKey(input)).toBeNull();
		} finally {
			await sql.unsafe(
				`DROP TRIGGER reject_prepared_event ON ${f.schema}.class_checkout_execution_events`,
			);
			await sql.unsafe(`DROP FUNCTION ${f.schema}.reject_prepared_event()`);
		}
		const created = await f.checkout.createIntent(input);
		expect(created.kind).toBe("created");
		if (created.kind !== "created") throw new Error("Expected created intent");
		expect(await f.repository.get("org", created.intent.id)).toMatchObject({
			state: "ready",
			fingerprint: "atomic",
		});
		expect(
			(await f.repository.events("org", created.intent.id))[0]?.eventType,
		).toBe("prepared");
	},
);

async function expiredAttachedFixture() {
	const f = await fixture();
	const worker = required(
		await f.repository.claim({ ...f.input, owner: "worker" }),
	);
	await f.repository.transition({
		claim: { ...f.input, owner: "worker", generation: worker.generation },
		checkpoint: "attached",
		shopifyCartId: "remote-cart",
		state: "completed",
		releaseLease: true,
		eventType: "cart_attached",
	});
	await sql.unsafe(`INSERT INTO ${f.schema}.checkout_carts (reference,shopify_cart_id,organization_id,customer_id,session_id,integration_version,status,expires_at)
		VALUES ('admitted','remote-cart','org','customer','session',1,'checkout_started',NOW()-INTERVAL '1 minute')`);
	await sql.unsafe(
		`UPDATE ${f.schema}.checkout_intents SET status='checkout_started', cart_reference='admitted', expires_at=NOW()-INTERVAL '1 minute' WHERE id='intent'`,
	);
	return f;
}

postgresTest(
	"clearing an expired unpaid cart releases new checkout and retains its audit history",
	async () => {
		const f = await expiredAttachedFixture();
		const before = required(await f.repository.get("org", "intent"));
		const events = await f.repository.events("org", "intent");
		const lookup = {
			organizationId: "org",
			recoveryReference: before.recoveryReference,
		};
		const input = {
			...lookup,
			actorId: "operator",
			expectedGeneration: before.generation,
		};
		const found = await f.repository.listAbandonedCarts(lookup);
		expect(found).toEqual([
			{
				recoveryReference: before.recoveryReference,
				generation: before.generation,
				expiresAtIso: expect.any(String),
				customerId: "customer",
				correlationId: "correlation",
			},
		]);
		expect(
			await f.repository.listAbandonedCarts({
				organizationId: "org",
				customerId: "customer",
			}),
		).toEqual(found);
		expect(
			await f.repository.listAbandonedCarts({
				...lookup,
				organizationId: "other",
			}),
		).toEqual([]);
		expect(
			await f.repository.clearAbandonedCart({
				...input,
				organizationId: "other",
			}),
		).toBeNull();
		expect(
			await f.repository.clearAbandonedCart({
				...input,
				expectedGeneration: before.generation - 1,
			}),
		).toBeNull();
		expect(await f.repository.get("org", "intent")).toEqual(before);
		expect(await f.repository.events("org", "intent")).toEqual(events);

		const outcomes = await Promise.all([
			f.repository.clearAbandonedCart(input),
			f.repository.clearAbandonedCart(input),
		]);
		expect(outcomes.filter(Boolean)).toEqual([
			{ intentId: "intent", customerId: "customer" },
		]);
		expect(await f.repository.get("org", "intent")).toMatchObject({
			state: "rejected",
			checkpoint: "attached",
			shopifyCartId: before.shopifyCartId,
			resultCode: "abandoned_cart_cleared",
			generation: before.generation + 1,
		});
		const history = await f.repository.events("org", "intent");
		expect(history.slice(0, -1)).toEqual(events);
		expect(history.at(-1)).toMatchObject({
			eventType: "abandoned_cart_cleared",
			evidence: { actorId: "operator", resolution: "abandoned_cart_cleared" },
		});
		expect(
			await f.checkout.findIntentByCorrelation("org", "correlation"),
		).toMatchObject({
			id: "intent",
			status: "superseded",
			cartReference: "admitted",
		});
		expect(
			(
				await sql.unsafe(
					`SELECT status FROM ${f.schema}.checkout_carts WHERE reference='admitted'`,
				)
			)[0],
		).toEqual({ status: "superseded" });
		expect(await f.repository.listAbandonedCarts(lookup)).toEqual([]);
		expect(await f.repository.findBlocking("org", "customer")).toBeNull();
		expect(
			(await f.checkout.listPendingClassCheckouts("org", "customer"))
				.candidates,
		).toEqual([]);
		expect(
			await f.checkout.hasProcessingIntent(
				"org",
				"customer",
				new Date().toISOString(),
			),
		).toBe(false);
		expect(
			(
				await f.checkout.createIntent({
					organizationId: "org",
					customerId: "customer",
					sessionId: "new-session",
					idempotencyKey: "new-key",
					intentType: "class_entry",
					shopifyProductGid: "product",
					shopifyVariantGid: "variant",
					amount: "50.00",
					currencyCode: "USD",
					expiresAtIso: new Date(Date.now() + 3600000).toISOString(),
				})
			).kind,
		).toBe("created");
	},
);

postgresTest(
	"a Shopify order projection queued first prevents clearing an expired cart",
	async () => {
		const f = await expiredAttachedFixture();
		const before = required(await f.repository.get("org", "intent"));
		const commerce = new PostgresMembershipCommerceRepository(f.schema);
		const blocker = await sql.reserve();
		let projection:
			| ReturnType<typeof commerce.upsertOrderProjection>
			| undefined;
		let clear: ReturnType<typeof f.repository.clearAbandonedCart> | undefined;
		try {
			await blocker.unsafe("BEGIN");
			await blocker.unsafe(
				"SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
				["org:checkout:intent"],
			);
			const [{ pid }] = await blocker.unsafe("SELECT pg_backend_pid() AS pid");
			const now = new Date().toISOString();
			projection = commerce.upsertOrderProjection({
				organizationId: "org",
				shopifyOrderGid: "gid://shopify/Order/1",
				correlationId: "correlation",
				fullyPaidAtIso: now,
				updatedAtIso: now,
			});
			void projection.catch(() => undefined);

			// Queue the clear only after the projection is waiting for the shared lock.
			let projectionWaiting = false;
			const deadline = Date.now() + 2_000;
			do {
				const [waiting] = await sql.unsafe(
					`SELECT 1 FROM pg_locks
					WHERE locktype = 'advisory' AND NOT granted
						AND $1::int = ANY(pg_blocking_pids(pid))`,
					[pid],
				);
				projectionWaiting = Boolean(waiting);
				if (!projectionWaiting) await Bun.sleep(5);
			} while (!projectionWaiting && Date.now() < deadline);
			expect(projectionWaiting).toBe(true);
			clear = f.repository.clearAbandonedCart({
				organizationId: "org",
				recoveryReference: before.recoveryReference,
				expectedGeneration: before.generation,
				actorId: "operator",
			});
			void clear.catch(() => undefined);
		} finally {
			try {
				await blocker.unsafe("ROLLBACK");
			} finally {
				blocker.release();
				await Promise.allSettled([projection, clear]);
			}
		}
		expect(await projection).toMatchObject({ correlationId: "correlation" });
		expect(await clear).toBeNull();
		expect(await f.repository.get("org", "intent")).toEqual(before);
	},
);

postgresTest(
	"late payment for a cleared cart goes to review and restores the pending checkout hold",
	async () => {
		const f = await expiredAttachedFixture();
		const execution = required(await f.repository.get("org", "intent"));
		expect(
			await f.repository.clearAbandonedCart({
				organizationId: "org",
				recoveryReference: execution.recoveryReference,
				expectedGeneration: execution.generation,
				actorId: "operator",
			}),
		).not.toBeNull();
		const commerce = new PostgresMembershipCommerceRepository(f.schema);
		const now = new Date().toISOString();
		const shopifyOrderGid = "gid://shopify/Order/1";
		const shopifyOrderLineGid = "gid://shopify/LineItem/1";
		await commerce.upsertOrderProjection({
			organizationId: "org",
			shopifyOrderGid,
			correlationId: "correlation",
			fullyPaidAtIso: now,
			updatedAtIso: now,
		});
		expect(await f.checkout.hasProcessingIntent("org", "customer", now)).toBe(
			false,
		);
		const delivery = await commerce.recordDelivery({
			organizationId: "org",
			shopDomain: "festival.myshopify.com",
			webhookId: "late-payment",
			topic: "orders/paid",
			apiVersion: "2026-07",
			shopifyOrderGid,
			payloadSha256: "a".repeat(64),
			receivedAtIso: now,
		});
		if (delivery.kind !== "accepted")
			throw new Error("Expected accepted delivery");
		const payment = await commerce.finalizeDecision({
			deliveryId: delivery.delivery.id,
			decision: {
				organizationId: "org",
				customerId: "customer",
				checkoutIntentId: "intent",
				shopifyOrderGid,
				shopifyOrderLineGid,
				status: "approved",
				updatedAtIso: now,
			},
			projection: {
				organizationId: "org",
				shopifyOrderGid,
				correlationId: "correlation",
				fullyPaidAtIso: now,
				updatedAtIso: now,
			},
			classEntitlement: {
				organizationId: "org",
				festivalId: "fest",
				festivalClassId: "class",
				parentCustomerId: "customer",
				childId: "child",
				checkoutIntentId: "intent",
				shopifyOrderGid,
				shopifyOrderLineGid,
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				status: "confirmed",
				admittedCartReference: "admitted",
				capacityAtAllocation: 1,
				placedCountBeforeAllocation: 0,
			},
		});
		expect(payment.decision.status).toBe("needs_review");
		expect(payment.classEntitlement).toBeUndefined();
		expect(
			(await f.checkout.listPendingClassCheckouts("org", "customer"))
				.candidates,
		).toHaveLength(1);
		expect(await f.checkout.hasProcessingIntent("org", "customer", now)).toBe(
			true,
		);
	},
);

for (const blocker of [
	"unexpired",
	"payment",
	"order",
	"shared cart",
] as const) {
	postgresTest(`abandoned cart clearing refuses ${blocker}`, async () => {
		const f = await expiredAttachedFixture();
		if (blocker === "unexpired") {
			await sql.unsafe(
				`UPDATE ${f.schema}.checkout_carts SET expires_at = NOW() + INTERVAL '1 hour' WHERE reference = 'admitted'`,
			);
		}
		if (blocker === "payment") {
			await f.repository.observePayment({
				...f.input,
				shopifyOrderGid: "paid-order",
				approved: false,
			});
		}
		if (blocker === "order") {
			await sql.unsafe(
				`INSERT INTO ${f.schema}.shopify_order_projections (organization_id,shopify_order_gid,correlation_id,created_at,updated_at) VALUES ('org','unpaid-order','correlation',NOW(),NOW())`,
			);
		}
		if (blocker === "shared cart") {
			await sql.unsafe(
				`INSERT INTO ${f.schema}.checkout_intents (id,correlation_id,organization_id,customer_id,session_id,idempotency_key,intent_type,shopify_product_gid,shopify_variant_gid,amount,currency_code,status,expires_at,cart_reference) VALUES ('other','other-correlation','org','customer','session','other-key','class_entry','product','variant','50.00','USD','expired',NOW()-INTERVAL '1 hour','admitted')`,
			);
		}
		const before = required(await f.repository.get("org", "intent"));
		const history = await f.repository.events("org", "intent");
		const target = {
			organizationId: "org",
			recoveryReference: before.recoveryReference,
		};
		expect(await f.repository.listAbandonedCarts(target)).toEqual([]);
		expect(
			await f.repository.clearAbandonedCart({
				...target,
				expectedGeneration: before.generation,
				actorId: "operator",
			}),
		).toBeNull();
		expect(await f.repository.get("org", "intent")).toEqual(before);
		expect(await f.repository.events("org", "intent")).toEqual(history);
	});
}

for (const status of ["rejected", "needs_review", "superseded"] as const) {
	postgresTest(
		`issued ${status} checkout remains a tenant-scoped candidate and blocks a fresh class intent`,
		async () => {
			const f = await expiredAttachedFixture();
			await sql.unsafe(
				`UPDATE ${f.schema}.checkout_intents SET status=$1 WHERE id='intent'`,
				[status],
			);
			const before = await f.repository.events("org", "intent");
			const pending = await f.checkout.listPendingClassCheckouts(
				"org",
				"customer",
			);
			expect(pending.complete).toBe(true);
			expect(pending.candidates).toHaveLength(1);
			expect(pending.candidates[0].intent.status).toBe(status);
			expect(
				(await f.checkout.listPendingClassCheckouts("other", "customer"))
					.candidates,
			).toHaveLength(0);
			expect(
				(await f.checkout.listPendingClassCheckouts("org", "other")).candidates,
			).toHaveLength(0);
			expect(
				await f.checkout.hasProcessingIntent(
					"org",
					"customer",
					new Date().toISOString(),
				),
			).toBe(true);
			expect(
				await f.checkout.createIntent({
					organizationId: "org",
					customerId: "customer",
					sessionId: "fresh-session",
					idempotencyKey: "fresh-key",
					intentType: "class_entry",
					shopifyProductGid: "product",
					shopifyVariantGid: "variant",
					amount: "50.00",
					currencyCode: "USD",
					expiresAtIso: new Date(Date.now() + 3600000).toISOString(),
				}),
			).toEqual({ kind: "in_progress" });
			expect(await f.repository.events("org", "intent")).toEqual(before);
		},
	);
}

postgresTest(
	"pending discovery excludes approved purchases and safe predispatch expiry without writes",
	async () => {
		const f = await fixture();
		expect(
			(await f.checkout.listPendingClassCheckouts("org", "customer"))
				.candidates,
		).toHaveLength(1);
		await sql.unsafe(
			`UPDATE ${f.schema}.checkout_intents SET expires_at=NOW()-INTERVAL '1 minute' WHERE id='intent'`,
		);
		const before = await f.repository.get("org", "intent");
		expect(
			(await f.checkout.listPendingClassCheckouts("org", "customer"))
				.candidates,
		).toHaveLength(0);
		expect(await f.repository.get("org", "intent")).toEqual(before);
		await sql.unsafe(
			`UPDATE ${f.schema}.checkout_intents SET status='approved' WHERE id='intent'`,
		);
		expect(
			(await f.checkout.listPendingClassCheckouts("org", "customer"))
				.candidates,
		).toHaveLength(0);
	},
);

postgresTest(
	"pending discovery signals incomplete candidate lists rather than silently choosing the newest checkout",
	async () => {
		const f = await fixture();
		await sql.unsafe(
			`UPDATE ${f.schema}.checkout_intents SET status='failed' WHERE id='intent'`,
		);
		for (let index = 0; index < 21; index++) {
			const id = `historical-${index}`;
			await sql.unsafe(
				`INSERT INTO ${f.schema}.checkout_carts (reference,shopify_cart_id,organization_id,customer_id,session_id,integration_version,status,expires_at) VALUES ($1,$2,'org','customer','old',1,'expired',NOW()-INTERVAL '1 hour')`,
				[id, `${id}-remote`],
			);
			await sql.unsafe(
				`INSERT INTO ${f.schema}.checkout_intents (id,correlation_id,organization_id,customer_id,session_id,idempotency_key,intent_type,shopify_product_gid,shopify_variant_gid,amount,currency_code,cart_reference,status,expires_at) VALUES ($1,$2,'org','customer','old',$1,'class_entry','product','variant','50','USD',$1,'expired',NOW()-INTERVAL '1 hour')`,
				[id, `${id}-correlation`],
			);
		}
		const pending = await f.checkout.listPendingClassCheckouts(
			"org",
			"customer",
		);
		expect(pending.complete).toBe(false);
		expect(pending.candidates).toHaveLength(20);
	},
);

postgresTest(
	"expired attached checkout stays discoverable and concurrent restart cannot supersede it",
	async () => {
		const f = await expiredAttachedFixture();
		const before = required(await f.repository.get("org", "intent"));
		const eventsBefore = await f.repository.events("org", "intent");
		const intentBefore = (
			await sql.unsafe(
				`SELECT status,created_at::text,expires_at::text FROM ${f.schema}.checkout_intents WHERE id='intent'`,
			)
		)[0];
		expect(
			await f.repository.findUnissuedInvalidCartRestart({
				...f.input,
				festivalShortName: "fest",
			}),
		).toBeNull();
		expect(
			await Promise.all([
				f.repository.restartUnissuedInvalidCart(f.input),
				f.repository.restartUnissuedInvalidCart(f.input),
			]),
		).toEqual([null, null]);
		expect(await f.repository.get("org", "intent")).toEqual(before);
		expect(await f.repository.events("org", "intent")).toEqual(eventsBefore);
		expect(
			(
				await sql.unsafe(
					`SELECT status,created_at::text,expires_at::text FROM ${f.schema}.checkout_intents WHERE id='intent'`,
				)
			)[0],
		).toEqual(intentBefore);
		const candidates = await f.checkout.listPendingClassCheckouts(
			"org",
			"customer",
		);
		expect(candidates.complete).toBe(true);
		expect(candidates.candidates).toHaveLength(1);
		expect(candidates.candidates[0].execution?.recoveryReference).toBe(
			before.recoveryReference,
		);
		expect(
			await f.checkout.hasProcessingIntent(
				"org",
				"customer",
				new Date().toISOString(),
			),
		).toBe(true);
		await f.repository.observePayment({
			...f.input,
			shopifyOrderGid: "partial-order",
			approved: false,
		});
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
	},
);

for (const unsafe of [
	"unexpired",
	"running",
	"unknown",
	"needs_review",
	"order",
	"decision",
] as const) {
	postgresTest(`expired attached restart refuses ${unsafe}`, async () => {
		const f = await expiredAttachedFixture();
		if (unsafe === "unexpired")
			await sql.unsafe(
				`UPDATE ${f.schema}.checkout_intents SET expires_at=NOW()+INTERVAL '1 hour' WHERE id='intent'`,
			);
		if (unsafe === "running")
			await sql.unsafe(
				`UPDATE ${f.schema}.class_checkout_executions SET state='running',lease_owner='worker',lease_expires_at=NOW()+INTERVAL '1 hour' WHERE intent_id='intent'`,
			);
		if (unsafe === "unknown")
			await sql.unsafe(
				`UPDATE ${f.schema}.class_checkout_executions SET state='recovery_required',result_code='checkout_creation_unknown' WHERE intent_id='intent'`,
			);
		if (unsafe === "needs_review")
			await sql.unsafe(
				`UPDATE ${f.schema}.checkout_intents SET status='needs_review' WHERE id='intent'`,
			);
		if (unsafe === "order")
			await sql.unsafe(
				`INSERT INTO ${f.schema}.shopify_order_projections (organization_id,shopify_order_gid,correlation_id,created_at,updated_at) VALUES ('org','unpaid-order','correlation',NOW(),NOW())`,
			);
		if (unsafe === "decision")
			await sql.unsafe(
				`INSERT INTO ${f.schema}.membership_validation_decisions (id,organization_id,customer_id,checkout_intent_id,shopify_order_gid,status,created_at,updated_at) VALUES ('pending','org','customer','intent','order','pending_validation',NOW(),NOW())`,
			);
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
	});
}

postgresTest(
	"expired attached restart refuses a stale source when a newer checkout already exists",
	async () => {
		const f = await expiredAttachedFixture();
		await sql.unsafe(`INSERT INTO ${f.schema}.checkout_intents (id,correlation_id,organization_id,customer_id,session_id,idempotency_key,intent_type,shopify_product_gid,shopify_variant_gid,amount,currency_code,status,expires_at)
		VALUES ('new','new-correlation','org','customer','session','new-key','class_entry','product','variant','50.00','USD','creating',NOW()+INTERVAL '1 hour')`);
		await f.repository.prepare({ ...f.input, intentId: "new" });
		expect(await f.repository.restartUnissuedInvalidCart(f.input)).toBeNull();
		expect(await f.repository.get("org", "intent")).toMatchObject({
			state: "completed",
		});
	},
);

function makeRecoveryDeps(
	checkout: PostgresCheckoutRepository,
	createCart = mock(async () => ({ shopifyCartId: "gid://shopify/Cart/2" })),
): { deps: RecoveryOpsDeps; createCart: typeof createCart } {
	const deps: RecoveryOpsDeps = {
		organizations: {} as RecoveryOpsDeps["organizations"],
		catalog: {} as RecoveryOpsDeps["catalog"],
		customers: {} as RecoveryOpsDeps["customers"],
		checkout,
		storefront: {
			createCart,
			checkout: async () => ({
				checkoutUrl: "https://festival.myshopify.com/checkouts/c2",
			}),
		},
		failureLogger: silentClassCheckoutFailureLogger,
		now: () => new Date(),
	};
	return { deps, createCart };
}

postgresTest(
	"expired attached running checkout with expired worker lease blocks before sweep without admitting a second cart",
	async () => {
		const f = await expiredAttachedFixture();
		await sql.unsafe(
			`UPDATE ${f.schema}.class_checkout_executions SET state='running', lease_owner='worker', lease_expires_at=NOW()-INTERVAL '5 minutes' WHERE intent_id='intent'`,
		);
		// Do NOT call reapExpired.
		expect(await f.repository.findBlocking("org", "customer")).toMatchObject({
			intentId: "intent",
			checkpoint: "attached",
			state: "running",
		});
		expect(
			(
				await f.checkout.createIntent({
					organizationId: "org",
					customerId: "customer",
					sessionId: "fresh-session",
					idempotencyKey: "fresh-key",
					intentType: "class_entry",
					shopifyProductGid: "product",
					shopifyVariantGid: "variant",
					amount: "50.00",
					currencyCode: "USD",
					expiresAtIso: new Date(Date.now() + 3_600_000).toISOString(),
				})
			).kind,
		).toBe("in_progress");

		const { deps, createCart } = makeRecoveryDeps(f.checkout);
		await expect(
			preflightRecoveryOp(deps, {
				organizationId: "org",
				customerId: "customer",
				sessionId: "fresh-session",
				idempotencyKey: "fresh-key",
				festivalShortName: "fest",
				buyerAccessToken: "buyer-token",
			}),
		).rejects.toBeInstanceOf(ClassCheckoutRecoveryRequiredError);
		expect(createCart).not.toHaveBeenCalled();
	},
);

postgresTest(
	"uncertain create_dispatched checkout with expired worker lease stays blocked before and after reapExpired",
	async () => {
		const f = await fixture();
		const worker = required(
			await f.repository.claim({ ...f.input, owner: "worker" }),
		);
		await f.repository.transition({
			claim: { ...f.input, owner: "worker", generation: worker.generation },
			checkpoint: "create_dispatched",
		});
		await sql.unsafe(
			`UPDATE ${f.schema}.class_checkout_executions SET lease_expires_at=NOW()-INTERVAL '5 minutes' WHERE intent_id='intent'`,
		);

		const freshIntent = {
			organizationId: "org",
			customerId: "customer",
			sessionId: "fresh-session",
			idempotencyKey: "fresh-key",
			intentType: "class_entry" as const,
			shopifyProductGid: "product",
			shopifyVariantGid: "variant",
			amount: "50.00",
			currencyCode: "USD",
			expiresAtIso: new Date(Date.now() + 3_600_000).toISOString(),
		};

		// Before reapExpired
		expect(await f.repository.findBlocking("org", "customer")).toMatchObject({
			intentId: "intent",
			checkpoint: "create_dispatched",
			state: "running",
		});
		expect(await f.repository.claim({ ...f.input, owner: "retry" })).toBeNull();
		expect((await f.checkout.createIntent(freshIntent)).kind).toBe(
			"in_progress",
		);

		// After reapExpired
		expect(await f.repository.reapExpired("org")).toBe(1);
		const reaped = required(await f.repository.get("org", "intent"));
		expect(reaped).toMatchObject({
			checkpoint: "create_dispatched",
			state: "recovery_required",
			resultCode: "checkout_creation_unknown",
		});
		expect(await f.repository.findBlocking("org", "customer")).toMatchObject({
			intentId: "intent",
			state: "recovery_required",
			resultCode: "checkout_creation_unknown",
		});
		expect((await f.checkout.createIntent(freshIntent)).kind).toBe(
			"in_progress",
		);
		await expect(
			f.repository.resolve({
				...f.input,
				expectedGeneration: reaped.generation,
				actorId: "admin",
				reason: "Attempt retry without provider evidence",
				action: "retry_pre_dispatch",
			}),
		).rejects.toMatchObject({
			status: 409,
			code: "checkout_recovery_evidence_required",
		});
	},
);

postgresTest(
	"resolved separate-key blocker reports submissionMatched false for another key and allows a fresh checkout",
	async () => {
		const f = await expiredAttachedFixture();
		const record = required(await f.repository.get("org", "intent"));
		await sql.unsafe(
			`UPDATE ${f.schema}.checkout_intents SET status='approved' WHERE id='intent'`,
		);

		const { deps } = makeRecoveryDeps(f.checkout);
		const separateKeyStatus = await recoveryStatusOp(deps, {
			organizationId: "org",
			customerId: "customer",
			sessionId: "session",
			recoveryReference: record.recoveryReference,
			idempotencyKey: "other-key",
			festivalShortName: "fest",
		});
		expect(separateKeyStatus).toMatchObject({
			status: "resolved",
			submissionMatched: false,
		});

		const matchingKeyStatus = await recoveryStatusOp(deps, {
			organizationId: "org",
			customerId: "customer",
			sessionId: "session",
			recoveryReference: record.recoveryReference,
			idempotencyKey: "key",
			festivalShortName: "fest",
		});
		expect(matchingKeyStatus).toMatchObject({
			status: "resolved",
			submissionMatched: true,
		});

		expect(
			(
				await f.checkout.createIntent({
					organizationId: "org",
					customerId: "customer",
					sessionId: "fresh-session",
					idempotencyKey: "other-key",
					intentType: "class_entry",
					shopifyProductGid: "product",
					shopifyVariantGid: "variant",
					amount: "50.00",
					currencyCode: "USD",
					expiresAtIso: new Date(Date.now() + 3_600_000).toISOString(),
				})
			).kind,
		).toBe("created");
	},
);
