import type {
	RepertoirePiece,
	SubtypeDependencyDescriptor,
} from "@festival/common";
import {
	getRepertoirePolicyError,
	hasPieceDraftContent,
	type RepertoirePieceDraft,
	validatePieceComposer,
	validatePieceDuration,
	validatePieceTitle,
} from "../../pages/festivalRegistrationHelpers.js";
import type { ClassOptionEligibilityInfo } from "../../pages/useClassOptionEligibility.js";

export type RegistrationBlockerCategory =
	| "pending_checkout"
	| "selection"
	| "age_snapshot"
	| "instrument"
	| "repertoire"
	| "prerequisite"
	| "duplicate"
	| "capacity"
	| "window"
	| "eligibility";

export interface RegistrationBlocker {
	id: string;
	category: RegistrationBlockerCategory;
	message: string;
	action?: "retry_eligibility";
}

export interface WorkspaceClassBlockerSummary {
	classId: string;
	className: string;
	info?: ClassOptionEligibilityInfo;
	isWaitlist?: boolean;
	isRegistrationOpen?: boolean;
	isPurchased?: boolean;
	inCart?: boolean;
}

export interface CollectRegistrationBlockersInput {
	view: "workspace" | "class";
	hasPendingCheckout?: boolean;
	hasActiveCartCheckoutSubmission?: boolean;
	childId?: string;
	hasValidAgeSnapshot?: boolean;
	divisionId?: string;
	teacherId?: string;
	instrumentsRequired?: boolean;
	instrumentValid?: boolean;
	pieces?: readonly RepertoirePiece[];
	pieceDraft?: RepertoirePieceDraft | null;
	pieceDirty?: boolean;
	maxPieces?: number;
	performanceMinutes?: number;
	eligibilityLoading?: boolean;
	eligibilityError?: string | null;
	selectedClassName?: string;
	selectedClassEligibility?: ClassOptionEligibilityInfo;
	isSelectedClassWaitlist?: boolean;
	isSelectedClassOpen?: boolean;
	isSelectedClassPurchased?: boolean;
	isSelectedClassInCart?: boolean;
	isOfferCompletion?: boolean;
	capacityChanged?: boolean;
	workspaceClasses?: readonly WorkspaceClassBlockerSummary[];
}

export function formatPrerequisiteBlockerMessage(
	descriptor?: SubtypeDependencyDescriptor,
	className?: string,
): string {
	const prereqName =
		descriptor?.requiredSubtypeName?.trim() || "a prerequisite class";
	const prefix = className ? `${className} requires ` : "Requires ";
	const matches =
		descriptor?.matchingClassNames?.filter((name) => name.trim().length > 0) ??
		[];
	if (matches.length > 0) {
		const list = matches.join(" or ");
		return `${prefix}${prereqName}: select and add ${list} to your cart (or complete its registration) first.`;
	}
	return `${prefix}${prereqName}, but no matching class is available in this festival catalog. Please contact the festival organizer for assistance.`;
}

function collectRepertoireBlockers(
	input: CollectRegistrationBlockersInput,
	blockers: RegistrationBlocker[],
) {
	const pieces = input.pieces ?? [];
	if (pieces.length === 0) {
		blockers.push({
			id: "repertoire-missing",
			category: "repertoire",
			message: "Save at least one repertoire piece before continuing.",
		});
	}
	if (input.pieceDirty) {
		blockers.push({
			id: "repertoire-dirty",
			category: "repertoire",
			message: "Save or discard your unsaved piece changes before continuing.",
		});
	}
	let titleErr: string | null = null;
	let composerErr: string | null = null;
	let durationErr: string | null = null;
	for (const piece of pieces) {
		if (!titleErr) {
			titleErr = validatePieceTitle(piece.title, piece.catalogWorkId);
		}
		if (!composerErr) {
			composerErr = validatePieceComposer(piece.composer);
		}
		if (!durationErr) {
			const total = piece.durationSeconds;
			durationErr = validatePieceDuration(Math.floor(total / 60), total % 60);
		}
	}
	const draft = input.pieceDraft;
	if (draft && hasPieceDraftContent(draft)) {
		if (!titleErr) {
			titleErr = validatePieceTitle(draft.title, draft.catalogWorkId);
		}
		if (!composerErr) {
			composerErr = validatePieceComposer(draft.composer);
		}
		if (!durationErr) {
			durationErr = validatePieceDuration(
				draft.durationMinutes,
				draft.durationSeconds,
			);
		}
	}
	if (titleErr) {
		blockers.push({
			id: "repertoire-invalid-title",
			category: "repertoire",
			message: `Piece title: ${titleErr}`,
		});
	}
	if (composerErr) {
		blockers.push({
			id: "repertoire-invalid-composer",
			category: "repertoire",
			message: `Piece composer: ${composerErr}`,
		});
	}
	if (durationErr) {
		blockers.push({
			id: "repertoire-invalid-duration",
			category: "repertoire",
			message: `Piece duration: ${durationErr}`,
		});
	}
	if (pieces.length > 0 && input.maxPieces !== undefined) {
		const policyErr = getRepertoirePolicyError(
			pieces,
			input.maxPieces,
			input.performanceMinutes,
		);
		if (policyErr) {
			blockers.push({
				id: "repertoire-policy",
				category: "repertoire",
				message: policyErr,
			});
		}
	}
}

