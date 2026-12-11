import type { CatalogPrerequisiteWarning } from "./catalog-prerequisite-warnings.js";
import type { CustomerChildNameParts } from "./customer.js";

export const ORGANIZATION_ROLES = [
	"Admin",
	"Division Chair",
	"Music Reviewer",
	"Concert Chair",
	"Registrar",
	"Read Only",
] as const;

export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

export interface AuthenticatedUser {
	uid: string;
	email: string;
	displayName: string;
}

export interface OrganizationFeatures {
	dropTransfer: boolean;
}

export interface OrganizationRecord {
	id: string;
	name: string;
	slug: string;
	timezone: string;
	defaultCurrencyCode: string;
	features?: OrganizationFeatures;
	createdAtIso: string;
}

export interface OrganizationDivision {
	id: string;
	organizationId: string;
	displayName: string;
	isActive: boolean;
	displayOrder: number;
	createdAtIso: string;
	updatedAtIso: string;
}

export interface PublicOrganizationDivision {
	id: string;
	displayName: string;
	displayOrder: number;
}

export interface OrganizationDivisionListResponse {
	divisions: OrganizationDivision[];
}

export interface PublicOrganizationDivisionListResponse {
	divisions: PublicOrganizationDivision[];
	instruments?: Array<{
		id: string;
		displayName: string;
		displayOrder: number;
	}>;
}

export interface OrganizationTimezoneResponse {
	timezone: string;
}

export interface RegistrationCatalogValue {
	id: string;
	organizationId: string;
	displayName: string;
	isActive: boolean;
	displayOrder: number;
	requiredSubtypeId?: string | null;
	collaborative: boolean;
	createdAtIso: string;
	updatedAtIso: string;
}

export interface RegistrationAgeConfiguration {
	organizationId: string;
	registrationAgeDate: string;
	updatedAtIso: string;
}

export const DEFAULT_FESTIVAL_CLASS_CAPACITY = 100;

export type ClassAvailabilityStatus = "open" | "waitlist";

export interface ClassCapacityStatus {
	capacity: number;
	placedCount: number;
	remainingSpots: number;
	isOverCapacity: boolean;
	availability: ClassAvailabilityStatus;
}

export function evaluateClassCapacityStatus(
	capacity: number,
	placedCount: number,
): ClassCapacityStatus {
	return {
		capacity,
		placedCount,
		remainingSpots: Math.max(0, capacity - placedCount),
		isOverCapacity: placedCount > capacity,
		availability: placedCount >= capacity ? "waitlist" : "open",
	};
}

export interface FestivalClassCapacityAuditRecord {
	id: string;
	organizationId: string;
	festivalId: string;
	festivalClassId: string;
	actorUid: string | null;
	action: "class_created" | "capacity_updated";
	previousCapacity: number | null;
	newCapacity: number;
	placedCountAtChange: number;
	availabilityAfterChange: ClassAvailabilityStatus;
	createdAtIso: string;
}

export interface FestivalClassConfiguration {
	id: string;
	organizationId: string;
	festivalId: string;
	displayName: string;
	classSubtypeId: string;
	divisionId: string;
	minimumAge: number;
	maximumAge: number;
	price: string;
	maximumPerformancePieces: 1 | 2 | 3;
	performanceMinutes: number;
	capacity: number;
	isActive: boolean;
	shopifyProductGid: string;
	shopifyVariantGid: string;
	createdAtIso: string;
	updatedAtIso: string;
	prerequisiteWarning?: CatalogPrerequisiteWarning | null;
}

export interface FestivalChildRecord {
	id: string;
	organizationId: string;
	parentCustomerId: string;
	displayName: string;
	nameParts?: CustomerChildNameParts;
	createdAtIso: string;
	archivedAt?: string | null;
}

export interface FestivalChildAgeSnapshot {
	id: string;
	childId: string;
	organizationId: string;
	age: number;
	createdAtIso: string;
	validUntilIso: string;
	supersededAtIso?: string;
}

export function validateRegistrationAgeDate(value: unknown): string {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		throw new Error("Registration age date must use YYYY-MM-DD.");
	}
	const date = new Date(`${value}T00:00:00.000Z`);
	if (
		Number.isNaN(date.valueOf()) ||
		date.toISOString().slice(0, 10) !== value
	) {
		throw new Error("Registration age date is invalid.");
	}
	return value;
}

