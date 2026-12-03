import { randomUUID } from "node:crypto";
import {
	AppError,
	type ClassRegistrationMetadata,
	type ClassRegistrationRecord,
	deriveFestivalMetadataCutoff,
	type FestivalClassConfiguration,
	isAccompanistMembershipGrantActive,
	type RepertoirePiece,
} from "@festival/common";
import { sql } from "bun";
import type { CheckoutRepository } from "../checkout/checkout-repository.js";
import type { MembershipCommerceRepository } from "../commerce/membership-commerce-repository.js";
import type { CustomerOAuthSessionService } from "../domains/customer-identity/index.js";
import type { RepertoireRepository } from "../repertoire/repertoire-repository.js";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import type { CustomerAccountRepository } from "./customer-account-repository.js";
import type { ClassRegistrationReader } from "./customer-registration-canonical-mappers.js";
import { lookupFestivalById } from "./customer-registration-legacy-mappers.js";
import { PostgresCustomerAccountRepository } from "./postgres-customer-account-repository.js";
import { validateAndCanonicalizeRepertoirePieces } from "./repertoire-canonicalize.js";
import {
	applyTeacherToRegistrationSnapshot,
	resolveOptionalTeacherSelection,
	type TeacherOverride,
} from "./teacher-membership-validation.js";

type MetadataUpdateOAuthPort = Pick<
	CustomerOAuthSessionService,
	"loadOrganizationBySlug" | "checkoutAccess" | "now"
>;

export interface MetadataUpdateDeps {
	repository: CustomerAccountRepository;
	organizations: OrganizationRepository;
	oauth: MetadataUpdateOAuthPort;
	commerce?: MembershipCommerceRepository;
	checkout?: CheckoutRepository;
	repertoire?: RepertoireRepository;
	classRegistrations?: ClassRegistrationReader;
	teacherOverrides: Map<string, TeacherOverride>;
}

export interface UpdateRegistrationMetadataParams {
	slug: string;
	festivalShortName?: string;
	registrationId: string;
	sessionId?: string;
	csrfToken?: string;
	origin?: string;
	input: unknown;
	classRegistrations?: ClassRegistrationReader;
}

interface ParsedMetadataPayload {
	pieces?: unknown;
	accompanistMembershipId?: unknown;
	accompanistId?: unknown;
	teacherMembershipId?: unknown;
}

function parseMetadataPayload(input: unknown): ParsedMetadataPayload {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw new AppError("Invalid request body.", 400);
	}
	return input as ParsedMetadataPayload;
}

async function validateAccompanist(
	organizations: OrganizationRepository,
	organizationId: string,
	rawAcc: unknown,
	currentId: string | null,
): Promise<string | null> {
	if (rawAcc === undefined) return currentId;
	if (rawAcc === null) return null;
	if (typeof rawAcc !== "string") {
		throw new AppError(
			"Selected accompanist does not have an active membership.",
			400,
		);
	}
	const trimmed = rawAcc.trim();
	if (!trimmed) return null;
	const grants = await organizations.listAccompanistMembershipGrants({
		organizationId,
		currentOnly: true,
	});
	const active = grants.find(
		(g) =>
			(g.id === trimmed || g.customerId === trimmed) &&
			isAccompanistMembershipGrantActive(g),
	);
	if (!active) {
		throw new AppError(
			"Selected accompanist does not have an active membership.",
			400,
		);
	}
	return active.id;
}

function getValidatedPostgresSchema(
	repository: CustomerAccountRepository,
): string | null {
	if (!(repository instanceof PostgresCustomerAccountRepository)) return null;
	const schema = repository.getSchemaName();
	if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) {
		throw new AppError("Invalid database schema name.", 500);
	}
	return schema;
}

