import { describe, expect, it, mock } from "bun:test";
import type {
	ClassEligibilityResult,
	RegistrationEligibleClass,
} from "@festival/common";

const clientSolid = await import("solid-js/dist/solid.js");
mock.module("solid-js", () => clientSolid);

const { createRoot, createSignal } = clientSolid;
const { createRegistrationCart } = await import(
	"../src/pages/registrationCartState.js"
);
const { useCartEligibility } = await import(
	"../src/pages/useCartEligibility.js"
);
const { useClassOptionEligibility } = await import(
	"../src/pages/useClassOptionEligibility.js"
);

const flushTicks = (delayMs = 25) =>
	new Promise((resolve) => setTimeout(resolve, delayMs));

const runInRoot = (fn: () => Promise<void>) =>
	new Promise<void>((resolve, reject) => {
		createRoot(async (dispose) => {
			try {
				await fn();
				resolve();
			} catch (err) {
				reject(err);
			} finally {
				dispose();
			}
		});
	});

const makeClass = (
	id: string,
	displayName: string,
	classSubtypeId: string,
	availability: "open" | "waitlist" = "open",
): RegistrationEligibleClass => ({
	id,
	displayName,
	divisionId: "div-junior",
	classSubtypeId,
	minimumAge: 6,
	maximumAge: 18,
	price: "50.00",
	maximumPerformancePieces: 2,
	performanceMinutes: 10,
	capacity: 10,
	availability,
});

const resultOf = (
	childId: string,
	festivalClassId: string,
	overrides: Partial<ClassEligibilityResult> = {},
): ClassEligibilityResult => ({
	childId,
	festivalClassId,
	eligible: true,
	isEligible: true,
	reasonCode: "AVAILABLE",
	availability: "open",
	message: "Class is available.",
	...overrides,
});

const soldOut = (childId: string, classId: string) =>
	resultOf(childId, classId, {
		eligible: false,
		isEligible: false,
		reasonCode: "SOLD_OUT",
		availability: "waitlist",
		message: "Class capacity reached.",
	});

const missingPrereq = (
	childId: string,
	classId: string,
	availability: "open" | "waitlist" = "open",
) =>
	resultOf(childId, classId, {
		eligible: false,
		isEligible: false,
		reasonCode: "MISSING_PREREQUISITE",
		availability,
		message: "Requires Solo prerequisite.",
		missingPrerequisite: {
			requiredSubtypeId: "sub-solo",
			requiredSubtypeName: "Solo",
		},
	});

const soloWaitlist = makeClass(
	"cls-solo",
	"Piano Solo",
	"sub-solo",
	"waitlist",
);
const soloOpen = makeClass("cls-solo", "Piano Solo", "sub-solo", "open");
const concertoOpen = makeClass(
	"cls-concerto",
	"Piano Concerto",
	"sub-concerto",
);
const concertoWaitlist = makeClass(
	"cls-concerto",
	"Piano Concerto",
	"sub-concerto",
	"waitlist",
);
const ensembleOpen = makeClass(
	"cls-ensemble",
	"Piano Ensemble",
	"sub-ensemble",
);
const ensembleWaitlist = makeClass(
	"cls-ensemble",
	"Piano Ensemble",
	"sub-ensemble",
	"waitlist",
);

const subcase1aClasses = [soloWaitlist, concertoOpen, ensembleOpen];
const subcase1aResults = (childId: string) => [
	soldOut(childId, soloWaitlist.id),
	missingPrereq(childId, concertoOpen.id, "open"),
	resultOf(childId, ensembleOpen.id),
];

const setupHook = (
	initialClasses: RegistrationEligibleClass[],
	evaluator: NonNullable<
		Parameters<typeof useClassOptionEligibility>[0]["evaluator"]
	>,
	initialChildId = "child-a",
) => {
	const cart = createRegistrationCart();
	const [childId, setChildId] = createSignal(initialChildId);
	const [classes] = createSignal(initialClasses);
	const hook = useClassOptionEligibility({
		slug: "test-org",
		festivalSlug: "fest-2026",
		childId,
		classes,
		cart,
		evaluator,
	});
	return { cart, hook, setChildId };
};

