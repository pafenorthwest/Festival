import type {
	CustomerWaitlistEntryDto,
	RepertoirePiece,
} from "@festival/common";
import { createSignal } from "solid-js";
import {
	type JoinClassWaitlistPayload,
	joinClassWaitlist,
} from "../../lib/api.js";

export interface WaitlistContactInput {
	name: string;
	email: string;
	phone: string;
	consent: boolean;
}

export interface SharedFormWaitlistContext {
	slug: string;
	festivalSlug: string;
	getCsrf: () => string;
	selectedChild: () => { id: string } | null | undefined;
	selectedClass: () => { id: string } | null | undefined;
	selectedTeacher: () => { id: string } | null | undefined;
	selectedAccompanist: () => { id: string } | null | undefined;
	selectedInstrument: () => { id: string } | null | undefined;
	pieces: () => RepertoirePiece[];
	pieceDirty: () => boolean;
	isRegistrationBlocked: () => boolean;
	isSubmitting: () => boolean;
	setIsSubmitting: (val: boolean) => void;
	setError: (err: string | null) => void;
	setSuccess: (msg: string | null) => void;
	onEntryChanged?: (
		entry?: CustomerWaitlistEntryDto | null,
	) => void | Promise<void>;
	clearWaitlistDraft?: (childId: string, classId: string) => void;
}

export function createSharedFormWaitlistHandler(
	ctx: SharedFormWaitlistContext,
) {
	return async function handleJoinWaitlistFromForm(
		contact: WaitlistContactInput,
	): Promise<boolean> {
		ctx.setError(null);
		ctx.setSuccess(null);
		const child = ctx.selectedChild();
		const cls = ctx.selectedClass();
		if (
			!child ||
			!cls ||
			ctx.pieceDirty() ||
			ctx.isSubmitting() ||
			ctx.isRegistrationBlocked()
		) {
			return false;
		}
		if (!contact.consent) {
			ctx.setError(
				"Please consent to festival staff accessing your contact information.",
			);
			return false;
		}
		const parentName = contact.name.trim();
		const parentEmail = contact.email.trim();
		const parentPhone = contact.phone.trim();
		if (!parentName || !parentEmail || !parentPhone) {
			ctx.setError("Please enter your name, email, and phone number.");
			return false;
		}
		const payload: JoinClassWaitlistPayload = {
			childId: child.id,
			festivalClassId: cls.id,
			parentName,
			parentEmail,
			parentPhone,
			staffAccessConsent: true,
			teacherMembershipId: ctx.selectedTeacher()?.id ?? null,
			accompanistMembershipId: ctx.selectedAccompanist()?.id ?? null,
			instrumentId: ctx.selectedInstrument()?.id ?? null,
			pieces: [...ctx.pieces()],
		};
		ctx.setIsSubmitting(true);
		try {
			const res = await joinClassWaitlist(
				ctx.slug,
				ctx.festivalSlug,
				cls.id,
				ctx.getCsrf(),
				payload,
			);
			await ctx.onEntryChanged?.(res.entry);
			ctx.clearWaitlistDraft?.(child.id, cls.id);
			ctx.setSuccess(
				"You have been added to the waitlist ($0). No checkout is required.",
			);
			return true;
		} catch (err) {
			ctx.setError(
				err instanceof Error
					? err.message
					: "Unable to join waitlist. Please try again.",
			);
			return false;
		} finally {
			ctx.setIsSubmitting(false);
		}
	};
}

export function useSharedFormWaitlist(
	ctx: Omit<
		SharedFormWaitlistContext,
		"isSubmitting" | "setIsSubmitting" | "setError" | "setSuccess"
	>,
) {
	const [isSubmitting, setIsSubmitting] = createSignal(false);
	const [error, setError] = createSignal<string | null>(null);
	const [success, setSuccess] = createSignal<string | null>(null);
	const submit = createSharedFormWaitlistHandler({
		...ctx,
		isSubmitting,
		setIsSubmitting,
		setError,
		setSuccess,
	});
	return {
		isSubmitting,
		error,
		success,
		submit,
		resetFeedback: () => {
			setError(null);
			setSuccess(null);
		},
	};
}