export interface CreateOrganizationDivisionInput {
	displayName: string;
}

export interface UpdateOrganizationDivisionInput {
	displayName?: string;
	isActive?: boolean;
}

export interface ReorderOrganizationDivisionsInput {
	divisionIds: string[];
}

export interface UpdateOrganizationTimezoneInput {
	timezone: string;
}

export function normalizeDivisionName(value: string): string {
	return value.normalize("NFKC").trim().replace(/\s+/g, " ");
}

export function divisionNameUniquenessKey(value: string): string {
	return normalizeDivisionName(value).toLocaleLowerCase("en-US");
}

export function validateDivisionName(value: unknown): string {
	if (typeof value !== "string") {
		throw new Error("Division display name is required.");
	}
	const normalized = normalizeDivisionName(value);
	if (!normalized) throw new Error("Division display name is required.");
	if (normalized.length > 100) {
		throw new Error("Division display name must be 100 characters or fewer.");
	}
	return normalized;
}

export function isValidIanaTimezone(value: unknown): value is string {
	if (typeof value !== "string" || value.trim() !== value || !value)
		return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
		return true;
	} catch {
		return false;
	}
}

export interface OrganizationUserRecord {
	id: string;
	firebaseUid: string;
	email: string;
	displayName: string;
	disassociated: boolean;
	createdAtIso: string;
}

export type AuthLoginProvider = "google" | "password";

export interface AppUserRecord {
	id: string;
	firebaseUid: string;
	email: string;
	fullName?: string;
	isActive: boolean;
	createdAtIso: string;
	updatedAtIso: string;
}

export interface AppUserPayload {
	id: string;
	firebaseUid: string;
	email: string;
	fullName?: string;
}

export interface AppUserResponse {
	user: AppUserPayload;
}

export interface LoginEventInput {
	provider: AuthLoginProvider;
}

export interface LoginEventResponse {
	status: "ok";
}

export interface OrganizationMembershipRecord {
	id: string;
	organizationId: string;
	userId: string;
	role: OrganizationRole;
	joinedAtIso: string;
	origin: "creator" | "invite";
	welcomeDismissedAtIso?: string;
}

export interface OrganizationInviteRecord {
	id: string;
	token: string;
	organizationId: string;
	email: string;
	role: OrganizationRole;
	invitedByUserId: string;
	createdAtIso: string;
	acceptedAtIso?: string;
}

export type OrganizationInviteStatus = "pending" | "accepted";
export type OrganizationAdminUserStatus = "accepted" | "pending";

export interface OrganizationAdminUserEntry {
	id: string;
	email: string;
	role: OrganizationRole;
	status: OrganizationAdminUserStatus;
	isSelf: boolean;
}

export interface OrganizationAdminUsersResponse {
	users: OrganizationAdminUserEntry[];
}

export interface DeleteOrganizationAdminUserResponse {
	status: "deleted";
}

export interface FestivalRecord {
	id: string;
	organizationId: string;
	code: string;
	shortName: string;
	isPrimary: boolean;
	name: string;
	startDate: string;
	endDate: string;
	registrationOpensAt?: string | null;
	registrationClosesAt?: string | null;
	createdAtIso: string;
}

export interface FestivalSummary {
	id: string;
	code: string;
	shortName: string;
	isPrimary: boolean;
	name: string;
	startDate: string;
	endDate: string;
	registrationOpensAt?: string | null;
	registrationClosesAt?: string | null;
	createdAtIso: string;
}

export interface SessionMembership {
	organizationId: string;
	organizationName: string;
	organizationSlug: string;
	role: OrganizationRole;
	showWelcome: boolean;
}

export interface OrganizationSession {
	authenticated: boolean;
	user?: AuthenticatedUser;
	membership?: SessionMembership;
}

export interface SessionResponse {
	session: OrganizationSession;
}

export interface OrganizationMembershipListResponse {
	memberships: SessionMembership[];
}

export interface CreateOrganizationInput {
	name: string;
	shortName: string;
	defaultCurrencyCode?: string;
}

export interface CreateOrganizationResponse {
	organization: OrganizationRecord;
	membership: SessionMembership;
}

