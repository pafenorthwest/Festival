import { Button, type ButtonVariant } from "./Button.js";

interface FestivalDashboardButtonProps {
	festivalShortName: string;
	path: string;
	onNavigate: (path: string) => void;
	variant?: ButtonVariant;
}

export function FestivalDashboardButton(props: FestivalDashboardButtonProps) {
	return (
		<Button
			type="button"
			variant={props.variant}
			class="festival-dashboard-button"
			aria-label={`Open dashboard for ${props.festivalShortName}`}
			data-preload-path={props.path}
			onClick={() => props.onNavigate(props.path)}
		>
			<span class="material-symbols-outlined" aria-hidden="true">
				open_in_new
			</span>
			<span
				class="festival-dashboard-button-name"
				title={props.festivalShortName}
			>
				{props.festivalShortName}
			</span>
		</Button>
	);
}