describe("waitlist and ensemble capacity scenarios (frontend)", () => {
	it("Subcase 1a: Solo full, Concerto open blocked by MISSING_PREREQUISITE, Ensemble open", async () => {
		await runInRoot(async () => {
			const { hook } = setupHook(subcase1aClasses, async () => ({
				results: subcase1aResults("child-a"),
			}));

			await flushTicks();

			expect(hook.isWaitlist(soloWaitlist.id)).toBe(true);
			expect(hook.isWaitlist(concertoOpen.id)).toBe(false);
			expect(hook.getOption(concertoOpen.id)?.isEligible).toBe(false);
			expect(hook.getOption(concertoOpen.id)?.reasonCode).toBe(
				"MISSING_PREREQUISITE",
			);
			expect(hook.isWaitlist(ensembleOpen.id)).toBe(false);
			expect(hook.getOption(ensembleOpen.id)?.isEligible).toBe(true);
			expect(hook.getOption(ensembleOpen.id)?.reasonCode).toBe("AVAILABLE");
		});
	});

	it("Subcase 1b: Concerto full flashes waitlist before evaluation then flips false on MISSING_PREREQUISITE while Ensemble stays open", async () => {
		await runInRoot(async () => {
			let release!: (value: { results: ClassEligibilityResult[] }) => void;
			const deferred = new Promise<{ results: ClassEligibilityResult[] }>(
				(res) => {
					release = res;
				},
			);

			const { hook } = setupHook(
				[soloWaitlist, concertoWaitlist, ensembleOpen],
				() => deferred,
			);

			expect(hook.isWaitlist(concertoWaitlist.id)).toBe(true);
			expect(hook.isWaitlist(soloWaitlist.id)).toBe(true);
			expect(hook.isWaitlist(ensembleOpen.id)).toBe(false);

			release({
				results: [
					soldOut("child-a", soloWaitlist.id),
					missingPrereq("child-a", concertoWaitlist.id, "waitlist"),
					resultOf("child-a", ensembleOpen.id),
				],
			});

			await flushTicks();

			expect(hook.isWaitlist(concertoWaitlist.id)).toBe(false);
			expect(hook.getOption(concertoWaitlist.id)?.isEligible).toBe(false);
			expect(hook.getOption(concertoWaitlist.id)?.reasonCode).toBe(
				"MISSING_PREREQUISITE",
			);
			expect(hook.isWaitlist(ensembleOpen.id)).toBe(false);
			expect(hook.getOption(ensembleOpen.id)?.isEligible).toBe(true);
			expect(hook.getOption(ensembleOpen.id)?.reasonCode).toBe("AVAILABLE");
		});
	});

	it("Ensemble full reports waitlist independently of Solo and Concerto state", async () => {
		await runInRoot(async () => {
			const { hook } = setupHook(
				[soloOpen, concertoOpen, ensembleWaitlist],
				async () => ({
					results: [
						resultOf("child-a", soloOpen.id),
						missingPrereq("child-a", concertoOpen.id, "open"),
						soldOut("child-a", ensembleWaitlist.id),
					],
				}),
			);

			await flushTicks();

			expect(hook.isWaitlist(soloOpen.id)).toBe(false);
			expect(hook.isWaitlist(concertoOpen.id)).toBe(false);
			expect(hook.isWaitlist(ensembleWaitlist.id)).toBe(true);
			expect(hook.getOption(ensembleWaitlist.id)?.reasonCode).toBe("SOLD_OUT");
		});
	});

	it("Cart guard: Concerto stays ineligible while Solo is waitlisted, Ensemble adds cleanly", async () => {
		await runInRoot(async () => {
			const { cart, hook: options } = setupHook(subcase1aClasses, async () => ({
				results: subcase1aResults("child-a"),
			}));

			const cartEligibility = useCartEligibility({
				slug: "test-org",
				festivalSlug: "fest-2026",
				cart,
				evaluator: async (_slug, _fest, items) => ({
					results: items.map((item) =>
						item.festivalClassId === ensembleOpen.id
							? resultOf(item.childId, item.festivalClassId)
							: missingPrereq(item.childId, item.festivalClassId),
					),
				}),
			});

			await flushTicks();

			expect(options.isWaitlist(soloWaitlist.id)).toBe(true);
			expect(options.isEligible(concertoOpen.id)).toBe(false);
			expect(options.getOption(concertoOpen.id)?.reasonCode).toBe(
				"MISSING_PREREQUISITE",
			);
			expect(options.isEligible(ensembleOpen.id)).toBe(true);

			cart.addItem({
				childId: "child-a",
				childName: "Alice",
				divisionId: ensembleOpen.divisionId,
				divisionName: "Junior",
				teacherId: "teacher-1",
				teacherName: "Mozart",
				classId: ensembleOpen.id,
				className: ensembleOpen.displayName,
				priceCents: 5000,
				pieces: [],
			});

			await flushTicks();

			expect(cart.items()).toHaveLength(1);
			expect(cart.items()[0]?.classId).toBe(ensembleOpen.id);
			expect(cartEligibility.isItemEligible("child-a", ensembleOpen.id)).toBe(
				true,
			);
			expect(cartEligibility.isCartEligible()).toBe(true);
			expect(cartEligibility.hasIneligibleItems()).toBe(false);
		});
	});

	it("Multi-child isolation: switching selectedChildId updates Solo, Concerto, and Ensemble eligibility independently", async () => {
		await runInRoot(async () => {
			const { hook, setChildId } = setupHook(
				subcase1aClasses,
				async (_slug, _fest, items) => {
					if (items[0]?.childId === "child-a") {
						return { results: subcase1aResults("child-a") };
					}
					return {
						results: [
							resultOf("child-b", soloWaitlist.id, {
								eligible: false,
								isEligible: false,
								reasonCode: "ALREADY_REGISTERED",
								message: "Child is already registered in this class.",
							}),
							resultOf("child-b", concertoOpen.id),
							resultOf("child-b", ensembleOpen.id),
						],
					};
				},
			);

			await flushTicks();

			expect(hook.isWaitlist(soloWaitlist.id)).toBe(true);
			expect(hook.isEligible(concertoOpen.id)).toBe(false);
			expect(hook.getOption(concertoOpen.id)?.reasonCode).toBe(
				"MISSING_PREREQUISITE",
			);
			expect(hook.isEligible(ensembleOpen.id)).toBe(true);

			setChildId("child-b");
			await flushTicks();

			expect(hook.isWaitlist(soloWaitlist.id)).toBe(false);
			expect(hook.getOption(soloWaitlist.id)?.reasonCode).toBe(
				"ALREADY_REGISTERED",
			);
			expect(hook.isWaitlist(concertoOpen.id)).toBe(false);
			expect(hook.isEligible(concertoOpen.id)).toBe(true);
			expect(hook.getOption(concertoOpen.id)?.reasonCode).toBe("AVAILABLE");
			expect(hook.isEligible(ensembleOpen.id)).toBe(true);
		});
	});
});