export interface CreateInviteInput {
	organizationSlug: string;
	email: string;
	role: OrganizationRole;
}

export interface InviteSummary {
	token: string;
	organizationName: string;
	organizationSlug: string;
	email: string;
	role: OrganizationRole;
	status: OrganizationInviteStatus;
	acceptedAtIso?: string;
}

export interface CreateInviteResponse {
	invite: InviteSummary;
}

export interface CreateFestivalInput {
	shortName: string;
	name: string;
	startDate: string;
	endDate: string;
	registrationOpensAt?: string | null;
	registrationClosesAt?: string | null;
}

export interface CreateFestivalResponse {
	festival: FestivalSummary;
}

export interface OrganizationFestivalListResponse {
	festivals: FestivalSummary[];
}

export interface PublicOrganizationListResponse {
	organizations: Array<Pick<OrganizationRecord, "slug" | "name">>;
}

export interface PublicOrganizationLandingResponse {
	organization: Pick<OrganizationRecord, "name" | "slug">;
	festivals: FestivalSummary[];
	features?: OrganizationFeatures;
}

export interface AcceptInviteInput {
	name: string;
}

export interface AcceptInviteResponse {
	organization: OrganizationRecord;
	membership: SessionMembership;
}

export interface OrganizationLandingResponse {
	organization: OrganizationRecord;
	membership: SessionMembership;
	features?: OrganizationFeatures;
}

export interface DismissWelcomeResponse {
	membership: SessionMembership;
}

export function isOrganizationRole(value: string): value is OrganizationRole {
	return ORGANIZATION_ROLES.includes(value as OrganizationRole);
}

export function isAuthLoginProvider(
	value: unknown,
): value is AuthLoginProvider {
	return value === "google" || value === "password";
}

export function normalizeOrganizationName(value: string): string {
	return value.trim().replace(/\s+/g, " ");
}

export function normalizeOrganizationShortName(value: string): string {
	return value.trim().toLowerCase();
}

export function normalizeFestivalName(value: string): string {
	return value.trim().replace(/\s+/g, " ");
}

export interface OrganizationNameValidation {
	valid: boolean;
	errors: string[];
	normalized: string;
}

export function validateOrganizationName(
	value: string,
): OrganizationNameValidation {
	const normalized = normalizeOrganizationName(value);
	const errors: string[] = [];

	if (normalized.length === 0) {
		errors.push("Organization name is required.");
	}

	if (normalized.length > 255) {
		errors.push("Organization name must be 255 characters or less.");
	}

	if (!/^[A-Za-z0-9-]+(?: [A-Za-z0-9-]+)*$/.test(normalized)) {
		errors.push(
			"Organization name may only contain letters, numbers, spaces, and hyphens.",
		);
	}

	if (normalized.startsWith("-") || normalized.endsWith("-")) {
		errors.push("Organization name may not start or end with a hyphen.");
	}

	if (normalized.includes("--")) {
		errors.push("Organization name may not contain consecutive hyphens.");
	}

	return {
		valid: errors.length === 0,
		errors,
		normalized,
	};
}

export function validateOrganizationShortName(
	value: string,
): OrganizationNameValidation {
	const normalized = normalizeOrganizationShortName(value);
	const errors: string[] = [];

	if (normalized.length === 0) {
		errors.push("Organization short name is required.");
	}

	if (normalized.length > 16) {
		errors.push("Organization short name must be 16 characters or less.");
	}

	if (!/^[a-z0-9-]+$/.test(normalized)) {
		errors.push(
			"Organization short name may only contain letters, numbers, and hyphens.",
		);
	}

	if (normalized.startsWith("-") || normalized.endsWith("-")) {
		errors.push("Organization short name may not start or end with a hyphen.");
	}

	if (normalized.includes("--")) {
		errors.push("Organization short name may not contain consecutive hyphens.");
	}

	return {
		valid: errors.length === 0,
		errors,
		normalized,
	};
}

