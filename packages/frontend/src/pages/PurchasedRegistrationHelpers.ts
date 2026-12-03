import type {
	ClassRegistrationState,
	CustomerClassRegistrationItem,
	CustomerFestivalClassSummary,
	RepertoirePiece,
} from "@festival/common";
import {
	isClassRegistrationState,
	validateRepertoirePiece,
} from "@festival/common";
import type { UpdateRegistrationMetadataPayload } from "../lib/api.js";

export const KEEP_CURRENT_ACCOMPANIST = "__keep_current_accompanist__";
export const KEEP_CURRENT_TEACHER = "__keep_current_teacher__";

export type RegistrationLifecycleItem = CustomerClassRegistrationItem & {
	readonly registrationId?: string;
	readonly state?: ClassRegistrationState;
	readonly queuedAt?: string | null;
	readonly offeredAt?: string | null;
	readonly registeredAt?: string | null;
	readonly withdrawnAt?: string | null;
	readonly hasBlockingCheckout?: boolean;
	readonly canCompleteOffer?: boolean;
	readonly canWithdraw?: boolean;
	readonly canDiscard?: boolean;
};

export interface PurchasedRegistrationGroup {
	childId: string;
	name: string;
	registrations: RegistrationLifecycleItem[];
}

export function getRegistrationId(
	registration: RegistrationLifecycleItem,
): string {
	return registration.registrationId ?? registration.entitlement.id;
}

export function getRegistrationCanonicalState(
	registration: RegistrationLifecycleItem,
): ClassRegistrationState {
	if (isClassRegistrationState(registration.state)) {
		return registration.state;
	}
	const legacy = registration.entitlement.status as string;
	if (legacy === "confirmed") return "registered";
	if (legacy === "waitlisted") return "waitlist";
	if (legacy === "available_for_registration") {
		return "available_for_registration";
	}
	if (legacy === "draft") return "draft";
	if (legacy === "discarded") return "discarded";
	if (
		legacy === "withdrawn" ||
		legacy === "dropped" ||
		legacy === "transferred"
	) {
		return "withdrawn";
	}
	return "registered";
}

export function isVisibleFamilyRegistration(
	registration: RegistrationLifecycleItem,
): boolean {
	return getRegistrationCanonicalState(registration) !== "discarded";
}

export function hasBlockingCheckout(
	registration: RegistrationLifecycleItem,
): boolean {
	return Boolean(registration.hasBlockingCheckout);
}

export function canEditRegistrationTeacher(
	registration: RegistrationLifecycleItem,
): boolean {
	const state = getRegistrationCanonicalState(registration);
	return state === "waitlist" || state === "available_for_registration";
}

export function canWithdrawRegistration(
	registration: RegistrationLifecycleItem,
): boolean {
	const state = getRegistrationCanonicalState(registration);
	return (
		state === "waitlist" ||
		state === "available_for_registration" ||
		state === "registered"
	);
}

export function canDiscardRegistration(
	registration: RegistrationLifecycleItem,
): boolean {
	return getRegistrationCanonicalState(registration) === "draft";
}

export function buildCompleteOfferHref(
	slug: string,
	festivalShortName: string,
	classId: string,
	registrationId: string,
): string {
	return `/org/${slug}/festival/${festivalShortName}/register/class/${encodeURIComponent(classId)}?completeOffer=${encodeURIComponent(registrationId)}`;
}

export function buildResumeDraftHref(
	slug: string,
	festivalShortName: string,
	classId: string,
): string {
	return `/org/${slug}/festival/${festivalShortName}/register/class/${encodeURIComponent(classId)}`;
}

export function buildRegistrationActionCopy(
	action: "withdraw" | "discard",
	registration: RegistrationLifecycleItem,
): {
	title: string;
	description: string;
	note?: string;
	confirmLabel: string;
	blockingMessage: string;
} {
	const state = getRegistrationCanonicalState(registration);
	if (action === "discard") {
		return {
			title: "Discard draft registration?",
			description:
				"This draft will be permanently removed from your registrations list. You can start a new registration later while enrollment is open.",
			confirmLabel: "Discard draft",
			blockingMessage:
				"Checkout is in progress. Finish or cancel your active Shopify checkout before discarding this draft.",
		};
	}
	if (state === "registered") {
		return {
			title: "Withdraw from this class?",
			description:
				"Withdrawing releases this spot and moves the registration to your read-only withdrawn history.",
			note: "Refunds for paid registrations are not issued automatically here and are handled separately in Shopify by the festival organization.",
			confirmLabel: "Confirm withdrawal",
			blockingMessage:
				"Checkout is in progress. Finish or cancel your active Shopify checkout before withdrawing.",
		};
	}
	if (state === "available_for_registration") {
		return {
			title: "Withdraw offered registration?",
			description:
				"Withdrawing declines this available spot so it can be offered to the next family in line, and moves this entry to read-only history.",
			confirmLabel: "Confirm withdrawal",
			blockingMessage:
				"Checkout is in progress. Finish or cancel your active Shopify checkout before withdrawing.",
		};
	}
	return {
		title: "Withdraw from waitlist?",
		description:
			"Withdrawing removes this performer from the waitlist queue and moves this entry to your read-only withdrawn history.",
		confirmLabel: "Confirm withdrawal",
		blockingMessage:
			"Checkout is in progress. Finish or cancel your active Shopify checkout before withdrawing.",
	};
}

