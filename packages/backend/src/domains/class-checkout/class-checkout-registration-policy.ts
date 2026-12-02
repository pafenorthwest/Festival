import { AppError, type ClassCheckoutLineItemInput } from "@festival/common";
import type { ClassRegistrationRepository } from "../class-registration/index.js";
import type { StartClassCheckoutInput } from "./class-checkout-errors.js";

export interface LineRegistrationPolicy {
	classRegistrationId?: string;
	bypassWindowAndCapacity: boolean;
}

export async function resolveLineRegistrationPolicy(
	classRegistrations: ClassRegistrationRepository | undefined,
	input: StartClassCheckoutInput,
	line: ClassCheckoutLineItemInput,
	festivalId: string,
): Promise<LineRegistrationPolicy> {
	const registrationId = line.classRegistrationId?.trim();
	if (registrationId) {
		if (!classRegistrations) {
			throw new AppError(
				"Class registration lookup is unavailable.",
				500,
				"registration_lookup_unavailable",
			);
		}
		const record = await classRegistrations.findById(
			input.organizationId,
			registrationId,
		);
		if (!record) {
			throw new AppError(
				"Class registration not found.",
				404,
				"registration_not_found",
			);
		}
		if (record.parentCustomerId !== input.customerId) {
			throw new AppError(
				"You are not authorized to purchase this class registration.",
				403,
				"registration_forbidden",
			);
		}
		if (record.festivalId !== festivalId || record.childId !== line.childId) {
			throw new AppError(
				"Registration does not match checkout line.",
				409,
				"registration_mismatch",
			);
		}
		if (record.state === "registered") {
			throw new AppError(
				"Child is already registered for this class.",
				409,
				"already_registered",
			);
		}
		if (
			record.state !== "draft" &&
			record.state !== "available_for_registration"
		) {
			throw new AppError(
				"Registration is not eligible for purchase.",
				409,
				"registration_not_purchasable",
			);
		}
		if (record.festivalClassId !== line.festivalClassId) {
			throw new AppError(
				"Registration class has changed; refresh your cart.",
				409,
				"registration_class_changed",
			);
		}
		return {
			classRegistrationId: record.id,
			bypassWindowAndCapacity: record.state === "available_for_registration",
		};
	}

	if (classRegistrations) {
		const existing = await classRegistrations.findActiveByChildAndClass(
			input.organizationId,
			festivalId,
			line.festivalClassId,
			line.childId,
		);
		if (existing?.state === "waitlist") {
			throw new AppError(
				"Waitlisted registration cannot be purchased directly.",
				409,
				"registration_not_purchasable",
			);
		}
		if (existing?.state === "available_for_registration") {
			throw new AppError(
				"Performer already has an offered registration for this class.",
				409,
				"already_registered",
			);
		}
	}

	return {
		classRegistrationId: undefined,
		bypassWindowAndCapacity: false,
	};
}
