import {
	ACTIVE_CLASS_REGISTRATION_STATES,
	AppError,
	type ClassRegistrationState,
	SUBMITTED_ACTIVE_CLASS_REGISTRATION_STATES,
	TERMINAL_CLASS_REGISTRATION_STATES,
} from "@festival/common";

export const INITIAL_CLASS_REGISTRATION_STATES: readonly ClassRegistrationState[] =
	["draft", "waitlist", "registered"] as const;

export const ALLOWED_CLASS_REGISTRATION_TRANSITIONS: Readonly<
	Record<ClassRegistrationState, readonly ClassRegistrationState[]>
> = {
	draft: ["waitlist", "registered", "discarded"],
	waitlist: ["available_for_registration", "withdrawn"],
	available_for_registration: ["waitlist", "registered", "withdrawn"],
	registered: ["withdrawn"],
	withdrawn: [],
	discarded: [],
};

const ACTIVE_STATE_SET: ReadonlySet<ClassRegistrationState> = new Set(
	ACTIVE_CLASS_REGISTRATION_STATES,
);
const SUBMITTED_ACTIVE_STATE_SET: ReadonlySet<ClassRegistrationState> = new Set(
	SUBMITTED_ACTIVE_CLASS_REGISTRATION_STATES,
);
const TERMINAL_STATE_SET: ReadonlySet<ClassRegistrationState> = new Set(
	TERMINAL_CLASS_REGISTRATION_STATES,
);

export function isActiveClassRegistrationState(
	state: ClassRegistrationState,
): boolean {
	return ACTIVE_STATE_SET.has(state);
}

export function isSubmittedActiveClassRegistrationState(
	state: ClassRegistrationState,
): boolean {
	return SUBMITTED_ACTIVE_STATE_SET.has(state);
}

export function isTerminalClassRegistrationState(
	state: ClassRegistrationState,
): boolean {
	return TERMINAL_STATE_SET.has(state);
}

export function canTransitionClassRegistrationState(
	fromState: ClassRegistrationState | null,
	toState: ClassRegistrationState,
): boolean {
	if (fromState === null) {
		return INITIAL_CLASS_REGISTRATION_STATES.includes(toState);
	}
	return ALLOWED_CLASS_REGISTRATION_TRANSITIONS[fromState].includes(toState);
}

export function assertValidClassRegistrationTransition(
	fromState: ClassRegistrationState | null,
	toState: ClassRegistrationState,
): void {
	if (!canTransitionClassRegistrationState(fromState, toState)) {
		const source = fromState ?? "*";
		throw new AppError(
			`Invalid class registration transition from '${source}' to '${toState}'.`,
			409,
		);
	}
}
