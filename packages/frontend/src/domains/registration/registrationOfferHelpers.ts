import type {
	CustomerClassRegistrationItem,
	RegistrationEligibleClass,
} from "@festival/common";

export type CustomerRegistrationWithPhase3 = CustomerClassRegistrationItem & {
	readonly registrationId?: string;
	readonly state?: string;
	readonly canCompleteOffer?: boolean;
	readonly offeredAt?: string | null;
	readonly instrumentId?: string | null;
	readonly metadata?:
		| (NonNullable<CustomerClassRegistrationItem["metadata"]> & {
				readonly instrumentId?: string | null;
		  })
		| null;
};

export function getOfferRegistrationId(
	item: CustomerRegistrationWithPhase3,
): string {
	return item.registrationId ?? item.entitlement.id;
}

export function extractOfferInstrumentId(
	item: CustomerRegistrationWithPhase3,
): string {
	return item.metadata?.instrumentId ?? item.instrumentId ?? "";
}

export function extractAvailableOffers(
	registrations: readonly CustomerClassRegistrationItem[] | undefined,
	festivalSlug: string,
): CustomerRegistrationWithPhase3[] {
	if (!registrations?.length) return [];
	return (registrations as readonly CustomerRegistrationWithPhase3[]).filter(
		(item) =>
			item.state === "available_for_registration" &&
			(!item.entitlement.festivalShortName ||
				item.entitlement.festivalShortName === festivalSlug),
	);
}

export function isRegistrationPurchased(
	item: CustomerClassRegistrationItem,
): boolean {
	const phase3 = item as CustomerRegistrationWithPhase3;
	if (phase3.state) {
		return phase3.state === "registered";
	}
	return (
		item.entitlement.status !== "cancelled" &&
		item.entitlement.status !== "revoked" &&
		item.entitlement.status !== "waitlisted"
	);
}

export function offerToEligibleClass(
	offer: CustomerRegistrationWithPhase3 | null | undefined,
): RegistrationEligibleClass | null {
	const fc = offer?.festivalClass;
	if (!fc) return null;
	return {
		id: fc.id,
		displayName: fc.displayName,
		divisionId: fc.divisionId,
		classSubtypeId: fc.classSubtypeId,
		requiresConcerto: fc.requiresConcerto,
		minimumAge: fc.minimumAge,
		maximumAge: fc.maximumAge,
		price: fc.price,
		maximumPerformancePieces: fc.maximumPerformancePieces,
		performanceMinutes: fc.performanceMinutes,
		capacity: fc.capacity,
		isRegistrationOpen: true,
	};
}
