import { randomUUID } from "node:crypto";
import type { composeAppDependencies } from "../src/app.js";
import { CUSTOMER_SESSION_COOKIE } from "../src/customer/customer-account-service.js";
import { type BurstUser, SAMPLE_PIECE } from "./perf-prelaunch-burst-seed.js";
import {
	type BurstOutcomeKind,
	classifyBurstOutcome,
	computeMetricStats,
	renderStatusBreakdown,
} from "./perf-scenario-helpers.js";

export const PUBLIC_ORIGIN = "https://burst.artsfestival.test";

export interface RequestRecord {
	cohort: string;
	status: number;
	latencyMs: number;
	outcome: BurstOutcomeKind;
	bodyText: string;
}

export interface CohortContext {
	baseUrl: string;
	orgId: string;
	orgSlug: string;
	festivalId: string;
	festivalShortName: string;
	divisionId: string;
	teacherId: string;
	busiestOpenId: string;
	contendedLastSeatId: string;
	waitlistFullId: string;
	ensembleJoinCode: string;
	regService: Awaited<
		ReturnType<typeof composeAppDependencies>
	>["classCheckout"]["classRegistrationService"];
	record: (r: RequestRecord) => void;
}

export interface DoubleClickKey {
	customerId: string;
	idempotencyKey: string;
}

const sleep = (ms: number) =>
	ms > 0
		? new Promise((resolve) => setTimeout(resolve, ms))
		: Promise.resolve();
const jitter = (maxMs: number) => Math.floor(Math.random() * maxMs);

const headersFor = (u: BurstUser, idempotencyKey?: string) => ({
	Origin: PUBLIC_ORIGIN,
	Cookie: `${CUSTOMER_SESSION_COOKIE}=${u.sessionId}`,
	"X-CSRF-Token": u.csrfToken,
	"Content-Type": "application/json",
	...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
});

const FETCH_TIMEOUT_MS = 30_000;
const CONFIRM_PAYMENT_TIMEOUT_MS = 30_000;
function parseRampMs(raw: string | undefined): number {
	const trimmed = raw?.trim();
	if (!trimmed) return 15000;
	const parsed = Number(trimmed);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : 15000;
}

const RAMP_MS = parseRampMs(process.env.COHORT_RAMP_MS);

function withTimeout<T>(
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
	return Promise.race([promise, timeout]).finally(() => {
		if (timer !== undefined) clearTimeout(timer);
	});
}

function withCohortLog<T>(cohort: string, promise: Promise<T>): Promise<T> {
	const t0 = performance.now();
	return promise.then(
		(value) => {
			console.log(
				`[cohort:${cohort}] finished in ${(performance.now() - t0).toFixed(0)}ms`,
			);
			return value;
		},
		(err) => {
			console.error(
				`[cohort:${cohort}] rejected in ${(performance.now() - t0).toFixed(0)}ms:`,
				err instanceof Error ? err.message : String(err),
			);
			throw err;
		},
	);
}

