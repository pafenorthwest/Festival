import { randomUUID } from "node:crypto";
import { sql } from "bun";
import { composeAppDependencies } from "../src/app.js";
import type { AuthVerifier } from "../src/auth/types.js";
import {
	ClassCheckoutService,
	type ClassCheckoutStorefront,
} from "../src/checkout/class-checkout-service.js";
import {
	bindDomainCacheInvalidators,
	buildRuntimeApp,
} from "../src/composition/runtime.js";
import type { AppEnv } from "../src/config/env.js";
import { silentClassCheckoutFailureLogger } from "../src/domains/class-checkout/index.js";
import { PendingClassCheckoutService } from "../src/domains/class-checkout/pending-class-checkout-service.js";
import {
	initializePostgresSchema,
	provisionPostgresTestSchema,
} from "../src/repo/postgres-schema.js";
import { ShopifySecretKeyring } from "../src/shopify/encryption.js";
import {
	type CohortContext,
	type DoubleClickKey,
	PUBLIC_ORIGIN,
	type RequestRecord,
	runAbandonersCohort,
	runDoubleClickCohort,
	runEnsembleCohort,
	runFastBuyers,
	runLastSeatCohort,
	runWaitlistCohort,
	runWithdrawCohort,
	summarizeRecords,
} from "./perf-jan12-realistic-cohorts.js";
import { seedExtraUsersAndWaitlistClass } from "./perf-jan12-realistic-seed.js";
import {
	SHOP_DOMAIN,
	seedBurstEnvironment,
} from "./perf-prelaunch-burst-seed.js";

const AES_KEY = Buffer.alloc(32, 17).toString("base64");
const COHORT_NAMES = [
	"1_fast_buyers",
	"2_double_click",
	"3_abandon_resume_restart",
	"4_last_seat_contention",
	"5_waitlist_churn",
	"6_post_reg_withdrawals",
	"7_ensemble_contention",
] as const;

let stubCartSeq = 0;
const nextStubCart = async () => {
	stubCartSeq += 1;
	return { shopifyCartId: `gid://shopify/Cart/jan12-${stubCartSeq}` };
};

function makeStubStorefront(): ClassCheckoutStorefront {
	return {
		createCart: nextStubCart,
		async checkout(input) {
			const tail = input.shopifyCartId.split("/").pop() ?? "1";
			return { checkoutUrl: `https://${SHOP_DOMAIN}/checkouts/${tail}` };
		},
	};
}

const POST_DB_CHECKS_TIMEOUT_MS = 30_000;

async function runWithTimeout<T>(
	promise: Promise<T>,
	timeoutMs: number,
	label: string,
): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			reject(new Error(`${label} timed out after ${timeoutMs}ms`));
		}, timeoutMs);
	});
	promise.catch(() => undefined);
	return Promise.race([promise, timeout]).finally(() => {
		if (timer !== undefined) clearTimeout(timer);
	});
}

async function runInvariantQuery<T>(
	label: string,
	query: Promise<T>,
): Promise<T> {
	const t0 = performance.now();
	console.log(`[post-check] start ${label}`);
	const result = await query;
	console.log(
		`[post-check] done ${label} (${(performance.now() - t0).toFixed(0)}ms)`,
	);
	return result;
}

