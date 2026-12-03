import {
	AppError,
	type CanonicalWork,
	type ClassRegistrationMetadata,
	type CustomerClassRegistrationsResponse,
	calendarDateInTimezone,
	type RegistrationAccompanistSummary,
	type RegistrationEligibleClass,
	type RegistrationTeacherSummary,
} from "@festival/common";
import type { CheckoutRepository } from "../checkout/checkout-repository.js";
import { lifecycleForEntitlementRead } from "../commerce/entitlement-lifecycle.js";
import type { MembershipCommerceRepository } from "../commerce/membership-commerce-repository.js";
import type {
	CustomerChildProfileService,
	CustomerOAuthSessionService,
} from "../domains/customer-identity/index.js";
import type { RepertoireRepository } from "../repertoire/repertoire-repository.js";
import type { OrganizationRepository } from "../repo/organization-repository.js";
import type { CustomerAccountRepository } from "./customer-account-repository.js";
import {
	type ClassRegistrationReader,
	loadMergedRegistrationResponseItems,
} from "./customer-registration-canonical-mappers.js";
import {
	loadEligibleClassesList,
	loadRegistrationResponseItems,
} from "./customer-registration-legacy-mappers.js";
import { executeUpdateRegistrationMetadata } from "./customer-registration-metadata-update.js";
import type { TeacherOverride } from "./teacher-membership-validation.js";

type LegacyOAuthPort = Pick<
	CustomerOAuthSessionService,
	| "validateSession"
	| "loadOrganizationBySlug"
	| "checkoutAccess"
	| "customerReadAccess"
	| "now"
>;

interface LegacyRegistrationDeps {
	commerce?: MembershipCommerceRepository;
	checkout?: CheckoutRepository;
	repertoire?: RepertoireRepository;
	classRegistrations?: ClassRegistrationReader;
}

async function requireFestivalAndActiveDivision(
	organizations: OrganizationRepository,
	orgId: string,
	shortName: string,
	divisionId: string,
) {
	if (!shortName || typeof shortName !== "string") {
		throw new AppError("Festival short name is required.", 400);
	}
	const festival = await organizations.findFestivalByShortName(
		orgId,
		shortName,
	);
	if (!festival) throw new AppError("Festival was not found.", 404);
	if (!divisionId || typeof divisionId !== "string") {
		throw new AppError("Division ID is required.", 400);
	}
	const division = (await organizations.listDivisions(orgId, true)).find(
		(d) => d.id === divisionId,
	);
	if (!division) throw new AppError("Division was not found.", 404);
	return { festival, division };
}

async function collectActiveAccompanists(
	organizations: OrganizationRepository,
	organizationId: string,
	nowIso: string,
): Promise<RegistrationAccompanistSummary[]> {
	const [timezone, grants] = await Promise.all([
		organizations.getOrganizationTimezone(organizationId),
		organizations.listAccompanistMembershipGrants({
			organizationId,
			currentOnly: true,
		}),
	]);
	const today = calendarDateInTimezone(nowIso, timezone);
	const seen = new Set<string>();
	const accompanists: RegistrationAccompanistSummary[] = [];
	for (const grant of grants) {
		if (
			lifecycleForEntitlementRead(grant, today) === "active" &&
			!seen.has(grant.customerId)
		) {
			seen.add(grant.customerId);
			accompanists.push({ id: grant.customerId, name: grant.contact.name });
		}
	}
	return accompanists.sort((a, b) => a.name.localeCompare(b.name));
}

/** Temporary registration/eligibility helper for CustomerAccountService until S14 wires S11. */
export class CustomerRegistrationLegacyHelper {
	private readonly teacherOverrides = new Map<string, TeacherOverride>();

	constructor(
		private readonly repository: CustomerAccountRepository,
		private readonly organizations: OrganizationRepository,
		private readonly oauth: LegacyOAuthPort,
		private readonly children: CustomerChildProfileService,
		private readonly deps: LegacyRegistrationDeps,
	) {}

	async listClassRegistrations(
		slug: string,
		sessionToken: string,
		festivalShortName?: string,
		classRegistrations?: ClassRegistrationReader,
	): Promise<CustomerClassRegistrationsResponse> {
		const session = await this.oauth.validateSession(slug, sessionToken);
		if (!this.deps.commerce || !this.deps.checkout) {
			throw new AppError(
				"Commerce or checkout repository is not configured.",
				500,
			);
		}
		const festival = festivalShortName
			? await this.organizations.findFestivalByShortName(
					session.organizationId,
					festivalShortName,
				)
			: undefined;
		if (festivalShortName && !festival) {
			throw new AppError("Festival not found.", 404);
		}
		const regReader = classRegistrations ?? this.deps.classRegistrations;
		const [
			children,
			entitlements,
			canonicalRegistrations,
			organization,
			festivals,
		] = await Promise.all([
			this.repository.listChildren(session.organizationId, session.customerId),
			this.deps.commerce.listClassEntitlements({
				organizationId: session.organizationId,
				parentCustomerId: session.customerId,
				festivalId: festival?.id,
			}),
			regReader
				? regReader.listByParent(
						session.organizationId,
						session.customerId,
						festival?.id,
					)
				: Promise.resolve([]),
			this.oauth.loadOrganizationBySlug(slug),
			festival
				? Promise.resolve([festival])
				: this.organizations.listFestivals(session.organizationId),
		]);
		if (!organization) throw new AppError("Organization not found.", 404);
		const activeEntitlements = entitlements.filter(
			(entitlement) => entitlement.status !== "revoked",
		);
		if (!regReader) {
			return {
				registrations: await loadRegistrationResponseItems(
					this.organizations,
					this.deps.commerce,
					this.deps.checkout,
					{
						organizationId: organization.id,
						timezone: organization.timezone || "UTC",
						children,
						festivals,
						entitlements: activeEntitlements,
						nowMs: this.oauth.now().getTime(),
					},
				),
			};
		}
		return {
			registrations: await loadMergedRegistrationResponseItems(
				this.organizations,
				this.deps.commerce,
				this.deps.checkout,
				{
					organizationId: organization.id,
					customerId: session.customerId,
					timezone: organization.timezone || "UTC",
					children,
					festivals,
					entitlements: activeEntitlements,
					canonicalRegistrations,
					classRegistrations: regReader,
					teacherOverrides: this.teacherOverrides,
					nowMs: this.oauth.now().getTime(),
				},
			),
		};
	}

