import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type {
	ClassEntitlement,
	CreateClassEntitlementInput,
	RefundEvent,
	RegistrationChangeLog,
} from "@festival/common";
import { sql } from "bun";
import { PostgresClassEntitlementRepository } from "../src/commerce/class-entitlement-repository.js";
import { PostgresMembershipCommerceRepository } from "../src/commerce/postgres-membership-commerce-repository.js";
import {
	DropTransferService,
	type ShopifyRefundProvider,
} from "../src/domains/class-checkout/drop-transfer-service.js";
import type { CheckoutCommerceReadPort } from "../src/domains/class-checkout/ports.js";
import {
	type CreateRefundEventInput,
	type CreateRegistrationChangeLogInput,
	PostgresRegistrationChangeRepository,
	type RegistrationChangeRepository,
	type UpdateRefundEventStatusInput,
} from "../src/domains/class-checkout/registration-change-repository.js";
import type { SqlRunner } from "../src/domains/class-checkout/registration-metadata-queries.js";

const SCHEMA = "test_drop_tx_locks";
const ORG_ID = "org-1";
const FEST_ID = "fest-1";
const CLASS_A = "class-a";
const CLASS_B = "class-b";

function makeEntitlement(
	overrides: Partial<ClassEntitlement> & {
		id: string;
		festivalClassId: string;
		status: ClassEntitlement["status"];
	},
): ClassEntitlement {
	return {
		id: overrides.id,
		organizationId: overrides.organizationId ?? ORG_ID,
		festivalId: overrides.festivalId ?? FEST_ID,
		festivalClassId: overrides.festivalClassId,
		parentCustomerId: overrides.parentCustomerId ?? `parent-${overrides.id}`,
		childId: overrides.childId ?? `child-${overrides.id}`,
		checkoutIntentId: overrides.checkoutIntentId ?? `intent-${overrides.id}`,
		shopifyOrderGid:
			overrides.shopifyOrderGid ?? `gid://shopify/Order/${overrides.id}`,
		shopifyOrderLineGid:
			overrides.shopifyOrderLineGid ?? `gid://shopify/LineItem/${overrides.id}`,
		paidAmountCents: overrides.paidAmountCents ?? 5000,
		paidCurrencyCode: overrides.paidCurrencyCode ?? "USD",
		status: overrides.status,
		createdAt: overrides.createdAt ?? "2026-10-01T10:00:00.000Z",
		updatedAt: overrides.updatedAt ?? "2026-10-01T10:00:00.000Z",
	};
}

