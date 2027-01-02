export const TIME_TO_PAY_BUCKET_LABELS = [
	"<5m",
	"5-15m",
	"15-30m",
	"30-60m",
	">60m",
] as const;

export type TimeToPayBucketLabel = (typeof TIME_TO_PAY_BUCKET_LABELS)[number];

export interface AdminStatusCount {
	status: string;
	count: number;
}

export interface AdminUnpaidCartMetrics {
	totalCarts: number;
	activeUnpaidCarts: number;
	abandonedCarts: number;
	cartStatusBreakdown: AdminStatusCount[];
	intentStatusBreakdown: AdminStatusCount[];
}

export interface AdminTimeToPayBucket {
	label: TimeToPayBucketLabel;
	count: number;
}

export interface AdminTimeToPayMetrics {
	sampleCount: number;
	medianMinutes: number | null;
	p95Minutes: number | null;
	buckets: AdminTimeToPayBucket[];
}

export interface AdminClassBufferUsageDto {
	festivalId: string;
	festivalShortName: string;
	festivalClassId: string;
	classDisplayName: string;
	capacity: number;
	registeredCount: number;
	remainingBuffer: number;
	utilizationPercent: number;
	allocatedCount: number;
	overCapacityAllocationCount: number;
	maxPlacedBeforeAllocation: number | null;
	minCapacityAtAllocation: number | null;
	maxCapacityAtAllocation: number | null;
}

export interface AdminRegistrationMetricsResponse {
	generatedAtIso: string;
	unpaidCarts: AdminUnpaidCartMetrics;
	timeToPay: AdminTimeToPayMetrics;
	bufferUsage: AdminClassBufferUsageDto[];
}