async function resolvePiecesForUpdate(
	deps: MetadataUpdateDeps,
	organizationId: string,
	classConfig: FestivalClassConfiguration,
	rawPieces: unknown,
	fallbackPieces?: RepertoirePiece[],
): Promise<RepertoirePiece[]> {
	if (rawPieces === undefined && fallbackPieces !== undefined) {
		return fallbackPieces;
	}
	const subtypes = await deps.organizations.listRegistrationCatalogValues(
		organizationId,
		"class_subtype",
		false,
	);
	const subtype =
		subtypes.find((s) => s.id === classConfig.classSubtypeId) ?? null;
	return validateAndCanonicalizeRepertoirePieces({
		organizationId,
		pieces: rawPieces,
		classConfig,
		subtype,
		repertoire: deps.repertoire,
	});
}

async function persistUnpaidCanonicalMetadata(
	deps: MetadataUpdateDeps,
	canonical: ClassRegistrationRecord,
	classConfig: FestivalClassConfiguration,
	payload: ParsedMetadataPayload,
	regReader: ClassRegistrationReader,
): Promise<ClassRegistrationMetadata> {
	const checkout = deps.checkout;
	if (!checkout) {
		throw new AppError("Checkout repository is not configured.", 500);
	}
	const [existingMeta, existingDetails] = await Promise.all([
		checkout.getRegistrationMetadataByEntitlementId(
			canonical.organizationId,
			canonical.id,
		),
		regReader.findDetailsByRegistrationId(
			canonical.organizationId,
			canonical.id,
		),
	]);
	const overrideKey = `${canonical.organizationId}:${canonical.id}`;
	const currentOverride = deps.teacherOverrides.get(overrideKey);
	const currentTeacher =
		currentOverride?.teacherMembershipId ??
		existingMeta?.teacherMembershipId ??
		existingDetails?.teacherMembershipId ??
		"";
	const currentAcc =
		existingMeta?.accompanistMembershipId ??
		existingDetails?.accompanistMembershipId ??
		null;
	const currentPieces =
		existingMeta?.repertoireJson ?? existingDetails?.repertoireJson ?? [];
	const validatedTeacher = await resolveOptionalTeacherSelection(
		deps.organizations,
		canonical.organizationId,
		classConfig.divisionId,
		payload.teacherMembershipId,
	);
	const teacherMembershipId =
		validatedTeacher !== undefined
			? validatedTeacher.membershipId
			: currentTeacher;
	const rawAcc =
		payload.accompanistMembershipId !== undefined
			? payload.accompanistMembershipId
			: payload.accompanistId;
	const accompanistMembershipId = await validateAccompanist(
		deps.organizations,
		canonical.organizationId,
		rawAcc,
		currentAcc,
	);
	const pieces = await resolvePiecesForUpdate(
		deps,
		canonical.organizationId,
		classConfig,
		payload.pieces,
		currentPieces,
	);
	const baseSnapshot =
		existingMeta?.registrationSnapshot ??
		existingDetails?.registrationSnapshot ??
		null;
	const refreshedSnapshot =
		validatedTeacher !== undefined
			? applyTeacherToRegistrationSnapshot({
					existingSnapshot: baseSnapshot,
					teacher: validatedTeacher,
					classConfig,
					accompanistMembershipId,
					pieces,
					nowIso: deps.oauth.now().toISOString(),
				})
			: baseSnapshot;
	const pgSchema = getValidatedPostgresSchema(deps.repository);
	if (existingMeta) {
		const updated = await checkout.updateRegistrationMetadata(
			existingMeta.id,
			canonical.organizationId,
			{ accompanistMembershipId, pieces },
		);
		if (
			validatedTeacher !== undefined ||
			teacherMembershipId !== updated.teacherMembershipId
		) {
			if (pgSchema) {
				await sql.unsafe(
					`UPDATE ${pgSchema}.registration_metadata
					 SET teacher_membership_id = $1,
					     registration_snapshot = $4::jsonb
					 WHERE id = $2 AND organization_id = $3`,
					[
						teacherMembershipId,
						existingMeta.id,
						canonical.organizationId,
						refreshedSnapshot ? JSON.stringify(refreshedSnapshot) : null,
					],
				);
			} else {
				deps.teacherOverrides.set(overrideKey, {
					teacherMembershipId,
					teacherName:
						validatedTeacher !== undefined
							? validatedTeacher.name
							: (currentOverride?.teacherName ??
								updated.registrationSnapshot?.teacher?.name ??
								null),
				});
			}
		}
		return {
			...updated,
			teacherMembershipId,
			...(validatedTeacher !== undefined
				? { registrationSnapshot: refreshedSnapshot }
				: {}),
		};
	}
	const newMetaId = existingDetails?.id ?? randomUUID();
	if (pgSchema) {
		await sql.unsafe(
			`INSERT INTO ${pgSchema}.registration_metadata (
				id, organization_id, festival_id, checkout_intent_id,
				checkout_intent_line_id, class_registration_id,
				teacher_membership_id, accompanist_membership_id,
				repertoire_json, registration_snapshot
			) VALUES ($1, $2, $3, NULL, NULL, $4, $5, $6, $7::jsonb, $8::jsonb)`,
			[
				newMetaId,
				canonical.organizationId,
				canonical.festivalId,
				canonical.id,
				teacherMembershipId,
				accompanistMembershipId,
				JSON.stringify(pieces),
				refreshedSnapshot ? JSON.stringify(refreshedSnapshot) : null,
			],
		);
		const saved = await checkout.updateRegistrationMetadata(
			newMetaId,
			canonical.organizationId,
			{ accompanistMembershipId, pieces },
		);
		return {
			...saved,
			teacherMembershipId,
			registrationSnapshot: refreshedSnapshot,
		};
	}
	const syntheticIntentId = `waitlist-meta:${canonical.id}`;
	const inserted = await checkout.insertRegistrationMetadata({
		id: newMetaId,
		organizationId: canonical.organizationId,
		festivalId: canonical.festivalId,
		checkoutIntentId: syntheticIntentId,
		teacherMembershipId,
		accompanistMembershipId,
		repertoireJson: pieces,
		registrationSnapshot: refreshedSnapshot,
	});
	await checkout.linkRegistrationMetadataToEntitlement({
		checkoutIntentId: syntheticIntentId,
		classEntitlementId: canonical.id,
	});
	deps.teacherOverrides.set(overrideKey, {
		teacherMembershipId,
		teacherName:
			validatedTeacher !== undefined
				? validatedTeacher.name
				: (refreshedSnapshot?.teacher?.name ?? null),
	});
	return {
		...inserted,
		classEntitlementId: canonical.id,
		teacherMembershipId,
		registrationSnapshot: refreshedSnapshot,
	};
}

