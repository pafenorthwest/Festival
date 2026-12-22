import {
	type AdminClassBufferUsageDto,
	type AdminRegistrationMetricsResponse,
	type AdminStatusCount,
	TIME_TO_PAY_BUCKET_LABELS,
} from "@festival/common";
import { sql } from "bun";
import { postgresSchemaName } from "../repo/postgres-schema.js";

export interface AdminRegistrationMetricsReader {
	getRegistrationMetrics(
		organizationId: string,
	): Promise<AdminRegistrationMetricsResponse>;
}

export interface CartStatusRow {
	status: string;
	count: number | string;
	active_unpaid_count: number | string;
	abandoned_count: number | string;
}

export interface IntentStatusRow {
	status: string;
	count: number | string;
}

export interface TimeToPayRow {
	sample_count: number | string;
	median_seconds: number | string | null;
	p95_seconds: number | string | null;
	under_5m: number | string;
	from_5_to_15m: number | string;
	from_15_to_30m: number | string;
	from_30_to_60m: number | string;
	over_60m: number | string;
}

export interface BufferUsageRow {
	festival_id: string;
	festival_short_name: string;
	festival_class_id: string;
	class_display_name: string;
	capacity: number | string;
	registered_count: number | string;
	allocated_count: number | string;
	over_capacity_allocation_count: number | string;
	max_placed_before_allocation: number | string | null;
	min_capacity_at_allocation: number | string | null;
	max_capacity_at_allocation: number | string | null;
}

function toCount(value: number | string | null | undefined): number {
	const parsed = Number(value ?? 0);
	return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0;
}

