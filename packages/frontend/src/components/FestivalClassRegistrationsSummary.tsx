import type {
	AdminClassRegistrationEntryDto,
	AdminClassRegistrationsResponse,
} from "@festival/common";
import { For, Show } from "solid-js";
import { formatWaitlistTimestamp } from "../pages/festivalAdminClassesHelpers.js";

export function RegistrationCountsGrid(props: {
	counts: AdminClassRegistrationsResponse["counts"];
}) {
	return (
		<div class="admin-card-grid" data-testid="registration-counts">
			<div class="panel">
				<span class="muted">Waitlist</span>
				<strong data-testid="count-waitlist">{props.counts.waitlist}</strong>
			</div>
			<div class="panel">
				<span class="muted">Available for registration</span>
				<strong data-testid="count-available">
					{props.counts.availableForRegistration}
				</strong>
			</div>
			<div class="panel">
				<span class="muted">Registered</span>
				<strong data-testid="count-registered">
					{props.counts.registered}
				</strong>
			</div>
			<div class="panel">
				<span class="muted">Withdrawn history</span>
				<strong data-testid="count-withdrawn">{props.counts.withdrawn}</strong>
			</div>
		</div>
	);
}

export function OpenOffersContactSummary(props: {
	contacts: AdminClassRegistrationsResponse["openOfferContacts"];
}) {
	return (
		<Show when={props.contacts.length > 0}>
			<section
				class="panel flow-panel"
				data-testid="open-offers-contact-summary"
			>
				<h4>Open Offers Contact Summary</h4>
				<p class="muted">
					Deduplicated parent contacts with open offers for manual follow-up.
				</p>
				<div class="listing-table">
					<div class="listing-table-header">
						<span>Parent</span>
						<span>Email</span>
						<span>Phone</span>
						<span>Offers</span>
						<span>Last offer</span>
					</div>
					<For each={props.contacts}>
						{(contact) => (
							<div class="listing-table-row">
								<span>{contact.parentName}</span>
								<span>{contact.parentEmail ?? "—"}</span>
								<span>{contact.parentPhone ?? "—"}</span>
								<span>{contact.offerCount}</span>
								<span>
									{contact.lastOfferedAt
										? formatWaitlistTimestamp(contact.lastOfferedAt)
										: "—"}
								</span>
							</div>
						)}
					</For>
				</div>
			</section>
		</Show>
	);
}

export function WithdrawnHistorySection(props: {
	entries: AdminClassRegistrationEntryDto[];
}) {
	return (
		<section class="flow-panel" data-testid="section-withdrawn">
			<h4>Withdrawn History ({props.entries.length})</h4>
			<Show
				when={props.entries.length > 0}
				fallback={<p class="muted">No withdrawn registrations.</p>}
			>
				<div class="listing-table">
					<div class="listing-table-header">
						<span>Performer</span>
						<span>Parent</span>
						<span>Withdrawn</span>
						<span>Status</span>
					</div>
					<For each={props.entries}>
						{(entry) => (
							<div class="listing-table-row">
								<span>
									<strong>{entry.childName?.trim() || entry.childId}</strong>
								</span>
								<span>
									{entry.parentName}
									<Show when={entry.parentEmail}>
										<div class="muted">{entry.parentEmail}</div>
									</Show>
								</span>
								<span>
									{entry.withdrawnAt
										? formatWaitlistTimestamp(entry.withdrawnAt)
										: "—"}
								</span>
								<span class="badge badge-inactive">Withdrawn</span>
							</div>
						)}
					</For>
				</div>
			</Show>
		</section>
	);
}
