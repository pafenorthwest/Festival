import type { AdminRegistrationMetricsResponse } from "@festival/common";
import { createEffect, createSignal, For, on, Show } from "solid-js";
import { getAdminRegistrationMetrics } from "../lib/api/admin-registration-metrics.js";
import { formatRecoveryTime } from "../pages/adminClassCheckoutRecoveryHelpers.js";
import { Button } from "./Button.js";

function formatMinutes(value: number | null): string {
	return value === null ? "—" : `${value}m`;
}

function errorMessage(reason: unknown): string {
	return reason instanceof Error && reason.message
		? reason.message
		: "Registration surge metrics could not be loaded.";
}

export function AdminRegistrationSurgeMetrics(props: {
	slug: string;
	idToken?: string;
}) {
	const [metrics, setMetrics] =
		createSignal<AdminRegistrationMetricsResponse | null>(null);
	const [loading, setLoading] = createSignal(true);
	const [error, setError] = createSignal<string | null>(null);

	let latestRequest = 0;

	async function load() {
		if (!props.slug) return;
		const request = ++latestRequest;
		setLoading(true);
		setError(null);
		try {
			const response = await getAdminRegistrationMetrics(
				props.slug,
				props.idToken,
			);
			if (request !== latestRequest) return;
			setMetrics(response);
		} catch (reason) {
			if (request !== latestRequest) return;
			setMetrics(null);
			setError(errorMessage(reason));
		} finally {
			if (request === latestRequest) setLoading(false);
		}
	}

	createEffect(
		on(
			() => props.slug,
			() => void load(),
		),
	);

	return (
		<section
			id="registration-surge-metrics"
			class="panel flow-panel"
			aria-labelledby="registration-surge-metrics-title"
			style="margin-top: 1.5rem;"
		>
			<div style="display: flex; justify-content: space-between; align-items: center; gap: 1rem; flex-wrap: wrap;">
				<div>
					<h3 id="registration-surge-metrics-title">
						Registration Surge Metrics
					</h3>
					<p class="muted">
						Read-only snapshot of unpaid carts, time-to-pay proxy, and class
						capacity buffer usage.
					</p>
				</div>
				<Button
					type="button"
					variant="secondary"
					disabled={loading()}
					onClick={() => void load()}
				>
					{loading() ? "Refreshing…" : "Refresh"}
				</Button>
			</div>

			<Show when={error()}>
				{(message) => (
					<div class="alert alert-error" role="alert">
						<p>{message()}</p>
					</div>
				)}
			</Show>

			<Show when={loading() && !metrics()}>
				<p class="muted" role="status">
					Loading registration surge metrics…
				</p>
			</Show>

			<Show when={metrics()}>
				{(data) => (
					<div class="flow-panel">
						<p class="muted small-copy">
							Updated {formatRecoveryTime(data().generatedAtIso)}
						</p>

						<div class="admin-card-grid">
							<div class="admin-workflow-card">
								<strong>Active unpaid carts</strong>
								<span>{data().unpaidCarts.activeUnpaidCarts}</span>
							</div>
							<div class="admin-workflow-card">
								<strong>Abandoned carts</strong>
								<span>{data().unpaidCarts.abandonedCarts}</span>
							</div>
							<div class="admin-workflow-card">
								<strong>Total carts</strong>
								<span>{data().unpaidCarts.totalCarts}</span>
							</div>
							<div class="admin-workflow-card">
								<strong>Time-to-pay median</strong>
								<span>{formatMinutes(data().timeToPay.medianMinutes)}</span>
							</div>
							<div class="admin-workflow-card">
								<strong>Time-to-pay p95</strong>
								<span>{formatMinutes(data().timeToPay.p95Minutes)}</span>
							</div>
							<div class="admin-workflow-card">
								<strong>Time-to-pay samples</strong>
								<span>{data().timeToPay.sampleCount}</span>
							</div>
						</div>

						<div style="display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));">
							<div>
								<h4>Cart status breakdown</h4>
								<Show
									when={data().unpaidCarts.cartStatusBreakdown.length > 0}
									fallback={<p class="muted">No checkout carts recorded.</p>}
								>
									<ul>
										<For each={data().unpaidCarts.cartStatusBreakdown}>
											{(entry) => (
												<li>
													<code>{entry.status}</code>: {entry.count}
												</li>
											)}
										</For>
									</ul>
								</Show>
							</div>
							<div>
								<h4>Intent status breakdown</h4>
								<Show
									when={data().unpaidCarts.intentStatusBreakdown.length > 0}
									fallback={<p class="muted">No checkout intents recorded.</p>}
								>
									<ul>
										<For each={data().unpaidCarts.intentStatusBreakdown}>
											{(entry) => (
												<li>
													<code>{entry.status}</code>: {entry.count}
												</li>
											)}
										</For>
									</ul>
								</Show>
							</div>
							<div>
								<h4>Time-to-pay buckets</h4>
								<ul>
									<For each={data().timeToPay.buckets}>
										{(bucket) => (
											<li>
												<code>{bucket.label}</code>: {bucket.count}
											</li>
										)}
									</For>
								</ul>
							</div>
						</div>

						<div>
							<h4>Class buffer usage</h4>
							<Show
								when={data().bufferUsage.length > 0}
								fallback={<p class="muted">No classes configured.</p>}
							>
								<div class="table-scroll">
									<table class="registration-report-table">
										<thead>
											<tr>
												<th scope="col">Festival</th>
												<th scope="col">Class</th>
												<th scope="col">Registered</th>
												<th scope="col">Capacity</th>
												<th scope="col">Buffer left</th>
												<th scope="col">Utilization</th>
												<th scope="col">Allocated snapshots</th>
												<th scope="col">Over-capacity allocs</th>
											</tr>
										</thead>
										<tbody>
											<For each={data().bufferUsage}>
												{(row) => (
													<tr>
														<td>{row.festivalShortName}</td>
														<td>{row.classDisplayName}</td>
														<td>{row.registeredCount}</td>
														<td>{row.capacity}</td>
														<td>{row.remainingBuffer}</td>
														<td>{row.utilizationPercent}%</td>
														<td>{row.allocatedCount}</td>
														<td>{row.overCapacityAllocationCount}</td>
													</tr>
												)}
											</For>
										</tbody>
									</table>
								</div>
							</Show>
						</div>
					</div>
				)}
			</Show>
		</section>
	);
}
