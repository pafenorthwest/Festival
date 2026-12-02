import { describe, expect, test } from "bun:test";
import {
	CLASS_REGISTRATION_STATES,
	type ClassRegistrationState,
} from "@festival/common";
import {
	ALLOWED_CLASS_REGISTRATION_TRANSITIONS,
	assertValidClassRegistrationTransition,
	canTransitionClassRegistrationState,
	isActiveClassRegistrationState,
	isSubmittedActiveClassRegistrationState,
	isTerminalClassRegistrationState,
} from "../../../src/domains/class-registration/index.js";

const VALID_CREATION_TARGETS: readonly ClassRegistrationState[] = [
	"draft",
	"waitlist",
	"registered",
];

const EXPECTED_TRANSITIONS: Record<
	ClassRegistrationState,
	readonly ClassRegistrationState[]
> = {
	draft: ["waitlist", "registered", "discarded"],
	waitlist: ["available_for_registration", "withdrawn"],
	available_for_registration: ["waitlist", "registered", "withdrawn"],
	registered: ["withdrawn"],
	withdrawn: [],
	discarded: [],
};

describe("class-registration state machine", () => {
	test("covers all 6 canonical registration states", () => {
		expect(CLASS_REGISTRATION_STATES).toEqual([
			"draft",
			"waitlist",
			"available_for_registration",
			"registered",
			"withdrawn",
			"discarded",
		]);
		expect(Object.keys(ALLOWED_CLASS_REGISTRATION_TRANSITIONS).sort()).toEqual(
			[...CLASS_REGISTRATION_STATES].sort(),
		);
	});

	test("allows exact initial creation states [*]->draft|waitlist|registered and forbids others", () => {
		for (const target of CLASS_REGISTRATION_STATES) {
			const expected = VALID_CREATION_TARGETS.includes(target);
			expect(canTransitionClassRegistrationState(null, target)).toBe(expected);
			if (expected) {
				expect(() =>
					assertValidClassRegistrationTransition(null, target),
				).not.toThrow();
			} else {
				expect(() =>
					assertValidClassRegistrationTransition(null, target),
				).toThrow();
			}
		}
	});

	test("enforces exact allowed and forbidden state-to-state transition matrix", () => {
		for (const fromState of CLASS_REGISTRATION_STATES) {
			const allowedTargets = EXPECTED_TRANSITIONS[fromState];
			for (const toState of CLASS_REGISTRATION_STATES) {
				const expected = allowedTargets.includes(toState);
				expect(canTransitionClassRegistrationState(fromState, toState)).toBe(
					expected,
				);
				if (expected) {
					expect(() =>
						assertValidClassRegistrationTransition(fromState, toState),
					).not.toThrow();
				} else {
					expect(() =>
						assertValidClassRegistrationTransition(fromState, toState),
					).toThrow();
				}
			}
		}
	});

	test("explicitly forbids key invalid lifecycle jumps and terminal exits", () => {
		const forbiddenPairs: Array<
			[ClassRegistrationState, ClassRegistrationState]
		> = [
			["draft", "available_for_registration"],
			["draft", "withdrawn"],
			["waitlist", "registered"],
			["waitlist", "draft"],
			["waitlist", "discarded"],
			["registered", "waitlist"],
			["registered", "available_for_registration"],
			["registered", "draft"],
			["registered", "discarded"],
			["withdrawn", "draft"],
			["withdrawn", "waitlist"],
			["withdrawn", "available_for_registration"],
			["withdrawn", "registered"],
			["withdrawn", "withdrawn"],
			["withdrawn", "discarded"],
			["discarded", "draft"],
			["discarded", "waitlist"],
			["discarded", "available_for_registration"],
			["discarded", "registered"],
			["discarded", "withdrawn"],
			["discarded", "discarded"],
		];
		for (const [fromState, toState] of forbiddenPairs) {
			expect(canTransitionClassRegistrationState(fromState, toState)).toBe(
				false,
			);
			expect(() =>
				assertValidClassRegistrationTransition(fromState, toState),
			).toThrow();
		}
	});

	test("active, submitted active, and terminal helpers classify all 6 states", () => {
		expect(isActiveClassRegistrationState("draft")).toBe(true);
		expect(isActiveClassRegistrationState("waitlist")).toBe(true);
		expect(isActiveClassRegistrationState("available_for_registration")).toBe(
			true,
		);
		expect(isActiveClassRegistrationState("registered")).toBe(true);
		expect(isActiveClassRegistrationState("withdrawn")).toBe(false);
		expect(isActiveClassRegistrationState("discarded")).toBe(false);

		expect(isSubmittedActiveClassRegistrationState("draft")).toBe(false);
		expect(isSubmittedActiveClassRegistrationState("waitlist")).toBe(true);
		expect(
			isSubmittedActiveClassRegistrationState("available_for_registration"),
		).toBe(true);
		expect(isSubmittedActiveClassRegistrationState("registered")).toBe(true);
		expect(isSubmittedActiveClassRegistrationState("withdrawn")).toBe(false);
		expect(isSubmittedActiveClassRegistrationState("discarded")).toBe(false);

		expect(isTerminalClassRegistrationState("draft")).toBe(false);
		expect(isTerminalClassRegistrationState("waitlist")).toBe(false);
		expect(isTerminalClassRegistrationState("available_for_registration")).toBe(
			false,
		);
		expect(isTerminalClassRegistrationState("registered")).toBe(false);
		expect(isTerminalClassRegistrationState("withdrawn")).toBe(true);
		expect(isTerminalClassRegistrationState("discarded")).toBe(true);
	});
});
