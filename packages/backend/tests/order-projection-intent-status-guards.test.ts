import { describe, expect, it } from "bun:test";
import { finalizeDecisionTx } from "../src/domains/commerce-projection/order-projection-finalization.js";
import {
	resolveDecisionManuallyTx,
	type SqlRunner,
} from "../src/domains/commerce-projection/order-projection-membership-tx.js";

const NOW_ISO = "2026-12-22T20:00:00.000Z";
const ORG_ID = "org-1";
const INTENT_ID = "intent-1";
const ORDER_GID = "gid://shopify/Order/1";
const DECISION_ID = "decision-1";
const DELIVERY_ID = "delivery-1";

const ACTIVE_STATUSES = new Set([
	"creating",
	"ready",
	"checkout_started",
	"needs_review",
]);
const RECOVERABLE_STATUSES = new Set(["failed", "expired", "superseded"]);
const TERMINAL_STATUSES = new Set(["approved", "rejected"]);

const EXPECTED_PREDICATE =
	"AND (status IN ('creating', 'ready', 'checkout_started', 'needs_review') OR ($1::text IN ('approved', 'needs_review') AND status IN ('failed', 'expired', 'superseded')))";

function canTransitionStatus(
	current: string,
	next: "approved" | "rejected" | "needs_review",
): boolean {
	if (ACTIVE_STATUSES.has(current)) return true;
	if (
		(next === "approved" || next === "needs_review") &&
		RECOVERABLE_STATUSES.has(current)
	) {
		return true;
	}
	return false;
}

function decisionRow(status: string) {
	return {
		id: DECISION_ID,
		organization_id: ORG_ID,
		customer_id: "cust-1",
		checkout_intent_id: INTENT_ID,
		shopify_order_gid: ORDER_GID,
		shopify_order_line_gid: null,
		status,
		reason_code: null,
		created_at: NOW_ISO,
		updated_at: NOW_ISO,
	};
}

function createFakeRunner(initialIntentStatus: string | null) {
	let intentStatus = initialIntentStatus;
	const queries: Array<{ sql: string; params: unknown[] }> = [];

	const unsafe = async (query: string, params: unknown[] = []) => {
		queries.push({ sql: query, params });
		if (query.includes("pg_advisory_xact_lock")) return [];
		if (query.includes("FROM test_schema.class_checkout_executions")) return [];
		if (query.includes("SELECT id FROM test_schema.checkout_intents")) {
			return intentStatus === null ? [] : [{ id: INTENT_ID }];
		}
		if (query.includes("UPDATE test_schema.checkout_intents SET status = $1")) {
			expect(query).toContain(EXPECTED_PREDICATE);
			const next = params[0] as "approved" | "rejected" | "needs_review";
			if (intentStatus !== null && canTransitionStatus(intentStatus, next)) {
				intentStatus = next;
				return [{ id: INTENT_ID }];
			}
			return [];
		}
		if (
			query.includes(
				"FROM test_schema.membership_validation_decisions WHERE organization_id = $1 AND id = $2 FOR UPDATE",
			)
		) {
			return [decisionRow("needs_review")];
		}
		if (query.includes("FROM test_schema.membership_validation_decisions")) {
			return [];
		}
		if (
			query.includes("INSERT INTO test_schema.membership_validation_decisions")
		) {
			return [decisionRow(params[6] as string)];
		}
		if (query.includes("UPDATE test_schema.membership_validation_decisions")) {
			return [decisionRow(params[4] as string)];
		}
		if (
			query.includes(
				"INSERT INTO test_schema.membership_validation_decision_audits",
			)
		) {
			return [];
		}
		if (query.includes("UPDATE test_schema.shopify_webhook_deliveries")) {
			return [];
		}
		throw new Error(`Unexpected SQL in fake runner: ${query}`);
	};

	return {
		tx: { unsafe } as unknown as SqlRunner,
		getIntentStatus: () => intentStatus,
		getUpdateQueries: () =>
			queries.filter((q) =>
				q.sql.includes("UPDATE test_schema.checkout_intents"),
			),
	};
}

