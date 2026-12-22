import { randomUUID } from "node:crypto";
import {
	assertValidClassEntitlementInput,
	type ClassEntitlement,
	type ClassEntitlementStatus,
	type ClassRegistrationState,
	type CreateClassEntitlementInput,
	isClassEntitlementStatus,
} from "@festival/common";
import { sql } from "bun";
import {
	initializePostgresSchema,
	postgresSchemaName,
} from "../../infra/s11-infra.js";
import { acquireClassCapacityLockTx } from "../class-registration/index.js";
import { PaidLineConflictError } from "./order-projection-types.js";

export function mapRegistrationStateToEntitlementStatus(
	state: string,
): ClassEntitlementStatus {
	if (state === "registered") return "confirmed";
	if (state === "waitlist" || state === "available_for_registration")
		return "waitlisted";
	if (state === "withdrawn") return "cancelled";
	if (state === "discarded" || state === "draft") return "revoked";
	return state as ClassEntitlementStatus;
}

export function mapEntitlementStatusToRegistrationState(
	status: ClassEntitlementStatus,
): ClassRegistrationState {
	if (status === "confirmed") return "registered";
	if (status === "waitlisted") return "waitlist";
	if (status === "cancelled") return "withdrawn";
	return "discarded";
}

function matchesClassEntitlementInput(
	existing: ClassEntitlement,
	input: CreateClassEntitlementInput,
): boolean {
	return (
		existing.organizationId === input.organizationId &&
		existing.festivalId === input.festivalId &&
		existing.festivalClassId === input.festivalClassId &&
		existing.parentCustomerId === input.parentCustomerId &&
		existing.childId === input.childId &&
		existing.checkoutIntentId === input.checkoutIntentId &&
		existing.checkoutIntentLineId === (input.checkoutIntentLineId ?? null) &&
		existing.shopifyOrderGid === input.shopifyOrderGid &&
		existing.shopifyOrderLineGid === input.shopifyOrderLineGid &&
		existing.paidAmountCents === input.paidAmountCents &&
		existing.paidCurrencyCode === input.paidCurrencyCode &&
		existing.status === (input.status ?? "confirmed")
	);
}

export interface ClassEntitlementFilter {
	organizationId?: string;
	festivalId?: string;
	festivalClassId?: string;
	festivalClassIds?: string[];
	parentCustomerId?: string;
	childId?: string;
	childIds?: string[];
	orChildIds?: string[];
	status?: ClassEntitlementStatus;
}

export interface ClassEntitlementRepository {
	ensureReady(): Promise<void>;
	createClassEntitlement(
		input: CreateClassEntitlementInput,
	): Promise<ClassEntitlement>;
	getClassEntitlement(
		organizationId: string,
		id: string,
	): Promise<ClassEntitlement | null>;
	listClassEntitlements(
		filter: ClassEntitlementFilter,
	): Promise<ClassEntitlement[]>;
	findClassEntitlementByOrderLine(
		organizationId: string,
		shopifyOrderLineGid: string,
	): Promise<ClassEntitlement | null>;
	findClassEntitlementByIntentId(
		organizationId: string,
		checkoutIntentId: string,
	): Promise<ClassEntitlement | null>;
	findClassEntitlementByIntentLineId(
		organizationId: string,
		checkoutIntentLineId: string,
	): Promise<ClassEntitlement | null>;
	countConfirmedClassEntitlements(
		organizationId: string,
		festivalClassId: string,
	): Promise<number>;
	countConfirmedClassEntitlementsByClassIds?(
		organizationId: string,
		festivalClassIds: readonly string[],
	): Promise<Map<string, number>>;
	updateClassEntitlementStatus(
		organizationId: string,
		id: string,
		status: ClassEntitlementStatus,
		expectedStatus?: ClassEntitlementStatus | ClassEntitlementStatus[],
	): Promise<ClassEntitlement | null>;
	updateClassEntitlement(
		organizationId: string,
		id: string,
		updates: {
			festivalClassId?: string;
			status?: ClassEntitlementStatus;
			expectedStatus?: ClassEntitlementStatus | ClassEntitlementStatus[];
		},
		expectedStatus?: ClassEntitlementStatus | ClassEntitlementStatus[],
	): Promise<ClassEntitlement | null>;
	prepareTransaction?(): Promise<void>;
	withTransaction?(tx: Pick<typeof sql, "unsafe">): ClassEntitlementRepository;
	createTransactionSnapshot?(): () => void;
}