async function updatePaidMetadata(
	deps: MetadataUpdateDeps,
	params: {
		organizationId: string;
		timezone: string;
		festivalId: string;
		festivalClassId: string;
		festivalShortName?: string;
		metadataLookupId: string;
		payload: ParsedMetadataPayload;
	},
): Promise<ClassRegistrationMetadata> {
	const checkout = deps.checkout;
	if (!checkout) {
		throw new AppError("Checkout repository is not configured.", 500);
	}
	const festival = await lookupFestivalById(
		deps.organizations,
		params.organizationId,
		params.festivalId,
		params.festivalShortName,
	);
	const cutoff = deriveFestivalMetadataCutoff(
		festival.startDate,
		params.timezone || "UTC",
	);
	if (deps.oauth.now().getTime() >= cutoff.getTime()) {
		throw new AppError(
			"Registration metadata edits are closed for this festival.",
			422,
		);
	}
	const [existing, configs] = await Promise.all([
		checkout.getRegistrationMetadataByEntitlementId(
			params.organizationId,
			params.metadataLookupId,
		),
		deps.organizations.listFestivalClassConfigurations(
			params.organizationId,
			festival.id,
		),
	]);
	if (!existing) throw new AppError("Registration metadata not found.", 404);
	const classConfig = configs.find((c) => c.id === params.festivalClassId);
	if (!classConfig) {
		throw new AppError("Festival class configuration not found.", 404);
	}
	const pieces = await resolvePiecesForUpdate(
		deps,
		params.organizationId,
		classConfig,
		params.payload.pieces,
	);
	const rawAcc =
		params.payload.accompanistMembershipId !== undefined
			? params.payload.accompanistMembershipId
			: params.payload.accompanistId;
	const accompanistMembershipId = await validateAccompanist(
		deps.organizations,
		params.organizationId,
		rawAcc,
		existing.accompanistMembershipId,
	);
	return checkout.updateRegistrationMetadata(
		existing.id,
		params.organizationId,
		{ accompanistMembershipId, pieces },
	);
}

