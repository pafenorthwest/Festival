import { For, Show } from "solid-js";
import { Button } from "../../components/Button.js";
import type { RegistrationBlocker } from "./registrationBlockers.js";

export interface RegistrationBlockersPanelProps {
	blockers: readonly RegistrationBlocker[];
	heading?: string;
	onRetryEligibility?: () => void;
}

export function RegistrationBlockersPanel(
	props: RegistrationBlockersPanelProps,
) {
	return (
		<Show when={props.blockers.length > 0}>
			<section
				class="parent-panel registration-blockers"
				role="status"
				aria-live="polite"
				data-testid="registration-blockers"
			>
				<p class="parent-eyebrow">
					{props.heading ?? "Action needed before continuing"}
				</p>
				<ul>
					<For each={props.blockers}>
						{(blocker) => (
							<li data-blocker-category={blocker.category}>
								<span>{blocker.message}</span>
								<Show
									when={
										blocker.action === "retry_eligibility" &&
										props.onRetryEligibility
									}
								>
									{" "}
									<Button
										type="button"
										variant="secondary"
										onClick={() => props.onRetryEligibility?.()}
									>
										Retry eligibility check
									</Button>
								</Show>
							</li>
						)}
					</For>
				</ul>
			</section>
		</Show>
	);
}
