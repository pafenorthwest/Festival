import type * as C from "@festival/common";
import { hc } from "hono/client";
import type { RegistrationRoutesType } from "../../../../backend/dist/routes/api-router.js";
import {
	apiPrefix,
	createRpcFetch,
	type RpcRequestOptions,
	resolveAuthToken,
	rpcCall,
} from "./client.js";

export type {
	AdminClassRegistrationCounts,
	AdminClassRegistrationEntryDto,
	AdminClassRegistrationsResponse,
	AdminOpenOfferContactDto,
	AdminWaitlistRosterEntryDto,
	ClassRegistrationRecord,
	ClassRegistrationState,
	ClassRegistrationTransitionRecord,
	RegistrarEvidenceCategory,
	RegistrarLookupEntryDto,
	RegistrarLookupPaymentEvidenceSection,
	RegistrarLookupRegistrationSection,
	RegistrarLookupResponse,
} from "@festival/common";

export interface ClassRegistrationLifecycleResult {
	registration: C.ClassRegistrationRecord;
	transition: C.ClassRegistrationTransitionRecord | null;
	idempotent?: boolean;
}

const enc = encodeURIComponent;
const fp = (s: string, f: string) => ({
	slug: enc(s),
	festivalShortName: enc(f),
});
const cp = (s: string, f: string, c: string) => ({
	...fp(s, f),
	classId: enc(c),
});
type Args = Record<string, unknown>;
type Ep<M extends "$get" | "$post"> = {
	$path: (a: never) => string;
} & Record<M, (a: never) => Promise<Response>>;
const rGet = <T>(ep: Ep<"$get">, a: Args) =>
	rpcCall<T>(ep.$get(a as never), ep.$path(a as never));
const rPost = <T>(ep: Ep<"$post">, a: Args) =>
	rpcCall<T>(ep.$post(a as never), ep.$path(a as never));

function adm(idToken: string | null) {
	return hc<RegistrationRoutesType>(apiPrefix(true), {
		fetch: createRpcFetch({ idToken }),
	}).organizations[":slug"].festivals[":festivalShortName"];
}

function legacyPost<T>(
	path: string,
	body: unknown,
	options?: RpcRequestOptions,
): Promise<T> {
	const fullPath = `${apiPrefix(true)}${path}`;
	const fetchFn = createRpcFetch(options);
	return rpcCall<T>(
		fetchFn(fullPath, {
			method: "POST",
			body: JSON.stringify(body),
		}),
		fullPath,
	);
}

async function adminGet<T>(path: string, idToken?: string | null): Promise<T> {
	const token = await resolveAuthToken(idToken);
	const fullPath = `${apiPrefix(true)}${path}`;
	const fetchFn = createRpcFetch({ idToken: token });
	return rpcCall<T>(fetchFn(fullPath, { method: "GET" }), fullPath);
}

async function adminPost<T>(
	path: string,
	body: unknown,
	idToken?: string | null,
): Promise<T> {
	const token = await resolveAuthToken(idToken);
	return legacyPost<T>(path, body, { idToken: token });
}

async function runAdminAction<TInput, TResult>(
	action: "drop" | "transfer" | "promote",
	args: [string, string, string, (TInput | string)?, (string | TInput)?],
): Promise<TResult> {
	const [a1, a2, a3, a4, a5] = args;
	const legacy = typeof a4 === "string";
	const raw = legacy ? a5 : a4;
	const token = await resolveAuthToken(
		legacy ? a1 : typeof a5 === "string" ? a5 : undefined,
	);
	const param = {
		...fp(legacy ? a2 : a1, legacy ? a3 : a2),
		id: enc(legacy ? a4 : a3),
	};
	const json = typeof raw === "object" && raw !== null ? raw : {};
	if (action === "promote") {
		return rPost<TResult>(adm(token).registrations[":id"].promote, {
			param,
			json,
		});
	}
	return legacyPost<TResult>(
		`/organizations/${param.slug}/festivals/${param.festivalShortName}/registrations/${param.id}/${action}`,
		json,
		{ idToken: token },
	);
}

export function dropAdminRegistration(
	slugOrToken: string,
	festivalOrSlug: string,
	regIdOrFestival: string,
	inputOrRegId?: Partial<C.DropRegistrationInput> | string,
	tokenOrInput?: string | Partial<C.DropRegistrationInput>,
): Promise<C.DropRegistrationResult> {
	return runAdminAction("drop", [
		slugOrToken,
		festivalOrSlug,
		regIdOrFestival,
		inputOrRegId,
		tokenOrInput,
	]);
}