async function runPostScenarioDbChecks(params: {
	schema: string;
	orgId: string;
	contendedClassId: string;
	waitlistFullClassId: string;
	ensembleGroupId: string;
	doubleClickKeys: readonly DoubleClickKey[];
}) {
	const {
		schema,
		orgId,
		contendedClassId,
		waitlistFullClassId,
		ensembleGroupId,
		doubleClickKeys,
	} = params;
	const dcCustomers = doubleClickKeys.map((k) => k.customerId);
	const dcKeys = doubleClickKeys.map((k) => k.idempotencyKey);

	const [
		dupRegs,
		stranded,
		contendedRegs,
		waitlistFullRegs,
		ensembleMembers,
		dupDcIntents,
		withdrawnRegs,
	] = await Promise.all([
		runInvariantQuery(
			"duplicateActiveRegistrations",
			sql.unsafe(
				`SELECT festival_class_id, child_id, COUNT(*)::int AS cnt
				 FROM ${schema}.class_registrations
				 WHERE organization_id = $1 AND state NOT IN ('withdrawn', 'discarded')
				 GROUP BY festival_class_id, child_id HAVING COUNT(*) > 1`,
				[orgId],
			),
		),
		runInvariantQuery(
			"strandedCreatingIntents",
			sql.unsafe(
				`SELECT COUNT(*)::int AS cnt
				 FROM ${schema}.checkout_intents i
				 LEFT JOIN ${schema}.class_checkout_executions e
					ON e.organization_id = i.organization_id AND e.intent_id = i.id
				 WHERE i.organization_id = $1 AND i.status = 'creating' AND i.cart_reference IS NULL
					AND e.state IS DISTINCT FROM 'recovery_required'`,
				[orgId],
			),
		),
		runInvariantQuery(
			"contendedRegisteredCount",
			sql.unsafe(
				`SELECT COUNT(*)::int AS cnt FROM ${schema}.class_registrations
				 WHERE organization_id = $1 AND festival_class_id = $2 AND state = 'registered'`,
				[orgId, contendedClassId],
			),
		),
		runInvariantQuery(
			"waitlistFullRegisteredCount",
			sql.unsafe(
				`SELECT COUNT(*)::int AS cnt FROM ${schema}.class_registrations
				 WHERE organization_id = $1 AND festival_class_id = $2 AND state = 'registered'`,
				[orgId, waitlistFullClassId],
			),
		),
		runInvariantQuery(
			"ensembleActiveMembers",
			sql.unsafe(
				`SELECT COUNT(*)::int AS cnt FROM ${schema}.ensemble_group_members
				 WHERE organization_id = $1 AND ensemble_group_id = $2 AND status = 'active'`,
				[orgId, ensembleGroupId],
			),
		),
		runInvariantQuery(
			"duplicateDoubleClickIntents",
			sql.unsafe(
				`SELECT i.customer_id, i.idempotency_key, COUNT(*)::int AS cnt
				 FROM ${schema}.checkout_intents i
				 INNER JOIN UNNEST($2::text[], $3::text[]) AS k(cid, ikey)
					ON i.customer_id = k.cid AND i.idempotency_key = k.ikey
				 WHERE i.organization_id = $1
				 GROUP BY i.customer_id, i.idempotency_key HAVING COUNT(*) > 1`,
				[orgId, sql.array(dcCustomers, "text"), sql.array(dcKeys, "text")],
			),
		),
		runInvariantQuery(
			"withdrawnRegistrations",
			sql.unsafe(
				`SELECT COUNT(*)::int AS cnt FROM ${schema}.class_registrations
				 WHERE organization_id = $1 AND state = 'withdrawn'`,
				[orgId],
			),
		),
	]);

	const summary = {
		duplicateActiveRegistrations: dupRegs.length,
		strandedCreatingIntents: Number(stranded[0]?.cnt ?? 0),
		contendedRegisteredCount: Number(contendedRegs[0]?.cnt ?? 0),
		waitlistFullRegisteredCount: Number(waitlistFullRegs[0]?.cnt ?? 0),
		ensembleActiveMembers: Number(ensembleMembers[0]?.cnt ?? 0),
		duplicateDoubleClickIntents: dupDcIntents.length,
		withdrawnRegistrations: Number(withdrawnRegs[0]?.cnt ?? 0),
	};
	console.log("\n=== Post-Scenario DB Invariant Checks ===");
	console.log(JSON.stringify(summary, null, 2));

	if (summary.duplicateActiveRegistrations > 0) {
		throw new Error("Duplicate active registrations detected.");
	}
	if (summary.strandedCreatingIntents > 0) {
		throw new Error("Stranded creating checkout intents detected.");
	}
	if (summary.contendedRegisteredCount > 5) {
		throw new Error("Contended class exceeded capacity=5.");
	}
	if (summary.waitlistFullRegisteredCount > 1) {
		throw new Error("Waitlist-full class exceeded capacity=1.");
	}
	if (summary.ensembleActiveMembers > 6) {
		throw new Error("Ensemble exceeded maximumPerformers=6.");
	}
	if (summary.duplicateDoubleClickIntents > 0) {
		throw new Error("Duplicate double-click checkout intents detected.");
	}
	if (summary.withdrawnRegistrations === 0) {
		throw new Error("Expected withdrawn registrations > 0.");
	}
}