function toNullableInt(
	value: number | string | null | undefined,
): number | null {
	if (value === null || value === undefined) return null;
	const parsed = Number(value);
	return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function toNullableMinutes(
	seconds: number | string | null | undefined,
): number | null {
	if (seconds === null || seconds === undefined) return null;
	const parsed = Number(seconds);
	if (!Number.isFinite(parsed) || parsed < 0) return null;
	return Math.round((parsed / 60) * 10) / 10;
}

function mapStatusBreakdown(
	rows: readonly { status: string; count: number | string }[],
): AdminStatusCount[] {
	return rows.map((row) => ({
		status: row.status,
		count: toCount(row.count),
	}));
}

function mapBufferUsageRow(row: BufferUsageRow): AdminClassBufferUsageDto {
	const capacity = toCount(row.capacity);
	const registeredCount = toCount(row.registered_count);
	const utilizationPercent =
		capacity > 0 ? Math.round((registeredCount / capacity) * 1000) / 10 : 0;
	return {
		festivalId: row.festival_id,
		festivalShortName: row.festival_short_name,
		festivalClassId: row.festival_class_id,
		classDisplayName: row.class_display_name,
		capacity,
		registeredCount,
		remainingBuffer: capacity - registeredCount,
		utilizationPercent,
		allocatedCount: toCount(row.allocated_count),
		overCapacityAllocationCount: toCount(row.over_capacity_allocation_count),
		maxPlacedBeforeAllocation: toNullableInt(row.max_placed_before_allocation),
		minCapacityAtAllocation: toNullableInt(row.min_capacity_at_allocation),
		maxCapacityAtAllocation: toNullableInt(row.max_capacity_at_allocation),
	};
}

export function mapRegistrationMetricsRows(input: {
	cartRows: readonly CartStatusRow[];
	intentRows: readonly IntentStatusRow[];
	timeToPayRow?: TimeToPayRow | null;
	bufferRows: readonly BufferUsageRow[];
	generatedAtIso: string;
}): AdminRegistrationMetricsResponse {
	let totalCarts = 0;
	let activeUnpaidCarts = 0;
	let abandonedCarts = 0;
	for (const row of input.cartRows) {
		totalCarts += toCount(row.count);
		activeUnpaidCarts += toCount(row.active_unpaid_count);
		abandonedCarts += toCount(row.abandoned_count);
	}

	const ttp = input.timeToPayRow;
	const bucketCounts = [
		toCount(ttp?.under_5m),
		toCount(ttp?.from_5_to_15m),
		toCount(ttp?.from_15_to_30m),
		toCount(ttp?.from_30_to_60m),
		toCount(ttp?.over_60m),
	] as const;

	return {
		generatedAtIso: input.generatedAtIso,
		unpaidCarts: {
			totalCarts,
			activeUnpaidCarts,
			abandonedCarts,
			cartStatusBreakdown: mapStatusBreakdown(input.cartRows),
			intentStatusBreakdown: mapStatusBreakdown(input.intentRows),
		},
		timeToPay: {
			sampleCount: toCount(ttp?.sample_count),
			medianMinutes: toNullableMinutes(ttp?.median_seconds),
			p95Minutes: toNullableMinutes(ttp?.p95_seconds),
			buckets: TIME_TO_PAY_BUCKET_LABELS.map((label, index) => ({
				label,
				count: bucketCounts[index] ?? 0,
			})),
		},
		bufferUsage: input.bufferRows.map(mapBufferUsageRow),
	};
}

export class PostgresAdminRegistrationMetricsReader
	implements AdminRegistrationMetricsReader
{
	private readonly schema: string;

	constructor(
		schema: string,
		private readonly now: () => Date = () => new Date(),
	) {
		this.schema = postgresSchemaName(schema);
	}

	async getRegistrationMetrics(
		organizationId: string,
	): Promise<AdminRegistrationMetricsResponse> {
		const s = this.schema;
		const [cartRows, intentRows, timeToPayRows, bufferRows] = await Promise.all(
			[
				sql.unsafe<CartStatusRow[]>(
					`SELECT
						status,
						COUNT(*)::int AS count,
						COUNT(*) FILTER (
							WHERE status IN ('ready', 'checkout_started')
								AND expires_at > NOW()
						)::int AS active_unpaid_count,
						COUNT(*) FILTER (
							WHERE status = 'expired'
								OR (status IN ('ready', 'checkout_started') AND expires_at <= NOW())
						)::int AS abandoned_count
					FROM ${s}.checkout_carts
					WHERE organization_id = $1
					GROUP BY status
					ORDER BY status ASC`,
					[organizationId],
				),
				sql.unsafe<IntentStatusRow[]>(
					`SELECT status, COUNT(*)::int AS count
					FROM ${s}.checkout_intents
					WHERE organization_id = $1
					GROUP BY status
					ORDER BY status ASC`,
					[organizationId],
				),
				sql.unsafe<TimeToPayRow[]>(
					`WITH samples AS (
						SELECT EXTRACT(EPOCH FROM (r.registered_at - c.created_at)) AS elapsed_seconds
						FROM ${s}.class_registrations r
						INNER JOIN ${s}.checkout_carts c
							ON c.reference = r.admitted_cart_reference
							AND c.organization_id = r.organization_id
						WHERE r.organization_id = $1
							AND r.state = 'registered'
							AND r.registered_at IS NOT NULL
							AND r.registered_at >= c.created_at
					)
					SELECT
						COUNT(*)::int AS sample_count,
						percentile_cont(0.5) WITHIN GROUP (ORDER BY elapsed_seconds) AS median_seconds,
						percentile_cont(0.95) WITHIN GROUP (ORDER BY elapsed_seconds) AS p95_seconds,
						COUNT(*) FILTER (WHERE elapsed_seconds < 300)::int AS under_5m,
						COUNT(*) FILTER (WHERE elapsed_seconds >= 300 AND elapsed_seconds < 900)::int AS from_5_to_15m,
						COUNT(*) FILTER (WHERE elapsed_seconds >= 900 AND elapsed_seconds < 1800)::int AS from_15_to_30m,
						COUNT(*) FILTER (WHERE elapsed_seconds >= 1800 AND elapsed_seconds < 3600)::int AS from_30_to_60m,
						COUNT(*) FILTER (WHERE elapsed_seconds >= 3600)::int AS over_60m
					FROM samples`,
					[organizationId],
				),
				sql.unsafe<BufferUsageRow[]>(
					`SELECT
						fcc.festival_id,
						f.short_name AS festival_short_name,
						fcc.id AS festival_class_id,
						fcc.display_name AS class_display_name,
						fcc.capacity,
						COUNT(r.id)::int AS registered_count,
						COUNT(r.id) FILTER (
							WHERE r.capacity_at_allocation IS NOT NULL
								AND r.placed_count_before_allocation IS NOT NULL
						)::int AS allocated_count,
						COUNT(r.id) FILTER (
							WHERE r.capacity_at_allocation IS NOT NULL
								AND r.placed_count_before_allocation IS NOT NULL
								AND r.placed_count_before_allocation >= r.capacity_at_allocation
						)::int AS over_capacity_allocation_count,
						MAX(r.placed_count_before_allocation)::int AS max_placed_before_allocation,
						MIN(r.capacity_at_allocation)::int AS min_capacity_at_allocation,
						MAX(r.capacity_at_allocation)::int AS max_capacity_at_allocation
					FROM ${s}.festival_class_configurations fcc
					INNER JOIN ${s}.festivals f
						ON f.id = fcc.festival_id
						AND f.organization_id = fcc.organization_id
					LEFT JOIN ${s}.class_registrations r
						ON r.organization_id = fcc.organization_id
						AND r.festival_class_id = fcc.id
						AND r.state = 'registered'
					WHERE fcc.organization_id = $1
					GROUP BY fcc.id, fcc.festival_id, f.short_name, fcc.display_name, fcc.capacity
					ORDER BY
						(COUNT(r.id)::double precision / NULLIF(fcc.capacity, 0)) DESC,
						f.short_name ASC,
						fcc.display_name ASC`,
					[organizationId],
				),
			],
		);

		return mapRegistrationMetricsRows({
			cartRows,
			intentRows,
			timeToPayRow: timeToPayRows[0] ?? null,
			bufferRows,
			generatedAtIso: this.now().toISOString(),
		});
	}
}