export function transferAdminRegistration(
	slugOrToken: string,
	festivalOrSlug: string,
	regIdOrFestival: string,
	inputOrRegId?: Partial<C.TransferRegistrationInput> | string,
	tokenOrInput?: string | Partial<C.TransferRegistrationInput>,
): Promise<C.TransferRegistrationResult> {
	return runAdminAction("transfer", [
		slugOrToken,
		festivalOrSlug,
		regIdOrFestival,
		inputOrRegId,
		tokenOrInput,
	]);
}

export function promoteAdminRegistration(
	slugOrToken: string,
	festivalOrSlug: string,
	regIdOrFestival: string,
	inputOrRegId?: { reason?: string } | string,
	tokenOrInput?: string | { reason?: string },
): Promise<C.WaitlistPromotionResult> {
	return runAdminAction("promote", [
		slugOrToken,
		festivalOrSlug,
		regIdOrFestival,
		inputOrRegId,
		tokenOrInput,
	]);
}

export async function getRegistrationChangeLog(
	slugOrToken: string,
	festivalOrSlug: string,
	regIdOrFestival: string,
	idToken?: string,
): Promise<{ changeLogs: C.RegistrationChangeLog[] }> {
	const isLegacy =
		slugOrToken.includes(".") ||
		(Boolean(idToken) && regIdOrFestival.length > 0 && slugOrToken.length > 40);
	const [slug, fest, regId] = isLegacy
		? [festivalOrSlug, regIdOrFestival, idToken ?? ""]
		: [slugOrToken, festivalOrSlug, regIdOrFestival];
	const token = await resolveAuthToken(isLegacy ? slugOrToken : idToken);
	return rGet<{ changeLogs: C.RegistrationChangeLog[] }>(
		adm(token).registrations[":id"]["change-log"],
		{ param: { ...fp(slug, fest), id: enc(regId) } },
	);
}

export function getClassWaitlistRoster(
	idToken: string,
	slug: string,
	festivalSlug: string,
	classId: string,
) {
	return rGet<{ roster: C.AdminWaitlistRosterEntryDto[] }>(
		adm(idToken).classes[":classId"].waitlist,
		{ param: cp(slug, festivalSlug, classId) },
	);
}

export function listAdminClassRegistrations(
	slug: string,
	festivalShortName: string,
	classId: string,
	idToken?: string | null,
): Promise<C.AdminClassRegistrationsResponse> {
	return adminGet<C.AdminClassRegistrationsResponse>(
		`/organizations/${enc(slug)}/festivals/${enc(festivalShortName)}/classes/${enc(classId)}/registrations`,
		idToken,
	);
}

export function promoteAdminClassRegistration(
	slug: string,
	festivalShortName: string,
	registrationId: string,
	idToken?: string | null,
	reason?: string | null,
): Promise<ClassRegistrationLifecycleResult> {
	return adminPost<ClassRegistrationLifecycleResult>(
		`/organizations/${enc(slug)}/festivals/${enc(festivalShortName)}/registrations/${enc(registrationId)}/promote`,
		reason !== undefined ? { reason } : {},
		idToken,
	);
}

export function reverseOfferAdminClassRegistration(
	slug: string,
	festivalShortName: string,
	registrationId: string,
	idToken?: string | null,
	reason?: string | null,
): Promise<ClassRegistrationLifecycleResult> {
	return adminPost<ClassRegistrationLifecycleResult>(
		`/organizations/${enc(slug)}/festivals/${enc(festivalShortName)}/registrations/${enc(registrationId)}/reverse-offer`,
		reason !== undefined ? { reason } : {},
		idToken,
	);
}

export function withdrawAdminClassRegistration(
	slug: string,
	festivalShortName: string,
	registrationId: string,
	idToken?: string | null,
	reason?: string | null,
): Promise<ClassRegistrationLifecycleResult> {
	return adminPost<ClassRegistrationLifecycleResult>(
		`/organizations/${enc(slug)}/festivals/${enc(festivalShortName)}/registrations/${enc(registrationId)}/withdraw`,
		reason !== undefined ? { reason } : {},
		idToken,
	);
}

export function discardAdminDraftRegistration(
	slug: string,
	festivalShortName: string,
	registrationId: string,
	idToken: string | null | undefined,
	reason: string,
): Promise<ClassRegistrationLifecycleResult> {
	return adminPost<ClassRegistrationLifecycleResult>(
		`/organizations/${enc(slug)}/festivals/${enc(festivalShortName)}/registrations/${enc(registrationId)}/discard`,
		{ reason },
		idToken,
	);
}

export function lookupRegistrarRecords(
	slug: string,
	festivalShortName: string,
	query: string,
	idToken?: string | null,
): Promise<C.RegistrarLookupResponse> {
	return adminGet<C.RegistrarLookupResponse>(
		`/organizations/${enc(slug)}/festivals/${enc(festivalShortName)}/registrar/lookup?q=${enc(query)}`,
		idToken,
	);
}
