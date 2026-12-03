import { For, Show } from "solid-js";
import { Button } from "../../components/Button.js";
import {
	type CustomerRegistrationWithPhase3,
	getOfferRegistrationId,
} from "./registrationOfferHelpers.js";

export interface AvailableOffersSectionProps {
	offers: readonly CustomerRegistrationWithPhase3[];
	isInCart: (childId: string, classId: string) => boolean;
	isBlocked: boolean;
	onCompleteOffer: (offer: CustomerRegistrationWithPhase3) => void;
	onViewCart: () => void;
}

export function AvailableOffersSection(props: AvailableOffersSectionProps) {
	return (
		<Show when={props.offers.length > 0}>
			<section
				class="parent-panel"
				data-testid="available-offers-section"
				aria-labelledby="available-offers-heading"
			>
				<div class="parent-section-heading">
					<h2 id="available-offers-heading">Offers ready to complete</h2>
					<p class="muted">
						A spot opened from the waitlist. Review your saved details and add
						the registration to your cart to complete payment.
					</p>
				</div>
				<For each={props.offers}>
					{(offer) => {
						const regId = getOfferRegistrationId(offer);
						const inCart = () =>
							props.isInCart(
								offer.entitlement.childId,
								offer.entitlement.festivalClassId,
							);
						return (
							<article class="parent-list-row" data-offer-id={regId}>
								<div class="parent-row-main">
									<div class="parent-row-heading">
										<h3>
											{offer.festivalClass?.displayName ?? "Offered class"}
										</h3>
										<span class="parent-badge parent-status-available">
											Offer available
										</span>
									</div>
									<p class="muted">
										Performer: {offer.child?.name ?? "Performer"}
										{offer.metadata?.teacherName
											? ` · Teacher: ${offer.metadata.teacherName}`
											: ""}
									</p>
								</div>
								<div class="parent-row-actions">
									<Show when={offer.festivalClass?.price}>
										<strong>${offer.festivalClass?.price}</strong>
									</Show>
									<Show
										when={!inCart()}
										fallback={
											<Button
												type="button"
												variant="secondary"
												onClick={() => props.onViewCart()}
											>
												View cart
											</Button>
										}
									>
										<Button
											type="button"
											disabled={props.isBlocked}
											onClick={() => props.onCompleteOffer(offer)}
										>
											Complete registration
										</Button>
									</Show>
								</div>
							</article>
						);
					}}
				</For>
			</section>
		</Show>
	);
}