export async function executeUpdateRegistrationMetadata(
	deps: MetadataUpdateDeps,
	params: UpdateRegistrationMetadataParams,
): Promise<{ metadata: ClassRegistrationMetadata }> {
	const access = await deps.oauth.checkoutAccess(
		params.slug,
		params.sessionId,
		params.csrfToken,
		params.origin,
	);
	const organization = await deps.oauth.loadOrganizationBySlug(params.slug);
	if (!organization) throw new AppError("Organization not found.", 404);
	if (!deps.checkout) {
		throw new AppError("Checkout repository is not configured.", 500);
	}
	const payload = parseMetadataPayload(params.input);
	const regReader = params.classRegistrations ?? deps.classRegistrations;
	const canonical = regReader
		? await regReader.findById(access.organizationId, params.registrationId)
		: null;
	if (canonical && regReader) {
		if (canonical.parentCustomerId !== access.customerId) {
			throw new AppError(
				"You are not authorized to modify this class registration.",
				403,
			);
		}
		if (canonical.state === "withdrawn" || canonical.state === "discarded") {
			throw new AppError("Withdrawn registrations are read-only.", 409);
		}
		if (canonical.state === "registered") {
			const metadata = await updatePaidMetadata(deps, {
				organizationId: access.organizationId,
				timezone: organization.timezone || "UTC",
				festivalId: canonical.festivalId,
				festivalClassId: canonical.festivalClassId,
				festivalShortName: params.festivalShortName,
				metadataLookupId: canonical.id,
				payload,
			});
			return { metadata };
		}
		const festival = await lookupFestivalById(
			deps.organizations,
			access.organizationId,
			canonical.festivalId,
			params.festivalShortName,
		);
		const configs = await deps.organizations.listFestivalClassConfigurations(
			access.organizationId,
			festival.id,
		);
		const classConfig = configs.find((c) => c.id === canonical.festivalClassId);
		if (!classConfig) {
			throw new AppError("Festival class configuration not found.", 404);
		}
		const metadata = await persistUnpaidCanonicalMetadata(
			deps,
			canonical,
			classConfig,
			payload,
			regReader,
		);
		return { metadata };
	}
	if (!deps.commerce) {
		throw new AppError("Commerce repository is not configured.", 500);
	}
	const entitlement = await deps.commerce.getClassEntitlement(
		access.organizationId,
		params.registrationId,
	);
	if (!entitlement || entitlement.parentCustomerId !== access.customerId) {
		throw new AppError("Registration not found.", 404);
	}
	if (entitlement.status === "cancelled" || entitlement.status === "revoked") {
		throw new AppError("Withdrawn registrations are read-only.", 409);
	}
	const metadata = await updatePaidMetadata(deps, {
		organizationId: access.organizationId,
		timezone: organization.timezone || "UTC",
		festivalId: entitlement.festivalId,
		festivalClassId: entitlement.festivalClassId,
		festivalShortName: params.festivalShortName,
		metadataLookupId: entitlement.id,
		payload,
	});
	return { metadata };
}