function createRecordingHarness(initial: ClassEntitlement[]) {
	const store = new Map<string, ClassEntitlement>(
		initial.map((e) => [e.id, { ...e }]),
	);
	const events: string[] = [];
	let txDepth = 0;
	let beginCalls = 0;

	const txRunner: SqlRunner = {
		unsafe: (async (query: string, params?: unknown[]) => {
			if (query.includes("pg_advisory_xact_lock")) {
				events.push(`lock:${String(params?.[0] ?? "")}`);
			}
			return [];
		}) as unknown as SqlRunner["unsafe"],
	};

	const beginSpy = spyOn(sql, "begin").mockImplementation(((
		cb: (tx: SqlRunner) => Promise<unknown>,
	) => {
		beginCalls += 1;
		txDepth += 1;
		events.push("tx:begin");
		return Promise.resolve(cb(txRunner)).finally(() => {
			txDepth -= 1;
			events.push("tx:end");
		});
	}) as unknown as typeof sql.begin);

	const buildEntitlements = (inTx: boolean): CheckoutCommerceReadPort => ({
		prepareTransaction: async () => {},
		getTransactionSchema: () => SCHEMA,
		withTransaction: () => buildEntitlements(true),
		countConfirmedClassEntitlements: async (orgId, classId) =>
			[...store.values()].filter(
				(e) =>
					e.organizationId === orgId &&
					e.festivalClassId === classId &&
					e.status === "confirmed",
			).length,
		getClassEntitlement: async (orgId, id) => {
			const found = store.get(id);
			return found && found.organizationId === orgId ? { ...found } : null;
		},
		listClassEntitlements: async (filter) => {
			events.push(
				`${inTx ? "tx" : "outer"}:list:${filter.festivalClassId ?? ""}:${filter.status ?? ""}`,
			);
			return [...store.values()]
				.filter(
					(e) =>
						(!filter.organizationId ||
							e.organizationId === filter.organizationId) &&
						(!filter.festivalClassId ||
							e.festivalClassId === filter.festivalClassId) &&
						(!filter.status || e.status === filter.status),
				)
				.map((e) => ({ ...e }));
		},
		createClassEntitlement: async (input: CreateClassEntitlementInput) => {
			const created = makeEntitlement({
				id: input.id ?? "created",
				festivalClassId: input.festivalClassId,
				status: input.status ?? "confirmed",
			});
			store.set(created.id, created);
			return { ...created };
		},
		updateClassEntitlement: async (orgId, id, updates, expectedStatus) => {
			events.push(`${inTx ? "tx" : "outer"}:update:${id}:${updates.status}`);
			const existing = store.get(id);
			if (!existing || existing.organizationId !== orgId) return null;
			const expected = expectedStatus ?? updates.expectedStatus;
			if (expected) {
				const allowed = Array.isArray(expected) ? expected : [expected];
				if (!allowed.includes(existing.status)) return null;
			}
			const next: ClassEntitlement = {
				...existing,
				festivalClassId: updates.festivalClassId ?? existing.festivalClassId,
				status: updates.status ?? existing.status,
			};
			store.set(id, next);
			return { ...next };
		},
	});

	const logs: RegistrationChangeLog[] = [];
	const refundEvents: RefundEvent[] = [];

	const buildChangeRepo = (inTx: boolean): RegistrationChangeRepository => ({
		prepareTransaction: async () => {},
		ensureReady: async () => {},
		getTransactionSchema: () => SCHEMA,
		withTransaction: () => buildChangeRepo(true),
		createChangeLog: async (input: CreateRegistrationChangeLogInput) => {
			events.push(
				`${inTx ? "tx" : "outer"}:changelog:${input.action}:${input.classEntitlementId}`,
			);
			const log: RegistrationChangeLog = {
				id: `log-${logs.length + 1}`,
				organizationId: input.organizationId,
				festivalId: input.festivalId ?? null,
				classEntitlementId: input.classEntitlementId,
				action: input.action,
				actorUid: input.actorUid,
				actorRole: input.actorRole,
				previousState: input.previousState,
				newState: input.newState,
				reason: input.reason ?? null,
				createdAt: new Date().toISOString(),
			};
			logs.push(log);
			return log;
		},
		listChangeLogsForEntitlement: async () => logs,
		createRefundEvent: async (input: CreateRefundEventInput) => {
			events.push(
				`${inTx ? "tx" : "outer"}:refund_event:${input.status ?? "pending"}`,
			);
			const ev: RefundEvent = {
				id: `ref-${refundEvents.length + 1}`,
				organizationId: input.organizationId,
				registrationChangeLogId: input.registrationChangeLogId ?? null,
				classEntitlementId: input.classEntitlementId ?? null,
				shopifyOrderId: input.shopifyOrderId ?? null,
				shopifyOrderLineId: input.shopifyOrderLineId ?? null,
				shopifyRefundId: input.shopifyRefundId ?? null,
				amountCents: input.amountCents,
				currency: input.currency ?? "USD",
				status: input.status ?? "pending",
				failureReason: input.failureReason ?? null,
				createdAt: new Date().toISOString(),
				updatedAt: new Date().toISOString(),
			};
			refundEvents.push(ev);
			return ev;
		},
		getRefundEvent: async () => refundEvents[0] ?? null,
		updateRefundEventStatus: async (
			idOrInput: string | UpdateRefundEventStatusInput,
		) => {
			const id = typeof idOrInput === "string" ? idOrInput : idOrInput.id;
			const status =
				typeof idOrInput === "string" ? "completed" : idOrInput.status;
			events.push(`${inTx ? "tx" : "outer"}:refund_status:${status}`);
			const found = refundEvents.find((r) => r.id === id) ?? refundEvents[0];
			if (!found) return null;
			found.status = status;
			return { ...found };
		},
	});

	return {
		store,
		events,
		getBeginCalls: () => beginCalls,
		isInTx: () => txDepth > 0,
		entitlements: buildEntitlements(false),
		changeRepo: buildChangeRepo(false),
		restore: () => beginSpy.mockRestore(),
	};
}