function finalizeInput(status: "approved" | "rejected" | "needs_review") {
	return {
		deliveryId: DELIVERY_ID,
		decision: {
			organizationId: ORG_ID,
			customerId: "cust-1",
			checkoutIntentId: INTENT_ID,
			shopifyOrderGid: ORDER_GID,
			status,
			updatedAtIso: NOW_ISO,
		},
	};
}

function manualInput(finalStatus: "approved" | "rejected") {
	return {
		organizationId: ORG_ID,
		decisionId: DECISION_ID,
		finalStatus,
		actorUserId: "admin-1",
		note: "manual resolution",
		resolvedAtIso: NOW_ISO,
	};
}

describe("commerce-projection checkout_intents status guards", () => {
	describe("finalizeDecisionTx", () => {
		for (const current of ACTIVE_STATUSES) {
			for (const next of ["approved", "rejected", "needs_review"] as const) {
				it(`allows ${current} -> ${next}`, async () => {
					const fake = createFakeRunner(current);
					await finalizeDecisionTx(
						fake.tx,
						"test_schema",
						finalizeInput(next),
						[],
						async () => null,
					);
					expect(fake.getIntentStatus()).toBe(next);
					expect(fake.getUpdateQueries()).toHaveLength(1);
				});
			}
		}

		for (const current of RECOVERABLE_STATUSES) {
			for (const next of ["approved", "needs_review"] as const) {
				it(`allows late-payment recovery ${current} -> ${next}`, async () => {
					const fake = createFakeRunner(current);
					await finalizeDecisionTx(
						fake.tx,
						"test_schema",
						finalizeInput(next),
						[],
						async () => null,
					);
					expect(fake.getIntentStatus()).toBe(next);
				});
			}

			it(`blocks ${current} -> rejected without crashing`, async () => {
				const fake = createFakeRunner(current);
				await finalizeDecisionTx(
					fake.tx,
					"test_schema",
					finalizeInput("rejected"),
					[],
					async () => null,
				);
				expect(fake.getIntentStatus()).toBe(current);
			});
		}

		for (const current of TERMINAL_STATUSES) {
			for (const next of ["approved", "rejected", "needs_review"] as const) {
				it(`never overwrites terminal ${current} with ${next} and preserves idempotency`, async () => {
					const fake = createFakeRunner(current);
					const result = await finalizeDecisionTx(
						fake.tx,
						"test_schema",
						finalizeInput(next),
						[],
						async () => null,
					);
					expect(fake.getIntentStatus()).toBe(current);
					expect(result.existing).toBe(false);
				});
			}
		}

		it("still throws when checkout intent row does not exist", async () => {
			const fake = createFakeRunner(null);
			await expect(
				finalizeDecisionTx(
					fake.tx,
					"test_schema",
					finalizeInput("needs_review"),
					[],
					async () => null,
				),
			).rejects.toThrow("Checkout intent was not found.");
		});
	});

	describe("resolveDecisionManuallyTx", () => {
		for (const current of RECOVERABLE_STATUSES) {
			it(`blocks ${current} -> rejected without crashing`, async () => {
				const fake = createFakeRunner(current);
				const result = await resolveDecisionManuallyTx(
					fake.tx,
					"test_schema",
					manualInput("rejected"),
				);
				expect(fake.getIntentStatus()).toBe(current);
				expect(result.decision.status).toBe("rejected");
				expect(result.audit.finalStatus).toBe("rejected");
			});
		}

		for (const current of TERMINAL_STATUSES) {
			it(`never overwrites terminal ${current} with rejected and preserves audit`, async () => {
				const fake = createFakeRunner(current);
				const result = await resolveDecisionManuallyTx(
					fake.tx,
					"test_schema",
					manualInput("rejected"),
				);
				expect(fake.getIntentStatus()).toBe(current);
				expect(result.decision.status).toBe("rejected");
				expect(result.audit.finalStatus).toBe("rejected");
			});
		}

		it("allows active needs_review -> rejected", async () => {
			const fake = createFakeRunner("needs_review");
			const result = await resolveDecisionManuallyTx(
				fake.tx,
				"test_schema",
				manualInput("rejected"),
			);
			expect(fake.getIntentStatus()).toBe("rejected");
			expect(result.decision.status).toBe("rejected");
		});
	});
});