async function main() {
	const schema = `it_perf_burst_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
	const poolMax = Number(process.env.DB_POOL_MAX ?? "80");
	if (sql.options) sql.options.max = poolMax;
	const tStart = performance.now();
	const mark = (msg: string) =>
		console.log(`[+${(performance.now() - tStart).toFixed(0)}ms] ${msg}`);
	const keyring = ShopifySecretKeyring.fromEnvironment(
		JSON.stringify({ k1: AES_KEY }),
		"k1",
	);
	if (!keyring) throw new Error("Failed to initialize keyring.");

	let fetchHandler: (req: Request) => Promise<Response> | Response = () =>
		new Response("Not ready", { status: 503 });
	const server = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		fetch: (req) => fetchHandler(req),
	});
	const baseUrl = `http://127.0.0.1:${server.port}`;

	let stopReaper: (() => Promise<void>) | undefined;
	let drain: (() => Promise<void>) | undefined;

	try {
		mark(`provisioning schema ${schema} (poolMax=${poolMax})`);
		await provisionPostgresTestSchema(schema);
		await initializePostgresSchema(schema);
		mark("schema initialized");

		const env: AppEnv = {
			port: server.port ?? 0,
			databaseUrl: process.env.DATABASE_URL,
			databaseSchema: schema,
			databasePoolMax: poolMax,
			festivalSecretKeysJson: JSON.stringify({ k1: AES_KEY }),
			festivalActiveSecretKeyId: "k1",
			allowedApiOrigins: [PUBLIC_ORIGIN],
			publicOrigin: PUBLIC_ORIGIN,
			trustProxyHeaders: false,
		};
		const dummyAuth: AuthVerifier = {
			async verify() {
				throw new Error("Admin auth unused in customer scenario.");
			},
		};
		const stubStorefront = makeStubStorefront();
		const deps = await composeAppDependencies(
			{ env, authVerifier: dummyAuth },
			env,
		);
		const customerRepo = deps.customerIdentity.customerAccountRepository;
		if (!customerRepo) {
			throw new Error("CustomerAccountRepository is required.");
		}
		deps.classCheckout.classCheckoutService = new ClassCheckoutService(
			deps.tenantOrg.repository,
			customerRepo,
			deps.classCheckout.checkoutRepository,
			stubStorefront,
			deps.commerceProjection.commerceRepository,
			undefined,
			silentClassCheckoutFailureLogger,
			deps.catalogRepertoire.repertoireRepository,
			deps.classCheckout.classRegistrationRepository,
			deps.classCheckout.ensembleRegistrationRepository,
		);
		deps.classCheckout.pendingClassCheckoutService =
			new PendingClassCheckoutService({
				checkout: deps.classCheckout.checkoutRepository,
				organizations: deps.tenantOrg.repository,
				catalog: deps.tenantOrg.repository,
				customers: customerRepo,
				storefront: {
					createCart: nextStubCart,
					checkout: (i) => stubStorefront.checkout(i),
				},
				orders: {
					async listCustomerOrders() {
						return { orders: [], complete: true };
					},
				},
			});
		bindDomainCacheInvalidators(deps);
		const runtime = buildRuntimeApp(deps);
		stopReaper = runtime.stopReaper;
		drain = runtime.drain;
		fetchHandler = runtime.app.fetch;

		const seeded = await seedBurstEnvironment(schema, deps, keyring);
		const extra = await seedExtraUsersAndWaitlistClass(
			schema,
			deps,
			keyring,
			seeded.org.id,
			seeded.festival.id,
			seeded.division.id,
		);
		const allUsers = [...seeded.users, ...extra.extraUsers];
		mark(
			`seeded ${allUsers.length} users + busiest-open + contended-last-seat + waitlist-full + ensemble-cap-6`,
		);

		const records: RequestRecord[] = [];
		const doubleClickKeys: DoubleClickKey[] = [];
		const ctx: CohortContext = {
			baseUrl,
			orgId: seeded.org.id,
			orgSlug: seeded.org.slug,
			festivalId: seeded.festival.id,
			festivalShortName: seeded.festival.shortName,
			divisionId: seeded.division.id,
			teacherId: seeded.teacherId,
			busiestOpenId: seeded.busiestOpen.id,
			contendedLastSeatId: seeded.contendedLastSeat.id,
			waitlistFullId: extra.waitlistFull.id,
			ensembleJoinCode: seeded.ensembleDraft.joinCode,
			regService: deps.classCheckout.classRegistrationService,
			record: (r) => records.push(r),
		};

		mark("starting 7 concurrent cohorts (600 users)");
		const tRun = performance.now();
		const cohortPromises: Array<[string, Promise<unknown>]> = [
			["1_fast_buyers", runFastBuyers(ctx, allUsers.slice(0, 180))],
			[
				"2_double_click",
				runDoubleClickCohort(ctx, allUsers.slice(180, 300), doubleClickKeys),
			],
			[
				"3_abandon_resume_restart",
				runAbandonersCohort(ctx, allUsers.slice(300, 390)),
			],
			[
				"4_last_seat_contention",
				runLastSeatCohort(ctx, allUsers.slice(390, 450)),
			],
			["5_waitlist_churn", runWaitlistCohort(ctx, allUsers.slice(450, 530))],
			[
				"6_post_reg_withdrawals",
				runWithdrawCohort(ctx, allUsers.slice(530, 560)),
			],
			[
				"7_ensemble_contention",
				runEnsembleCohort(ctx, allUsers.slice(560, 600)),
			],
		];
		const settled = await Promise.allSettled(cohortPromises.map(([, p]) => p));
		const cohortFailures = settled.flatMap((res, idx) =>
			res.status === "rejected"
				? [
						{
							cohort: cohortPromises[idx]?.[0] ?? String(idx),
							reason: res.reason,
						},
					]
				: [],
		);
		if (cohortFailures.length > 0) {
			console.error("Cohort failures:", cohortFailures);
			throw new Error(
				`${cohortFailures.length} cohort(s) rejected: ${cohortFailures.map((f) => `${f.cohort}: ${f.reason instanceof Error ? f.reason.message : String(f.reason)}`).join("; ")}`,
			);
		}
		const totalWallMs = performance.now() - tRun;

		for (const name of COHORT_NAMES) {
			const group = records.filter((r) => r.cohort === name);
			const summary = summarizeRecords(`Cohort ${name}`, totalWallMs, group);
			if (summary.stats.p95 > 2500) {
				console.warn(
					`[P95 WARNING] Cohort ${name} p95=${summary.stats.p95.toFixed(1)}ms > 2500ms`,
				);
			}
		}
		const aggregate = summarizeRecords(
			"Global Aggregate (All 7 Cohorts / 600 Users)",
			totalWallMs,
			records,
		);
		if (aggregate.stats.p95 > 2500) {
			console.warn(
				`[P95 WARNING] Aggregate p95=${aggregate.stats.p95.toFixed(1)}ms > 2500ms`,
			);
		}

		mark("starting post-scenario DB invariant checks");
		await runWithTimeout(
			runPostScenarioDbChecks({
				schema,
				orgId: seeded.org.id,
				contendedClassId: seeded.contendedLastSeat.id,
				waitlistFullClassId: extra.waitlistFull.id,
				ensembleGroupId: seeded.ensembleDraft.ensembleGroupId,
				doubleClickKeys,
			}),
			POST_DB_CHECKS_TIMEOUT_MS,
			"runPostScenarioDbChecks",
		);
		mark("finished post-scenario DB invariant checks");

		if (aggregate.unexpectedErrors.length > 0) {
			console.error(
				`\n[SCENARIO FAILED] unexpectedErrors=${aggregate.unexpectedErrors.length}`,
			);
			process.exitCode = 1;
		}
	} finally {
		try {
			await stopReaper?.();
		} catch (err) {
			console.error("[teardown] stopReaper failed:", err);
		}
		try {
			await drain?.();
		} catch (err) {
			console.error("[teardown] drain failed:", err);
		}
		try {
			server.stop(true);
		} catch (err) {
			console.error("[teardown] server.stop failed:", err);
		}
		try {
			await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
		} catch (err) {
			console.error(`[teardown] DROP SCHEMA ${schema} failed:`, err);
		}
		try {
			await sql.close({ timeout: 5 });
		} catch (err) {
			console.error("[teardown] sql.close({ timeout: 5 }) failed:", err);
			try {
				await sql.close();
			} catch (fallbackErr) {
				console.error("[teardown] sql.close() fallback failed:", fallbackErr);
			}
		}
	}
}

await main();