export const CLASS_ENTITLEMENT_COLUMNS = `id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id, checkout_intent_id, checkout_intent_line_id, shopify_order_gid, shopify_order_line_gid, paid_amount_cents, paid_currency_code, state, admitted_cart_reference, capacity_at_allocation, placed_count_before_allocation, created_at::text, updated_at::text`;

const strOr = (v: unknown, fallback: string): string =>
	v !== null && v !== undefined ? String(v) : fallback;
const strOrNull = (v: unknown): string | null =>
	v !== null && v !== undefined ? String(v) : null;
const numOrNull = (v: unknown): number | null =>
	v !== null && v !== undefined ? Number(v) : null;

export function classEntitlementFromRow(
	row: Record<string, unknown>,
): ClassEntitlement {
	return {
		id: String(row.id),
		organizationId: String(row.organization_id),
		festivalId: String(row.festival_id),
		festivalClassId: String(row.festival_class_id),
		parentCustomerId: String(row.parent_customer_id),
		childId: String(row.child_id),
		checkoutIntentId: strOr(row.checkout_intent_id, ""),
		checkoutIntentLineId: strOrNull(row.checkout_intent_line_id),
		shopifyOrderGid: strOr(row.shopify_order_gid, ""),
		shopifyOrderLineGid: strOr(row.shopify_order_line_gid, ""),
		paidAmountCents: Number(row.paid_amount_cents ?? 0),
		paidCurrencyCode: strOr(row.paid_currency_code, "USD"),
		status: mapRegistrationStateToEntitlementStatus(
			String(row.state ?? row.status),
		),
		admittedCartReference: strOrNull(row.admitted_cart_reference),
		capacityAtAllocation: numOrNull(row.capacity_at_allocation),
		placedCountBeforeAllocation: numOrNull(row.placed_count_before_allocation),
		createdAt: String(row.created_at),
		updatedAt: String(row.updated_at),
	};
}

/** Use the caller's connection or transaction and an already validated schema. */
export async function countConfirmedClassEntitlements(
	database: Pick<typeof sql, "unsafe">,
	schema: string,
	organizationId: string,
	festivalClassId: string,
): Promise<number> {
	const rows = (await database.unsafe(
		`SELECT COUNT(*)::int AS count FROM ${schema}.class_registrations WHERE organization_id = $1 AND festival_class_id = $2 AND state = 'registered'`,
		[organizationId, festivalClassId],
	)) as Array<{ count: number | string }>;
	return Number(rows[0]?.count ?? 0);
}

export interface CountConfirmedClassEntitlementsBatchInput {
	database: Pick<typeof sql, "unsafe">;
	schema: string;
	organizationId: string;
	festivalClassIds: readonly string[];
}

export async function countConfirmedClassEntitlementsByClassIds({
	database,
	schema,
	organizationId,
	festivalClassIds,
}: CountConfirmedClassEntitlementsBatchInput): Promise<Map<string, number>> {
	if (festivalClassIds.length === 0) return new Map();
	const rows = (await database.unsafe(
		`SELECT festival_class_id, COUNT(*)::int AS count
		FROM ${schema}.class_registrations
		WHERE organization_id = $1
			AND festival_class_id = ANY($2::text[])
			AND state = 'registered'
		GROUP BY festival_class_id`,
		[organizationId, sql.array([...festivalClassIds], "text")],
	)) as Array<{ festival_class_id: string; count: number | string }>;
	return new Map(
		rows.map((row) => [String(row.festival_class_id), Number(row.count)]),
	);
}