describe("DropTransferService transaction wrapping and lock ordering (#595)", () => {
	let restoreFn: (() => void) | null = null;

	afterEach(() => {
		restoreFn?.();
		restoreFn = null;
	});

	it("acquires capacity cutoff lock before target count read and update in transferRegistration", async () => {
		const harness = createRecordingHarness([
			makeEntitlement({
				id: "ent-1",
				festivalClassId: CLASS_A,
				status: "confirmed",
			}),
			makeEntitlement({
				id: "ent-2",
				festivalClassId: CLASS_A,
				status: "waitlisted",
				createdAt: "2026-10-01T11:00:00.000Z",
			}),
		]);
		restoreFn = harness.restore;

		const service = new DropTransferService({
			entitlements: harness.entitlements,
			changeRepo: harness.changeRepo,
			capacityResolver: new Map<string, number>([
				[CLASS_A, 1],
				[CLASS_B, 1],
			]),
		});

		const result = await service.transferRegistration({
			organizationId: ORG_ID,
			festivalId: FEST_ID,
			classEntitlementId: "ent-1",
			targetFestivalClassId: CLASS_B,
			actorUid: "admin-1",
			actorRole: "admin",
		});

		expect(result.success).toBe(true);
		expect(result.classEntitlement?.status).toBe("confirmed");
		expect(harness.getBeginCalls()).toBe(1);
		expect(harness.events.slice(0, 4)).toEqual([
			"tx:begin",
			`lock:${SCHEMA}:class-capacity-cutoff`,
			`lock:${ORG_ID}:class-registration:ent-1`,
			`tx:list:${CLASS_B}:confirmed`,
		]);
		expect(harness.events).toContain("tx:update:ent-1:confirmed");
		expect(harness.events).toContain("tx:changelog:transfer:ent-1");
		expect(harness.events).toContain("tx:update:ent-2:confirmed");
		expect(harness.events.at(-1)).toBe("tx:end");
	});

	it("wraps dropRegistration in one tx with cutoff lock before mutations and calls refund HTTP outside tx", async () => {
		const harness = createRecordingHarness([
			makeEntitlement({
				id: "ent-1",
				festivalClassId: CLASS_A,
				status: "confirmed",
			}),
			makeEntitlement({
				id: "ent-2",
				festivalClassId: CLASS_A,
				status: "waitlisted",
			}),
		]);
		restoreFn = harness.restore;

		let refundSawTxOpen = true;
		const refundProvider: ShopifyRefundProvider = {
			supportsLineTargetedRefund: true,
			createRefund: async (req) => {
				refundSawTxOpen = harness.isInTx();
				harness.events.push("http:createRefund");
				return {
					id: "gid://shopify/Refund/99",
					orderId: req.orderId,
					allocations: [
						{
							shopifyOrderLineId: req.shopifyOrderLineId,
							amountCents: req.amountCents,
							currency: req.currency,
						},
					],
				};
			},
		};

		const service = new DropTransferService({
			entitlements: harness.entitlements,
			changeRepo: harness.changeRepo,
			capacityResolver: new Map<string, number>([[CLASS_A, 1]]),
			refundProvider,
		});

		const result = await service.dropRegistration({
			organizationId: ORG_ID,
			festivalId: FEST_ID,
			classEntitlementId: "ent-1",
			issueRefund: true,
			actorUid: "admin-1",
			actorRole: "admin",
		});

		expect(result.success).toBe(true);
		expect(harness.getBeginCalls()).toBe(1);
		expect(refundSawTxOpen).toBe(false);
		expect(harness.events.slice(0, 4)).toEqual([
			"tx:begin",
			`lock:${SCHEMA}:class-capacity-cutoff`,
			`lock:${ORG_ID}:class-registration:ent-1`,
			"tx:update:ent-1:cancelled",
		]);
		expect(harness.events).toContain("tx:refund_event:pending");
		const txEndIndex = harness.events.indexOf("tx:end");
		const httpRefundIndex = harness.events.indexOf("http:createRefund");
		expect(txEndIndex).toBeGreaterThan(-1);
		expect(httpRefundIndex).toBeGreaterThan(txEndIndex);
	});

	it("acquires capacity cutoff lock before mutations in promoteRegistration", async () => {
		const harness = createRecordingHarness([
			makeEntitlement({
				id: "ent-w",
				festivalClassId: CLASS_A,
				status: "waitlisted",
			}),
		]);
		restoreFn = harness.restore;

		const service = new DropTransferService({
			entitlements: harness.entitlements,
			changeRepo: harness.changeRepo,
			capacityResolver: new Map<string, number>([[CLASS_A, 1]]),
		});

		const result = await service.promoteRegistration({
			organizationId: ORG_ID,
			festivalId: FEST_ID,
			classEntitlementId: "ent-w",
			actorUid: "admin-1",
		});

		expect(result.promoted).toBe(true);
		expect(harness.getBeginCalls()).toBe(1);
		expect(harness.events).toEqual([
			"tx:begin",
			`lock:${SCHEMA}:class-capacity-cutoff`,
			`lock:${ORG_ID}:class-registration:ent-w`,
			"tx:update:ent-w:confirmed",
			"tx:changelog:waitlist_promote:ent-w",
			"tx:end",
		]);
	});

	it("acquires capacity cutoff lock before confirmed read in promoteTopWaitlisted", async () => {
		const harness = createRecordingHarness([
			makeEntitlement({
				id: "ent-w",
				festivalClassId: CLASS_A,
				status: "waitlisted",
			}),
		]);
		restoreFn = harness.restore;

		const service = new DropTransferService({
			entitlements: harness.entitlements,
			changeRepo: harness.changeRepo,
			capacityResolver: new Map<string, number>([[CLASS_A, 1]]),
		});

		const result = await service.promoteTopWaitlisted({
			organizationId: ORG_ID,
			festivalId: FEST_ID,
			festivalClassId: CLASS_A,
			actorUid: "admin-1",
		});

		expect(result?.promoted).toBe(true);
		expect(harness.getBeginCalls()).toBe(1);
		expect(harness.events).toEqual([
			"tx:begin",
			`lock:${SCHEMA}:class-capacity-cutoff`,
			`tx:list:${CLASS_A}:confirmed`,
			`tx:list:${CLASS_A}:waitlisted`,
			"tx:update:ent-w:confirmed",
			"tx:changelog:waitlist_promote:ent-w",
			"tx:end",
		]);
	});

	it("exposes getTransactionSchema on Postgres repositories", () => {
		expect(
			new PostgresClassEntitlementRepository(SCHEMA).getTransactionSchema(),
		).toBe(SCHEMA);
		expect(
			new PostgresMembershipCommerceRepository(SCHEMA).getTransactionSchema(),
		).toBe(SCHEMA);
		expect(
			new PostgresRegistrationChangeRepository(SCHEMA).getTransactionSchema(),
		).toBe(SCHEMA);
	});
});
