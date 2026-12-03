import type { CustomerClassRegistrationsResponse } from "@festival/common";
import { useSearchParams } from "@solidjs/router";
import { createEffect, createMemo, type Resource } from "solid-js";
import type { ParentRegistrationWorkspace } from "../../lib/parent-registration-state.js";
import { readSafeResource } from "../../lib/readSafeResource.js";
import { buildFestivalRegistrationClassPath } from "../../lib/routes.js";
import {
	type CustomerRegistrationWithPhase3,
	extractAvailableOffers,
	extractOfferInstrumentId,
	getOfferRegistrationId,
} from "./registrationOfferHelpers.js";

export interface UseOfferCompletionOptions {
	slug: string;
	festivalSlug: string;
	view: () => "workspace" | "class" | "cart";
	selectedClassId: () => string;
	purchased: Resource<CustomerClassRegistrationsResponse | undefined>;
	workspace: ParentRegistrationWorkspace;
	navigate: (path: string) => void;
}

export function useOfferCompletion(options: UseOfferCompletionOptions) {
	const [searchParams] = useSearchParams();
	let hydratedOfferId: string | null = null;

	const completeOfferParam = createMemo(() => {
		const raw = searchParams.completeOffer;
		if (Array.isArray(raw)) return raw[0]?.trim() || "";
		return typeof raw === "string" ? raw.trim() : "";
	});

	const availableOffers = createMemo(() =>
		extractAvailableOffers(
			readSafeResource(options.purchased)?.registrations,
			options.festivalSlug,
		),
	);

	const completingOffer = createMemo<CustomerRegistrationWithPhase3 | null>(
		() => {
			const offerId = completeOfferParam();
			if (!offerId) return null;
			const match =
				availableOffers().find(
					(item) => getOfferRegistrationId(item) === offerId,
				) ?? null;
			if (!match) return null;
			const classId = options.selectedClassId();
			if (
				options.view() === "class" &&
				classId &&
				match.entitlement.festivalClassId !== classId
			) {
				return null;
			}
			return match;
		},
	);

	const completingOfferRegistrationId = () => {
		const offer = completingOffer();
		return offer ? getOfferRegistrationId(offer) : undefined;
	};

	function hydrateOffer(offer: CustomerRegistrationWithPhase3) {
		const childId = offer.entitlement.childId;
		const divisionId = offer.festivalClass?.divisionId ?? "";
		const teacherId = offer.metadata?.teacherMembershipId ?? "";
		const classId = offer.entitlement.festivalClassId;
		options.workspace.setChildId(childId);
		if (divisionId) options.workspace.setDivisionId(divisionId);
		if (teacherId) options.workspace.setTeacherId(teacherId);
		if (childId && divisionId && teacherId && classId) {
			const draft = options.workspace.classDraft({
				childId,
				divisionId,
				teacherId,
				classId,
			});
			draft.setAccompanistId(offer.metadata?.accompanistMembershipId ?? "");
			const instrumentId = extractOfferInstrumentId(offer);
			if (instrumentId) draft.setInstrumentId(instrumentId);
			if (offer.metadata?.repertoireJson?.length) {
				draft.setPieces([...offer.metadata.repertoireJson]);
			}
		}
		hydratedOfferId = getOfferRegistrationId(offer);
	}

	function startOfferCompletion(offer: CustomerRegistrationWithPhase3) {
		const offerId = getOfferRegistrationId(offer);
		hydrateOffer(offer);
		const classPath = buildFestivalRegistrationClassPath(
			options.slug,
			options.festivalSlug,
			offer.entitlement.festivalClassId,
		);
		options.navigate(
			`${classPath}?completeOffer=${encodeURIComponent(offerId)}`,
		);
	}

	createEffect(() => {
		const offer = completingOffer();
		if (!offer) {
			hydratedOfferId = null;
			return;
		}
		const offerId = getOfferRegistrationId(offer);
		if (options.view() === "workspace") {
			startOfferCompletion(offer);
			return;
		}
		if (options.view() === "class" && hydratedOfferId !== offerId) {
			hydrateOffer(offer);
		}
	});

	return {
		availableOffers,
		completingOffer,
		completingOfferRegistrationId,
		startOfferCompletion,
	};
}