async function timedFetch(
	ctx: CohortContext,
	cohort: string,
	url: string,
	init: RequestInit,
	expectedConflicts: readonly RegExp[] = [],
) {
	const t0 = performance.now();
	try {
		const res = await fetch(url, {
			...init,
			signal: init.signal ?? AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		const bodyText = await res.text();
		const latencyMs = performance.now() - t0;
		ctx.record({
			cohort,
			status: res.status,
			latencyMs,
			outcome: classifyBurstOutcome(res.status, bodyText, expectedConflicts),
			bodyText,
		});
		return { status: res.status, bodyText, latencyMs };
	} catch (err) {
		const latencyMs = performance.now() - t0;
		const bodyText =
			err instanceof Error ? `${err.name}: ${err.message}` : String(err);
		ctx.record({
			cohort,
			status: 0,
			latencyMs,
			outcome: "unexpected_error",
			bodyText,
		});
		return { status: 0, bodyText, latencyMs };
	}
}

function parseJsonSafe<T>(text: string): T | null {
	try {
		return JSON.parse(text) as T;
	} catch {
		return null;
	}
}

const checkoutBody = (ctx: CohortContext, classId: string, u: BurstUser) =>
	JSON.stringify({
		festivalClassId: classId,
		childId: u.childId,
		teacherId: ctx.teacherId,
		pieces: [SAMPLE_PIECE],
	});

const confirmPayment = async (
	ctx: CohortContext,
	cohort: string,
	classId: string,
	u: BurstUser,
	orderTag: string,
): Promise<boolean> => {
	const t0 = performance.now();
	try {
		await withTimeout(
			ctx.regService.confirmVerifiedPayment({
				organizationId: ctx.orgId,
				festivalId: ctx.festivalId,
				festivalClassId: classId,
				parentCustomerId: u.customerId,
				childId: u.childId,
				shopifyOrderGid: `gid://shopify/Order/${orderTag}`,
				shopifyOrderLineGid: `gid://shopify/LineItem/${orderTag}`,
				paidAmountCents: 4500,
				paidCurrencyCode: "USD",
				actor: { actorType: "system", actorId: "webhook" },
			}),
			CONFIRM_PAYMENT_TIMEOUT_MS,
			`confirmPayment(${orderTag})`,
		);
		return true;
	} catch (err) {
		const latencyMs = performance.now() - t0;
		const bodyText =
			err instanceof Error ? `${err.name}: ${err.message}` : String(err);
		ctx.record({
			cohort,
			status: 0,
			latencyMs,
			outcome: "unexpected_error",
			bodyText,
		});
		return false;
	}
};

export function runFastBuyers(ctx: CohortContext, users: BurstUser[]) {
	const name = "1_fast_buyers";
	const festBase = `${ctx.baseUrl}/api/organizations/${ctx.orgSlug}/customer/festivals/${ctx.festivalShortName}`;
	return withCohortLog(
		name,
		Promise.all(
			users.map(async (u) => {
				await sleep(jitter(RAMP_MS));
				const eligibleUrl = `${festBase}/registration/eligible-classes?childId=${encodeURIComponent(u.childId)}&divisionId=${encodeURIComponent(ctx.divisionId)}&teacherId=${encodeURIComponent(ctx.teacherId)}`;
				await timedFetch(ctx, name, eligibleUrl, { headers: headersFor(u) });
				const checkout = await timedFetch(
					ctx,
					name,
					`${festBase}/registration/checkout`,
					{
						method: "POST",
						headers: headersFor(u, randomUUID()),
						body: checkoutBody(ctx, ctx.busiestOpenId, u),
					},
				);
				if (checkout.status === 200)
					await confirmPayment(
						ctx,
						name,
						ctx.busiestOpenId,
						u,
						`fast-${u.idx}`,
					);
				await timedFetch(
					ctx,
					name,
					`${festBase}/registration/class-registrations`,
					{ headers: headersFor(u) },
				);
			}),
		),
	);
}

export function runDoubleClickCohort(
	ctx: CohortContext,
	users: BurstUser[],
	recordedKeys: DoubleClickKey[],
) {
	const name = "2_double_click";
	const custBase = `${ctx.baseUrl}/api/organizations/${ctx.orgSlug}/customer`;
	const festBase = `${custBase}/festivals/${ctx.festivalShortName}`;
	const conflicts = [
		/idempotency|in_progress|already|conflict|pending_checkout_exists/i,
	];
	return withCohortLog(
		name,
		Promise.all(
			users.map(async (u) => {
				await sleep(jitter(RAMP_MS));
				const idemKey = randomUUID();
				recordedKeys.push({
					customerId: u.customerId,
					idempotencyKey: idemKey,
				});
				const init = {
					method: "POST",
					headers: headersFor(u, idemKey),
					body: checkoutBody(ctx, ctx.busiestOpenId, u),
				};
				await Promise.all([
					timedFetch(
						ctx,
						name,
						`${festBase}/registration/checkout`,
						init,
						conflicts,
					),
					timedFetch(
						ctx,
						name,
						`${festBase}/registration/checkout`,
						init,
						conflicts,
					),
				]);
				await timedFetch(ctx, name, `${custBase}/pending-checkout`, {
					headers: headersFor(u),
				});
				await timedFetch(
					ctx,
					name,
					`${festBase}/registration/class-registrations`,
					{ headers: headersFor(u) },
				);
				await timedFetch(
					ctx,
					name,
					`${festBase}/registration/checkout`,
					init,
					conflicts,
				);
			}),
		),
	);
}

export function runAbandonersCohort(ctx: CohortContext, users: BurstUser[]) {
	const name = "3_abandon_resume_restart";
	const custBase = `${ctx.baseUrl}/api/organizations/${ctx.orgSlug}/customer`;
	const festBase = `${custBase}/festivals/${ctx.festivalShortName}`;
	let completed = 0;
	return withCohortLog(
		name,
		Promise.all(
			users.map(async (u, i) => {
				await sleep(jitter(RAMP_MS));
				const checkoutRes = await timedFetch(
					ctx,
					name,
					`${festBase}/registration/checkout`,
					{
						method: "POST",
						headers: headersFor(u, randomUUID()),
						body: checkoutBody(ctx, ctx.busiestOpenId, u),
					},
				);
				await sleep(200 + jitter(300));
				const pending = await timedFetch(
					ctx,
					name,
					`${custBase}/pending-checkout`,
					{ headers: headersFor(u) },
				);
				if (i < Math.floor(users.length / 2)) {
					const ref = parseJsonSafe<{
						checkout?: { recoveryReference?: string };
					}>(pending.bodyText)?.checkout?.recoveryReference;
					if (ref) {
						await timedFetch(
							ctx,
							name,
							`${custBase}/pending-checkout/${encodeURIComponent(ref)}/resume`,
							{ method: "POST", headers: headersFor(u, randomUUID()) },
							[/resume|recovery|pending|paid|completed|conflict|invalid|not_/i],
						);
					}
				} else {
					const restartGet = await timedFetch(
						ctx,
						name,
						`${festBase}/registration/checkout/restart`,
						{ headers: headersFor(u) },
					);
					const ref = parseJsonSafe<{ recoveryReference?: string | null }>(
						restartGet.bodyText,
					)?.recoveryReference;
					if (ref) {
						await timedFetch(
							ctx,
							name,
							`${festBase}/registration/checkout/restart`,
							{
								method: "POST",
								headers: headersFor(u),
								body: JSON.stringify({ recoveryReference: ref }),
							},
							[/restart|recovery|not_|conflict|invalid/i],
						);
					}
				}
				if (i < Math.ceil(users.length / 2) && checkoutRes.status === 200)
					await confirmPayment(
						ctx,
						name,
						ctx.busiestOpenId,
						u,
						`abandon-${u.idx}`,
					);
				completed += 1;
				if (completed === users.length) {
					console.log(
						`[cohort:${name}] completed ${completed}/${users.length} users`,
					);
				}
			}),
		),
	);
}

export function runLastSeatCohort(ctx: CohortContext, users: BurstUser[]) {
	const name = "4_last_seat_contention";
	const url = `${ctx.baseUrl}/api/organizations/${ctx.orgSlug}/customer/festivals/${ctx.festivalShortName}/registration/checkout`;
	const conflicts = [
		/sold_out|SOLD_OUT|class_capacity_full|capacity|checkout_attachment_incomplete/i,
	];
	let confirmed = 0;
	return withCohortLog(
		name,
		Promise.all(
			users.map(async (u) => {
				await sleep(jitter(RAMP_MS));
				const res = await timedFetch(
					ctx,
					name,
					url,
					{
						method: "POST",
						headers: headersFor(u, randomUUID()),
						body: checkoutBody(ctx, ctx.contendedLastSeatId, u),
					},
					conflicts,
				);
				if (res.status === 200 && confirmed < 5) {
					confirmed += 1;
					await confirmPayment(
						ctx,
						name,
						ctx.contendedLastSeatId,
						u,
						`last-seat-${u.idx}`,
					);
				}
			}),
		),
	);
}

export function runWaitlistCohort(ctx: CohortContext, users: BurstUser[]) {
	const name = "5_waitlist_churn";
	const festBase = `${ctx.baseUrl}/api/organizations/${ctx.orgSlug}/customer/festivals/${ctx.festivalShortName}`;
	const wlUrl = `${festBase}/classes/${encodeURIComponent(ctx.waitlistFullId)}/waitlist`;
	const conflicts = [/waitlist|already|duplicate|not found|capacity/i];
	return withCohortLog(
		name,
		Promise.all(
			users.map(async (u, i) => {
				await sleep(jitter(RAMP_MS));
				const body = JSON.stringify({
					childId: u.childId,
					parentName: `Parent ${u.idx}`,
					parentEmail: `parent.${u.idx}@burst.test`,
					parentPhone: "+15555550199",
					staffAccessConsent: true,
				});
				await timedFetch(
					ctx,
					name,
					wlUrl,
					{ method: "POST", headers: headersFor(u), body },
					conflicts,
				);
				if (i < Math.floor((users.length * 3) / 8)) {
					await timedFetch(
						ctx,
						name,
						`${wlUrl}/withdraw`,
						{
							method: "POST",
							headers: headersFor(u),
							body: JSON.stringify({ childId: u.childId }),
						},
						conflicts,
					);
					if (i < Math.floor((users.length * 3) / 16)) {
						await timedFetch(
							ctx,
							name,
							wlUrl,
							{ method: "POST", headers: headersFor(u), body },
							conflicts,
						);
					}
				}
				await timedFetch(ctx, name, `${festBase}/waitlist`, {
					headers: headersFor(u),
				});
			}),
		),
	);
}

export function runWithdrawCohort(ctx: CohortContext, users: BurstUser[]) {
	const name = "6_post_reg_withdrawals";
	const custBase = `${ctx.baseUrl}/api/organizations/${ctx.orgSlug}/customer`;
	const festBase = `${custBase}/festivals/${ctx.festivalShortName}`;
	return withCohortLog(
		name,
		Promise.all(
			users.map(async (u) => {
				await sleep(jitter(RAMP_MS));
				const checkout = await timedFetch(
					ctx,
					name,
					`${festBase}/registration/checkout`,
					{
						method: "POST",
						headers: headersFor(u, randomUUID()),
						body: checkoutBody(ctx, ctx.busiestOpenId, u),
					},
				);
				if (checkout.status !== 200) return;
				await confirmPayment(
					ctx,
					name,
					ctx.busiestOpenId,
					u,
					`withdraw-${u.idx}`,
				);
				const listRes = await timedFetch(
					ctx,
					name,
					`${festBase}/registration/class-registrations`,
					{ headers: headersFor(u) },
				);
				const regId = parseJsonSafe<{
					registrations?: Array<{ entitlement?: { id?: string } }>;
				}>(listRes.bodyText)?.registrations?.[0]?.entitlement?.id;
				if (!regId) {
					ctx.record({
						cohort: name,
						status: listRes.status,
						latencyMs: listRes.latencyMs,
						outcome: "unexpected_error",
						bodyText: `Withdraw user ${u.customerId} missing registration ID (checkoutStatus=${checkout.status}, listStatus=${listRes.status}, listBody=${listRes.bodyText.slice(0, 160)})`,
					});
					return;
				}
				await timedFetch(
					ctx,
					name,
					`${custBase}/class-registrations/${encodeURIComponent(regId)}/withdraw`,
					{
						method: "POST",
						headers: headersFor(u),
						body: JSON.stringify({ reason: "schedule conflict" }),
					},
				);
			}),
		),
	);
}

export function runEnsembleCohort(ctx: CohortContext, users: BurstUser[]) {
	const name = "7_ensemble_contention";
	const url = `${ctx.baseUrl}/api/organizations/${ctx.orgSlug}/customer/festivals/${ctx.festivalShortName}/ensembles/join`;
	const conflicts = [/maximum|performers|ensemble/i];
	return withCohortLog(
		name,
		Promise.all(
			users.map(async (u) => {
				await sleep(jitter(RAMP_MS));
				await timedFetch(
					ctx,
					name,
					url,
					{
						method: "POST",
						headers: headersFor(u),
						body: JSON.stringify({
							joinCode: ctx.ensembleJoinCode,
							childId: u.childId,
						}),
					},
					conflicts,
				);
			}),
		),
	);
}

export function summarizeRecords(
	title: string,
	wallMs: number,
	records: readonly RequestRecord[],
) {
	const stats = computeMetricStats(
		records.map((r) => r.latencyMs),
		records.map((r) => r.status),
		wallMs,
	);
	const successes = records.filter((r) => r.outcome === "success").length;
	const expectedConflicts = records.filter(
		(r) => r.outcome === "expected_conflict",
	).length;
	const unexpectedErrors = records.filter(
		(r) => r.outcome === "unexpected_error",
	);
	console.log(`\n=== ${title} ===`);
	console.log(
		JSON.stringify(
			{
				totalRequests: stats.totalRequests,
				wallTimeMs: Number(wallMs.toFixed(1)),
				throughputReqPerSec: Number(stats.throughput.toFixed(1)),
				p50Ms: Number(stats.p50.toFixed(1)),
				p90Ms: Number(stats.p90.toFixed(1)),
				p95Ms: Number(stats.p95.toFixed(1)),
				p99Ms: Number(stats.p99.toFixed(1)),
				maxMs: Number(stats.max.toFixed(1)),
				successes,
				expectedConflicts,
				unexpectedErrors: unexpectedErrors.length,
			},
			null,
			2,
		),
	);
	console.log(renderStatusBreakdown(stats.statusCounts, stats.totalRequests));
	if (unexpectedErrors.length > 0) {
		console.log(
			"Sample unexpected errors:",
			unexpectedErrors.slice(0, 5).map((e) => ({
				cohort: e.cohort,
				status: e.status,
				snippet: e.bodyText.slice(0, 200),
			})),
		);
	}
	const http500Errors = records.filter((r) => r.status === 500);
	if (http500Errors.length > 0) {
		console.log(
			"Sample HTTP 500 responses:",
			http500Errors.slice(0, 5).map((e) => ({
				cohort: e.cohort,
				status: e.status,
				snippet: e.bodyText.slice(0, 200),
			})),
		);
	}
	return { stats, successes, expectedConflicts, unexpectedErrors };
}