function collectClassEligibilityBlockers(
	input: CollectRegistrationBlockersInput,
	blockers: RegistrationBlocker[],
) {
	if (input.isSelectedClassInCart) {
		blockers.push({
			id: "duplicate-in-cart",
			category: "duplicate",
			message: "This performer is already in your cart for this class.",
		});
	}
	if (input.isSelectedClassPurchased && !input.isOfferCompletion) {
		blockers.push({
			id: "duplicate-registered",
			category: "duplicate",
			message: "This performer is already registered for this class.",
		});
	}
	if (input.isOfferCompletion) return;

	const info = input.selectedClassEligibility;
	if (
		info?.reasonCode === "ALREADY_REGISTERED" &&
		!input.isSelectedClassPurchased
	) {
		blockers.push({
			id: "duplicate-registered",
			category: "duplicate",
			message: "This performer is already registered for this class.",
		});
	}
	if (info?.reasonCode === "MISSING_PREREQUISITE") {
		blockers.push({
			id: "prerequisite-missing",
			category: "prerequisite",
			message: formatPrerequisiteBlockerMessage(
				info.missingPrerequisite ?? info.dependencyDescriptor,
				input.selectedClassName,
			),
		});
	}
	if (
		input.capacityChanged ||
		input.isSelectedClassWaitlist ||
		info?.reasonCode === "SOLD_OUT"
	) {
		blockers.push({
			id: "capacity-sold-out",
			category: "capacity",
			message:
				"This class is currently full. Submit your details below to join the waitlist ($0) without checkout.",
		});
	}
	if (
		input.isSelectedClassOpen === false ||
		info?.reasonCode === "REGISTRATION_CLOSED"
	) {
		blockers.push({
			id: "window-closed",
			category: "window",
			message: "Registration is currently closed for this class.",
		});
	}
}

function collectWorkspaceClassBlockers(
	classes: readonly WorkspaceClassBlockerSummary[],
	blockers: RegistrationBlocker[],
) {
	for (const cls of classes) {
		const info = cls.info;
		if (info?.reasonCode === "MISSING_PREREQUISITE") {
			blockers.push({
				id: `prerequisite-${cls.classId}`,
				category: "prerequisite",
				message: formatPrerequisiteBlockerMessage(
					info.missingPrerequisite ?? info.dependencyDescriptor,
					cls.className,
				),
			});
		} else if (
			cls.isRegistrationOpen === false ||
			info?.reasonCode === "REGISTRATION_CLOSED"
		) {
			blockers.push({
				id: `window-closed-${cls.classId}`,
				category: "window",
				message: `${cls.className}: registration is currently closed.`,
			});
		} else if (cls.isWaitlist || info?.reasonCode === "SOLD_OUT") {
			blockers.push({
				id: `capacity-sold-out-${cls.classId}`,
				category: "capacity",
				message: `${cls.className} is full — select Join Waitlist to submit your details without checkout.`,
			});
		}
	}
}

export function collectRegistrationBlockers(
	input: CollectRegistrationBlockersInput,
): RegistrationBlocker[] {
	const blockers: RegistrationBlocker[] = [];

	if (input.hasPendingCheckout || input.hasActiveCartCheckoutSubmission) {
		blockers.push({
			id: "pending-checkout",
			category: "pending_checkout",
			message:
				"Finish or resolve your pending checkout before adding or changing registrations.",
		});
	}

	if (!input.childId) {
		blockers.push({
			id: "selection-child",
			category: "selection",
			message: "Select a performer to continue.",
		});
	} else if (input.hasValidAgeSnapshot === false) {
		blockers.push({
			id: "age-snapshot-invalid",
			category: "age_snapshot",
			message:
				"Confirm the performer's birthdate above to verify age eligibility.",
		});
	}

	if (!input.divisionId) {
		blockers.push({
			id: "selection-division",
			category: "selection",
			message: "Select a division to continue.",
		});
	}
	if (!input.teacherId) {
		blockers.push({
			id: "selection-teacher",
			category: "selection",
			message: "Select a registered teacher to continue.",
		});
	}

	if (input.view === "class") {
		if (input.instrumentsRequired && !input.instrumentValid) {
			blockers.push({
				id: "instrument-missing",
				category: "instrument",
				message: "Select an instrument for this performance.",
			});
		}
		collectRepertoireBlockers(input, blockers);
		collectClassEligibilityBlockers(input, blockers);
	} else if (input.workspaceClasses?.length) {
		collectWorkspaceClassBlockers(input.workspaceClasses, blockers);
	}

	if (input.eligibilityLoading) {
		blockers.push({
			id: "eligibility-loading",
			category: "eligibility",
			message: "Checking class eligibility…",
		});
	}
	if (input.eligibilityError) {
		blockers.push({
			id: "eligibility-error",
			category: "eligibility",
			message: input.eligibilityError,
			action: "retry_eligibility",
		});
	}

	return blockers;
}