function buildClassEntitlementFilterSql(filter: ClassEntitlementFilter): {
	whereClause: string;
	params: unknown[];
} {
	const conditions: string[] = [];
	const params: unknown[] = [];
	const scalarFilters: Array<[string, string | undefined]> = [
		["organization_id", filter.organizationId],
		["festival_id", filter.festivalId],
		["festival_class_id", filter.festivalClassId],
		["parent_customer_id", filter.parentCustomerId],
		["child_id", filter.childId],
		[
			"state",
			filter.status
				? mapEntitlementStatusToRegistrationState(filter.status)
				: undefined,
		],
	];
	for (const [column, value] of scalarFilters) {
		if (!value) continue;
		params.push(value);
		conditions.push(`${column} = $${params.length}`);
	}
	if (filter.festivalClassIds && filter.orChildIds) {
		params.push(
			sql.array(filter.festivalClassIds, "text"),
			sql.array(filter.orChildIds, "text"),
		);
		conditions.push(
			`(festival_class_id = ANY($${params.length - 1}::text[]) OR child_id = ANY($${params.length}::text[]))`,
		);
	} else {
		if (filter.festivalClassIds) {
			params.push(sql.array(filter.festivalClassIds, "text"));
			conditions.push(`festival_class_id = ANY($${params.length}::text[])`);
		}
		if (filter.childIds) {
			params.push(sql.array(filter.childIds, "text"));
			conditions.push(`child_id = ANY($${params.length}::text[])`);
		}
	}
	return {
		whereClause:
			conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "",
		params,
	};
}