	async updateRegistrationMetadata(params: {
		slug: string;
		festivalShortName?: string;
		registrationId: string;
		sessionId?: string;
		csrfToken?: string;
		origin?: string;
		input: unknown;
		classRegistrations?: ClassRegistrationReader;
	}): Promise<{ metadata: ClassRegistrationMetadata }> {
		return executeUpdateRegistrationMetadata(
			{
				repository: this.repository,
				organizations: this.organizations,
				oauth: this.oauth,
				commerce: this.deps.commerce,
				checkout: this.deps.checkout,
				repertoire: this.deps.repertoire,
				classRegistrations: this.deps.classRegistrations,
				teacherOverrides: this.teacherOverrides,
			},
			params,
		);
	}

	async listRegistrationTeachers(
		slug: string,
		festivalShortName: string,
		sessionId: string | undefined,
		childId: string,
		divisionId: string,
	): Promise<{ teachers: RegistrationTeacherSummary[] }> {
		const access = await this.oauth.customerReadAccess(slug, sessionId);
		await requireFestivalAndActiveDivision(
			this.organizations,
			access.organizationId,
			festivalShortName,
			divisionId,
		);
		await this.children.requireValidChildAge(
			access.organizationId,
			access.customerId,
			childId,
		);
		const teachers = await this.organizations.listActiveTeachersForDivision(
			access.organizationId,
			divisionId,
		);
		return { teachers: teachers.map((t) => ({ id: t.id, name: t.name })) };
	}

	async searchRegistrationConcertoCatalog(
		slug: string,
		festivalShortName: string,
		sessionId: string | undefined,
		query: string,
	): Promise<{ works: CanonicalWork[] }> {
		const { organizationId } = await this.oauth.customerReadAccess(
			slug,
			sessionId,
		);
		if (!festivalShortName || typeof festivalShortName !== "string") {
			throw new AppError("Festival short name is required.", 400);
		}
		if (
			!(await this.organizations.findFestivalByShortName(
				organizationId,
				festivalShortName,
			))
		) {
			throw new AppError("Festival was not found.", 404);
		}
		if (!this.deps.repertoire) {
			throw new AppError("Repertoire catalog is unavailable.", 503);
		}
		const works = await this.deps.repertoire.searchCatalogWorks({
			organizationId,
			query,
			concertoOnly: true,
			typeahead: true,
			limit: 100,
		});
		return { works };
	}

	async listRegistrationEligibleClasses(
		slug: string,
		festivalShortName: string,
		sessionId: string | undefined,
		childId: string,
		divisionId: string,
		teacherId: string,
	): Promise<{ classes: RegistrationEligibleClass[] }> {
		const access = await this.oauth.customerReadAccess(slug, sessionId);
		const { festival } = await requireFestivalAndActiveDivision(
			this.organizations,
			access.organizationId,
			festivalShortName,
			divisionId,
		);
		const childAge = await this.children.requireValidChildAge(
			access.organizationId,
			access.customerId,
			childId,
		);
		if (!teacherId || typeof teacherId !== "string") {
			throw new AppError("Teacher ID is required.", 400);
		}
		const activeTeachers =
			await this.organizations.listActiveTeachersForDivision(
				access.organizationId,
				divisionId,
			);
		if (!activeTeachers.some((t) => t.id === teacherId)) {
			throw new AppError(
				"Selected teacher is not eligible in this division.",
				400,
			);
		}
		return {
			classes: await loadEligibleClassesList(
				this.organizations,
				this.deps.commerce,
				{
					organizationId: access.organizationId,
					festival,
					divisionId,
					childAge,
					now: this.oauth.now(),
				},
			),
		};
	}

	async listRegistrationAccompanists(
		slug: string,
		festivalShortName: string,
		sessionId: string | undefined,
	): Promise<{ accompanists: RegistrationAccompanistSummary[] }> {
		const access = await this.oauth.customerReadAccess(slug, sessionId);
		if (!festivalShortName || typeof festivalShortName !== "string") {
			throw new AppError("Festival short name is required.", 400);
		}
		if (
			!(await this.organizations.findFestivalByShortName(
				access.organizationId,
				festivalShortName,
			))
		) {
			throw new AppError("Festival was not found.", 404);
		}
		return {
			accompanists: await collectActiveAccompanists(
				this.organizations,
				access.organizationId,
				this.oauth.now().toISOString(),
			),
		};
	}
}