export function getEditableRegistrationPieces(
	registration: CustomerClassRegistrationItem,
): RepertoirePiece[] {
	const metadata = registration.metadata;
	if (!metadata) return [];
	const itemsByOrder = new Map(
		metadata.repertoireItems.map((item) => [item.displayOrder, item]),
	);
	return metadata.repertoireJson.map((piece, index) => {
		// JSON records the family's selection. The normalized row also reflects staff approvals and catalog deletions.
		if (
			!piece.catalogWorkId ||
			itemsByOrder.get(index + 1)?.catalogWorkId !== null
		) {
			return { ...piece };
		}
		const { catalogWorkId: _snapshotId, ...fields } = piece;
		return fields;
	});
}

export function groupPurchasedRegistrations(
	registrations: readonly RegistrationLifecycleItem[],
	festivalId = "",
): PurchasedRegistrationGroup[] {
	const groups = new Map<string, PurchasedRegistrationGroup>();
	for (const registration of registrations) {
		if (!isVisibleFamilyRegistration(registration)) continue;
		if (festivalId && registration.entitlement.festivalId !== festivalId)
			continue;
		const childId = registration.entitlement.childId;
		let group = groups.get(childId);
		if (!group) {
			group = {
				childId,
				name: registration.child?.name ?? "Performer name unavailable",
				registrations: [],
			};
			groups.set(childId, group);
		}
		group.registrations.push(registration);
	}
	return [...groups.values()];
}

/** The returned server policy and exact cutoff remain authoritative. */
export function canEditPurchasedRegistration(
	registration: RegistrationLifecycleItem,
	nowMs = Date.now(),
): boolean {
	const state = getRegistrationCanonicalState(registration);
	if (state === "withdrawn" || state === "discarded" || state === "draft") {
		return false;
	}
	if (state === "waitlist" || state === "available_for_registration") {
		return Boolean(registration.canEditMetadata && registration.festivalClass);
	}
	const cutoff = Date.parse(registration.metadataEditCutoffIso ?? "");
	return Boolean(
		registration.canEditMetadata &&
			registration.metadata &&
			registration.festivalClass &&
			Number.isFinite(cutoff) &&
			nowMs < cutoff,
	);
}

export function purchasedRegistrationReadOnlyReason(
	registration: RegistrationLifecycleItem,
	nowMs = Date.now(),
): string {
	const state = getRegistrationCanonicalState(registration);
	if (state === "withdrawn") {
		return "This registration has been withdrawn and is read-only.";
	}
	if (state === "draft") {
		return "Resume this draft on the registration page to finish editing.";
	}
	const cutoff = Date.parse(registration.metadataEditCutoffIso ?? "");
	if (Number.isFinite(cutoff) && nowMs >= cutoff) {
		return "The repertoire and accompanist editing cutoff has passed.";
	}
	return "Editing is unavailable for this registration. Its historical details may be incomplete.";
}

export function validatePurchasedRegistrationPieces(
	pieces: readonly RepertoirePiece[],
	configuration: Pick<
		CustomerFestivalClassSummary,
		"maximumPerformancePieces" | "performanceMinutes"
	>,
): string | null {
	if (pieces.length === 0) return "At least one valid piece is required.";
	if (pieces.length > configuration.maximumPerformancePieces) {
		return `This class permits no more than ${configuration.maximumPerformancePieces} pieces.`;
	}
	const errors: string[] = [];
	pieces.forEach((piece, index) => {
		validateRepertoirePiece(piece, index, errors);
	});
	if (errors.length > 0) return errors[0];
	if (
		pieces.reduce((total, piece) => total + piece.durationSeconds, 0) >
		configuration.performanceMinutes * 60
	) {
		return `Total performance duration must not exceed ${configuration.performanceMinutes} minutes.`;
	}
	return null;
}

/** Membership IDs in the read DTO are not interchangeable with customer IDs. */
export function purchasedRegistrationUpdate(
	pieces: readonly RepertoirePiece[],
	accompanistSelection: string,
	teacherSelection?: string,
): UpdateRegistrationMetadataPayload {
	return {
		pieces: pieces.map((piece) => ({ ...piece })),
		...(accompanistSelection !== KEEP_CURRENT_ACCOMPANIST
			? { accompanistId: accompanistSelection || null }
			: {}),
		...(teacherSelection !== undefined &&
		teacherSelection !== KEEP_CURRENT_TEACHER
			? { teacherMembershipId: teacherSelection || null }
			: {}),
	};
}

export function formatPurchasedCutoff(
	cutoffIso: string | null,
	orgTimezone?: string,
): string {
	if (!cutoffIso || !Number.isFinite(Date.parse(cutoffIso)))
		return "Date unavailable";
	return new Date(cutoffIso).toLocaleString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		hour: "numeric",
		minute: "2-digit",
		timeZoneName: "short",
		...(orgTimezone ? { timeZone: orgTimezone } : {}),
	});
}