export class PostgresClassEntitlementRepository
	implements ClassEntitlementRepository
{
	private readonly schema: string;

	constructor(
		schema: string,
		private readonly ensureReadyFn?: () => Promise<void>,
		private readonly db: Pick<typeof sql, "unsafe"> = sql,
		private readonly inTransaction = false,
	) {
		this.schema = postgresSchemaName(schema);
	}

	async ensureReady(): Promise<void> {
		if (this.ensureReadyFn) {
			await this.ensureReadyFn();
			return;
		}
		await initializePostgresSchema(this.schema);
	}

	async prepareTransaction(): Promise<void> {
		await this.ensureReady();
	}

	withTransaction(
		tx: Pick<typeof sql, "unsafe">,
	): PostgresClassEntitlementRepository {
		return new PostgresClassEntitlementRepository(
			this.schema,
			async () => {},
			tx,
			true,
		);
	}

	private async runWithClassCapacityLock<T>(
		work: (tx: Pick<typeof sql, "unsafe">) => Promise<T>,
	): Promise<T> {
		if (
			!this.inTransaction &&
			typeof (this.db as Partial<Pick<typeof sql, "begin">>).begin ===
				"function"
		) {
			return (this.db as Pick<typeof sql, "unsafe" | "begin">).begin(
				async (tx) => {
					await acquireClassCapacityLockTx(tx, this.schema);
					return work(tx);
				},
			);
		}
		await acquireClassCapacityLockTx(this.db, this.schema);
		return work(this.db);
	}

	async createClassEntitlement(
		input: CreateClassEntitlementInput,
	): Promise<ClassEntitlement> {
		await this.ensureReady();
		assertValidClassEntitlementInput(input);
		const id = input.id ?? randomUUID();
		const state = mapEntitlementStatusToRegistrationState(
			input.status ?? "confirmed",
		);
		const rows = await this.runWithClassCapacityLock(
			async (tx) =>
				(await tx.unsafe(
					`INSERT INTO ${this.schema}.class_registrations (
				id, organization_id, festival_id, festival_class_id, parent_customer_id, child_id, checkout_intent_id, checkout_intent_line_id, shopify_order_gid, shopify_order_line_gid, paid_amount_cents, paid_currency_code, state, admitted_cart_reference, capacity_at_allocation, placed_count_before_allocation, queued_at, registered_at, withdrawn_at, discarded_at, created_at, updated_at
			) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,CASE WHEN $13='waitlist' THEN clock_timestamp() ELSE NULL END,CASE WHEN $13='registered' THEN clock_timestamp() ELSE NULL END,CASE WHEN $13='withdrawn' THEN clock_timestamp() ELSE NULL END,CASE WHEN $13='discarded' THEN clock_timestamp() ELSE NULL END,NOW(),NOW())
			ON CONFLICT DO NOTHING
			RETURNING ${CLASS_ENTITLEMENT_COLUMNS}`,
					[
						id,
						input.organizationId,
						input.festivalId,
						input.festivalClassId,
						input.parentCustomerId,
						input.childId,
						input.checkoutIntentId,
						input.checkoutIntentLineId ?? null,
						input.shopifyOrderGid,
						input.shopifyOrderLineGid,
						input.paidAmountCents,
						input.paidCurrencyCode,
						state,
						input.admittedCartReference ?? null,
						input.capacityAtAllocation ?? null,
						input.placedCountBeforeAllocation ?? null,
					],
				)) as Array<Record<string, unknown>>,
		);
		if (rows[0]) return classEntitlementFromRow(rows[0]);
		if (input.checkoutIntentLineId) {
			const existingByLine = await this.findClassEntitlementByIntentLineId(
				input.organizationId,
				input.checkoutIntentLineId,
			);
			if (existingByLine) {
				if (existingByLine.shopifyOrderLineGid === input.shopifyOrderLineGid) {
					if (!matchesClassEntitlementInput(existingByLine, input))
						throw new PaidLineConflictError();
					return existingByLine;
				}
				throw new Error(
					"Class entitlement conflict: checkout intent line already fulfilled by a different order line.",
				);
			}
		}
		const existing = await this.findClassEntitlementByOrderLine(
			input.organizationId,
			input.shopifyOrderLineGid,
		);
		if (!existing) throw new Error("Class entitlement could not be created.");
		if (!matchesClassEntitlementInput(existing, input))
			throw new PaidLineConflictError();
		return existing;
	}

	async getClassEntitlement(
		organizationId: string,
		id: string,
	): Promise<ClassEntitlement | null> {
		await this.ensureReady();
		const rows = (await this.db.unsafe(
			`SELECT ${CLASS_ENTITLEMENT_COLUMNS} FROM ${this.schema}.class_registrations WHERE organization_id = $1 AND id = $2`,
			[organizationId, id],
		)) as Array<Record<string, unknown>>;
		return rows[0] ? classEntitlementFromRow(rows[0]) : null;
	}

	async listClassEntitlements(
		filter: ClassEntitlementFilter,
	): Promise<ClassEntitlement[]> {
		await this.ensureReady();
		const { whereClause, params } = buildClassEntitlementFilterSql(filter);
		const rows = (await this.db.unsafe(
			`SELECT ${CLASS_ENTITLEMENT_COLUMNS} FROM ${this.schema}.class_registrations ${whereClause} ORDER BY created_at DESC`,
			params,
		)) as Array<Record<string, unknown>>;
		return rows.map(classEntitlementFromRow);
	}

	async findClassEntitlementByOrderLine(
		organizationId: string,
		shopifyOrderLineGid: string,
	): Promise<ClassEntitlement | null> {
		await this.ensureReady();
		const rows = (await this.db.unsafe(
			`SELECT ${CLASS_ENTITLEMENT_COLUMNS} FROM ${this.schema}.class_registrations WHERE organization_id = $1 AND shopify_order_line_gid = $2`,
			[organizationId, shopifyOrderLineGid],
		)) as Array<Record<string, unknown>>;
		return rows[0] ? classEntitlementFromRow(rows[0]) : null;
	}

	async findClassEntitlementByIntentId(
		organizationId: string,
		checkoutIntentId: string,
	): Promise<ClassEntitlement | null> {
		await this.ensureReady();
		const rows = (await this.db.unsafe(
			`SELECT ${CLASS_ENTITLEMENT_COLUMNS} FROM ${this.schema}.class_registrations WHERE organization_id = $1 AND checkout_intent_id = $2`,
			[organizationId, checkoutIntentId],
		)) as Array<Record<string, unknown>>;
		return rows[0] ? classEntitlementFromRow(rows[0]) : null;
	}

	async findClassEntitlementByIntentLineId(
		organizationId: string,
		checkoutIntentLineId: string,
	): Promise<ClassEntitlement | null> {
		await this.ensureReady();
		const rows = (await this.db.unsafe(
			`SELECT ${CLASS_ENTITLEMENT_COLUMNS} FROM ${this.schema}.class_registrations WHERE organization_id = $1 AND checkout_intent_line_id = $2`,
			[organizationId, checkoutIntentLineId],
		)) as Array<Record<string, unknown>>;
		return rows[0] ? classEntitlementFromRow(rows[0]) : null;
	}

	async countConfirmedClassEntitlements(
		organizationId: string,
		festivalClassId: string,
	): Promise<number> {
		await this.ensureReady();
		return countConfirmedClassEntitlements(
			this.db,
			this.schema,
			organizationId,
			festivalClassId,
		);
	}

	async countConfirmedClassEntitlementsByClassIds(
		organizationId: string,
		festivalClassIds: readonly string[],
	): Promise<Map<string, number>> {
		if (festivalClassIds.length === 0) return new Map();
		await this.ensureReady();
		return countConfirmedClassEntitlementsByClassIds({
			database: this.db,
			schema: this.schema,
			organizationId,
			festivalClassIds,
		});
	}

	async updateClassEntitlementStatus(
		organizationId: string,
		id: string,
		status: ClassEntitlementStatus,
		expectedStatus?: ClassEntitlementStatus | ClassEntitlementStatus[],
	): Promise<ClassEntitlement | null> {
		return this.updateClassEntitlement(
			organizationId,
			id,
			{ status },
			expectedStatus,
		);
	}

	async updateClassEntitlement(
		organizationId: string,
		id: string,
		updates: {
			festivalClassId?: string;
			status?: ClassEntitlementStatus;
			expectedStatus?: ClassEntitlementStatus | ClassEntitlementStatus[];
		},
		expectedStatus?: ClassEntitlementStatus | ClassEntitlementStatus[],
	): Promise<ClassEntitlement | null> {
		await this.ensureReady();
		const setClauses: string[] = ["updated_at = NOW()"];
		const params: unknown[] = [organizationId, id];
		const whereClauses: string[] = ["organization_id = $1", "id = $2"];
		if (updates.status !== undefined) {
			if (!isClassEntitlementStatus(updates.status)) {
				throw new Error("Class entitlement status is invalid.");
			}
			const nextState = mapEntitlementStatusToRegistrationState(updates.status);
			params.push(nextState);
			setClauses.push(`state = $${params.length}`);
			if (nextState === "registered")
				setClauses.push("registered_at = COALESCE(registered_at, NOW())");
			else if (nextState === "withdrawn")
				setClauses.push("withdrawn_at = COALESCE(withdrawn_at, NOW())");
			else if (nextState === "discarded")
				setClauses.push("discarded_at = COALESCE(discarded_at, NOW())");
			else if (nextState === "waitlist")
				setClauses.push("queued_at = COALESCE(queued_at, NOW())");
		}
		if (updates.festivalClassId !== undefined) {
			params.push(updates.festivalClassId);
			setClauses.push(`festival_class_id = $${params.length}`);
		}
		const expectedCondition = expectedStatus ?? updates.expectedStatus;
		if (expectedCondition !== undefined) {
			const expected = (
				Array.isArray(expectedCondition)
					? expectedCondition
					: [expectedCondition]
			).map(mapEntitlementStatusToRegistrationState);
			params.push(sql.array(expected, "text"));
			whereClauses.push(`state = ANY($${params.length}::text[])`);
		}
		const rows = await this.runWithClassCapacityLock(
			async (tx) =>
				(await tx.unsafe(
					`UPDATE ${this.schema}.class_registrations SET ${setClauses.join(", ")} WHERE ${whereClauses.join(" AND ")} RETURNING ${CLASS_ENTITLEMENT_COLUMNS}`,
					params,
				)) as Array<Record<string, unknown>>,
		);
		return rows[0] ? classEntitlementFromRow(rows[0]) : null;
	}
}