export function validateFestivalName(
	value: string,
): OrganizationNameValidation {
	const normalized = normalizeFestivalName(value);
	const errors: string[] = [];

	if (normalized.length === 0) {
		errors.push("Festival name is required.");
	}

	if (normalized.length > 255) {
		errors.push("Festival name must be 255 characters or less.");
	}

	if (!/^[A-Za-z0-9()]+(?: [A-Za-z0-9()]+)*$/.test(normalized)) {
		errors.push(
			"Festival name may only contain letters, numbers, spaces, and parentheses.",
		);
	}

	return {
		valid: errors.length === 0,
		errors,
		normalized,
	};
}

export interface FestivalDateValidation {
	valid: boolean;
	errors: string[];
	startDate: string;
	endDate: string;
}

export function todayDateOnly(now = new Date()): string {
	return now.toISOString().slice(0, 10);
}

function validateFestivalCalendarBoundary(
	value: string,
	label: "start" | "end",
	errors: string[],
): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		errors.push(`Festival ${label} date is required.`);
		return false;
	}
	try {
		parseCalendarDate(value);
		return true;
	} catch {
		errors.push(`Festival ${label} date is invalid.`);
		return false;
	}
}

export function validateFestivalDates(input: {
	startDate: string;
	endDate: string;
	today?: string;
}): FestivalDateValidation {
	const startDate = input.startDate.trim();
	const endDate = input.endDate.trim();
	const today = input.today ?? todayDateOnly();
	const errors: string[] = [];
	const startValid = validateFestivalCalendarBoundary(
		startDate,
		"start",
		errors,
	);
	const endValid = validateFestivalCalendarBoundary(endDate, "end", errors);

	if (startValid && startDate < today) {
		errors.push("Festival start date cannot be in the past.");
	}

	if (startValid && endValid && endDate < startDate) {
		errors.push("Festival end date must be the same as or after start date.");
	}

	return {
		valid: errors.length === 0,
		errors,
		startDate,
		endDate,
	};
}

export function deriveDisplayName(input: {
	displayName?: string | null;
	email: string;
	name?: string;
}): string {
	const explicitName = input.name?.trim();
	if (explicitName) {
		return explicitName;
	}

	const authDisplayName = input.displayName?.trim();
	if (authDisplayName) {
		return authDisplayName;
	}

	return input.email.split("@")[0] ?? input.email;
}

function parseCalendarDate(value: string): Date {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		throw new Error("Calendar date must use YYYY-MM-DD.");
	}
	const parsed = new Date(`${value}T00:00:00.000Z`);
	if (
		Number.isNaN(parsed.valueOf()) ||
		parsed.toISOString().slice(0, 10) !== value
	) {
		throw new Error("Calendar date is invalid.");
	}
	return parsed;
}

function getLocalAsUtcMs(dtf: Intl.DateTimeFormat, date: Date): number {
	const parts = dtf.formatToParts(date);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parts.find((p) => p.type === type)?.value);
	return Date.UTC(
		part("year"),
		part("month") - 1,
		part("day"),
		part("hour"),
		part("minute"),
		part("second"),
		0,
	);
}

export function subtractCalendarDays(startDate: string, days: number): string {
	if (!Number.isInteger(days) || days < 0) {
		throw new Error("Days must be a non-negative integer.");
	}
	const parsed = parseCalendarDate(startDate);
	parsed.setUTCDate(parsed.getUTCDate() - days);
	return parsed.toISOString().slice(0, 10);
}

export function getStartOfDayInTimezone(
	dateStr: string,
	timezone: string,
): Date {
	parseCalendarDate(dateStr);
	if (!isValidIanaTimezone(timezone)) {
		throw new Error("Timezone must be a valid IANA timezone.");
	}
	const [year, month, day] = dateStr.split("-").map(Number);
	const targetUtcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0);
	const dtf = new Intl.DateTimeFormat("en-US", {
		timeZone: timezone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	});
	let guessMs = targetUtcMs;
	for (let i = 0; i < 4; i++) {
		const diff = getLocalAsUtcMs(dtf, new Date(guessMs)) - targetUtcMs;
		if (diff === 0) {
			break;
		}
		guessMs -= diff;
	}
	return new Date(guessMs);
}

export function deriveFestivalMetadataCutoff(
	startDate: string,
	timezone: string,
): Date {
	const cutoffDateStr = subtractCalendarDays(startDate, 42);
	return getStartOfDayInTimezone(cutoffDateStr, timezone);
}

export * from "./festival-registration-window.js";
