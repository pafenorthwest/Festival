import {
	type FestivalRegistrationWindow,
	type FestivalSummary,
	isFestivalRegistrationOpen,
	isValidIanaTimezone,
	type UpdateFestivalRegistrationWindowInput,
	validateFestivalRegistrationWindow,
} from "@festival/common";

const LOCAL_INPUT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const LOCAL_INPUT_WITH_SECONDS_PATTERN =
	/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d{1,3})?)?$/;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function resolveReadyOrganizationTimezone(
	organization: { slug: string; timezone?: string | null } | null | undefined,
	routeSlug: string,
	isOrganizationLoading = false,
): string | null {
	if (!organization || isOrganizationLoading) {
		return null;
	}
	if (organization.slug.toLowerCase() !== routeSlug.trim().toLowerCase()) {
		return null;
	}
	const tz = organization.timezone?.trim();
	return tz && isValidIanaTimezone(tz) ? tz : "UTC";
}

export function resolveAppOrganizationTimezone(app: {
	organization: () =>
		| { slug: string; timezone?: string | null }
		| null
		| undefined;
	route: () => { kind: string; slug?: string };
	isOrganizationLoading: () => boolean;
}): string | null {
	const route = app.route();
	return typeof route.slug === "string"
		? resolveReadyOrganizationTimezone(
				app.organization(),
				route.slug,
				app.isOrganizationLoading(),
			)
		: null;
}

export function toRegistrationWindowInputValue(
	value?: string | null,
	timezone = "UTC",
): string {
	const trimmed = value?.trim() ?? "";
	if (!trimmed) {
		return "";
	}
	if (LOCAL_INPUT_PATTERN.test(trimmed)) {
		return trimmed;
	}
	const localSecondsMatch = LOCAL_INPUT_WITH_SECONDS_PATTERN.exec(trimmed);
	if (localSecondsMatch) {
		return `${localSecondsMatch[1]}T${localSecondsMatch[2]}`;
	}
	if (DATE_ONLY_PATTERN.test(trimmed)) {
		return `${trimmed}T00:00`;
	}
	const parsed = new Date(trimmed);
	if (Number.isNaN(parsed.getTime())) {
		return trimmed.slice(0, 16);
	}
	const tz = isValidIanaTimezone(timezone) ? timezone : "UTC";
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: tz,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
	}).formatToParts(parsed);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((item) => item.type === type)?.value ?? "";
	const year = part("year");
	const month = part("month");
	const day = part("day");
	const hour = part("hour");
	const minute = part("minute");
	if (!year || !month || !day || !hour || !minute) {
		return "";
	}
	return `${year}-${month}-${day}T${hour}:${minute}`;
}

export function formatRegistrationWindowTimestamp(
	value: string,
	timezone = "UTC",
): string {
	const inputVal = toRegistrationWindowInputValue(value, timezone);
	if (!inputVal) {
		return value;
	}
	return inputVal.replace("T", " ");
}

export function formatFestivalRegistrationWindow(
	festival: Pick<
		FestivalSummary,
		"registrationOpensAt" | "registrationClosesAt"
	>,
	timezone: string | null = "UTC",
	now = new Date(),
	unavailableText = "Loading registration window...",
): string {
	const opensAt = festival.registrationOpensAt?.trim() ?? "";
	const closesAt = festival.registrationClosesAt?.trim() ?? "";
	if (!opensAt || !closesAt) {
		return "Registration window not set (Closed)";
	}
	if (!timezone) {
		return unavailableText;
	}
	const open = isFestivalRegistrationOpen(festival, now, timezone);
	const opensFormatted = formatRegistrationWindowTimestamp(opensAt, timezone);
	const closesFormatted = formatRegistrationWindowTimestamp(closesAt, timezone);
	return `${opensFormatted} – ${closesFormatted} (${open ? "Open" : "Closed"})`;
}

export function formatAdminFestivalWindow(
	festival: Pick<
		FestivalSummary,
		"registrationOpensAt" | "registrationClosesAt"
	>,
	timezone: string | null,
	orgLoadError: string,
): string {
	return formatFestivalRegistrationWindow(
		festival,
		timezone,
		undefined,
		orgLoadError
			? "Registration window unavailable (organization timezone failed to load)."
			: undefined,
	);
}

export function toFestivalErrorMessage(
	reason: unknown,
	fallback: string,
): string {
	return reason instanceof Error ? reason.message : fallback;
}

export function buildRegistrationWindowPayload(
	opensAtDraft?: string | null,
	closesAtDraft?: string | null,
	timezone = "UTC",
	original?: FestivalRegistrationWindow,
): {
	isValid: boolean;
	error: string;
	payload: UpdateFestivalRegistrationWindowInput;
} {
	const tz = isValidIanaTimezone(timezone) ? timezone : "UTC";
	// Minute-only inputs cannot retain seconds or distinguish repeated DST hours.
	const preserveUnchanged = (
		draft: string | null | undefined,
		stored: string | null | undefined,
	) => {
		const value = draft?.trim() || null;
		return original &&
			value === (toRegistrationWindowInputValue(stored, tz) || null)
			? stored?.trim() || null
			: value;
	};
	const rawOpens = preserveUnchanged(
		opensAtDraft,
		original?.registrationOpensAt,
	);
	const rawCloses = preserveUnchanged(
		closesAtDraft,
		original?.registrationClosesAt,
	);
	const validation = validateFestivalRegistrationWindow(
		{
			registrationOpensAt: rawOpens,
			registrationClosesAt: rawCloses,
		},
		tz,
	);
	return {
		isValid: validation.isValid,
		error: validation.errors.join(" "),
		payload: {
			registrationOpensAt: rawOpens,
			registrationClosesAt: rawCloses,
		},
	};
}

export function extractApiErrorStatus(reason: unknown): number | undefined {
	if (typeof reason === "object" && reason !== null && "status" in reason) {
		const status = (reason as { status?: unknown }).status;
		return typeof status === "number" ? status : undefined;
	}
	return undefined;
}
