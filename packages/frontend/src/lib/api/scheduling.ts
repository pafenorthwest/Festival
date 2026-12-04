import {
	chunkScheduleAssignmentRows,
	parseScheduleAssignmentCsv,
	type ScheduleAssignmentInputRow,
	type ScheduleDryRunResult,
	type ScheduleValidationIssue,
	type ScheduleVersionSummary,
	type ScheduleVersionsResponse,
} from "@festival/common";
import { ApiError, apiPrefix } from "./client.js";

export type {
	ScheduleAssignmentInputRow,
	ScheduleDryRunResult,
	ScheduleValidationIssue,
	ScheduleVersionSummary,
	ScheduleVersionsResponse,
} from "@festival/common";

export interface CreateScheduleDraftRequest {
	sourceFilename?: string | null;
	idempotencyKey?: string | null;
	rows?: readonly ScheduleAssignmentInputRow[];
}

export interface StageAndValidateScheduleCsvInput {
	idToken: string;
	slug: string;
	festivalShortName: string;
	csvText: string;
	sourceFilename?: string | null;
	idempotencyKey?: string | null;
}

export interface StageAndValidateScheduleCsvResult {
	draft: ScheduleVersionSummary | null;
	dryRun: ScheduleDryRunResult;
}

export class ScheduleValidationApiError extends ApiError {
	readonly issues: ScheduleValidationIssue[];

	constructor(
		message: string,
		status: number,
		code: string | undefined,
		issues: readonly ScheduleValidationIssue[],
	) {
		super(message, status, code);
		this.name = "ScheduleValidationApiError";
		this.issues = issues.map((issue) => ({ ...issue }));
	}
}

function schedulingBasePath(slug: string, festivalShortName: string): string {
	return `${apiPrefix(true)}/organizations/${encodeURIComponent(slug)}/admin/festivals/${encodeURIComponent(festivalShortName)}/scheduling`;
}

function parseContentDispositionFilename(
	header: string | null,
	fallback: string,
): string {
	if (!header) return fallback;
	const quotedMatch = /filename="([^"]+)"/i.exec(header);
	if (quotedMatch?.[1]) return quotedMatch[1].trim() || fallback;
	const bareMatch = /filename=([^;\s]+)/i.exec(header);
	if (bareMatch?.[1]) return bareMatch[1].trim() || fallback;
	return fallback;
}

interface SchedulingErrorPayload {
	error?: string;
	code?: string;
	issues?: ScheduleValidationIssue[];
	details?: { issues?: ScheduleValidationIssue[] };
}

function extractValidationIssues(
	payload: SchedulingErrorPayload,
): ScheduleValidationIssue[] | null {
	if (Array.isArray(payload.issues)) return payload.issues;
	if (Array.isArray(payload.details?.issues)) return payload.details.issues;
	return null;
}

async function parseSchedulingJsonResponse<T>(
	response: Response,
	fallbackPath: string,
): Promise<T> {
	const rawText = await response.text();
	let payload: unknown = null;
	if (rawText) {
		try {
			payload = JSON.parse(rawText);
		} catch {
			payload = null;
		}
	}

	if (!response.ok) {
		const errorPayload = (payload ?? {}) as SchedulingErrorPayload;
		const message = errorPayload.error ?? `Request failed for ${fallbackPath}`;
		const issues = extractValidationIssues(errorPayload);
		if (response.status === 422 && issues) {
			throw new ScheduleValidationApiError(
				message,
				response.status,
				errorPayload.code,
				issues,
			);
		}
		throw new ApiError(message, response.status, errorPayload.code);
	}

	return payload as T;
}

async function schedulingJsonRequest<T>(
	idToken: string,
	url: string,
	method: "GET" | "POST",
	body?: unknown,
): Promise<T> {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${idToken}`,
		...(method === "POST" ? { "Content-Type": "application/json" } : {}),
	};
	const response = await globalThis.fetch(url, {
		method,
		credentials: "include",
		headers,
		...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}),
	});
	return parseSchedulingJsonResponse<T>(response, url);
}

export async function downloadEligibleRosterCsv(
	idToken: string,
	slug: string,
	festivalShortName: string,
): Promise<{ csv: string; filename: string }> {
	const url = `${schedulingBasePath(slug, festivalShortName)}/roster.csv`;
	const response = await globalThis.fetch(url, {
		method: "GET",
		credentials: "include",
		headers: {
			Authorization: `Bearer ${idToken}`,
		},
	});
	if (!response.ok) {
		let message = `Request failed for ${url}`;
		let code: string | undefined;
		try {
			const payload = (await response.json()) as SchedulingErrorPayload;
			if (payload.error) message = payload.error;
			code = payload.code;
		} catch {
			// Ignore non-JSON error body
		}
		throw new ApiError(message, response.status, code);
	}
	const csv = await response.text();
	const fallback = `${festivalShortName}-eligible-roster.csv`;
	const filename = parseContentDispositionFilename(
		response.headers.get("Content-Disposition"),
		fallback,
	);
	return { csv, filename };
}

export function listScheduleVersions(
	idToken: string,
	slug: string,
	festivalShortName: string,
): Promise<ScheduleVersionsResponse> {
	const url = `${schedulingBasePath(slug, festivalShortName)}/versions`;
	return schedulingJsonRequest<ScheduleVersionsResponse>(idToken, url, "GET");
}

export function createScheduleDraft(
	idToken: string,
	slug: string,
	festivalShortName: string,
	input: CreateScheduleDraftRequest = {},
): Promise<ScheduleVersionSummary> {
	const url = `${schedulingBasePath(slug, festivalShortName)}/drafts`;
	return schedulingJsonRequest<ScheduleVersionSummary>(
		idToken,
		url,
		"POST",
		input,
	);
}

export function appendScheduleDraftRows(
	idToken: string,
	slug: string,
	festivalShortName: string,
	versionId: string,
	rows: readonly ScheduleAssignmentInputRow[],
): Promise<{ versionId: string; stagedRowCount: number }> {
	const url = `${schedulingBasePath(slug, festivalShortName)}/drafts/${encodeURIComponent(versionId)}/rows`;
	return schedulingJsonRequest<{ versionId: string; stagedRowCount: number }>(
		idToken,
		url,
		"POST",
		{ rows },
	);
}

export function validateScheduleDraft(
	idToken: string,
	slug: string,
	festivalShortName: string,
	versionId: string,
): Promise<ScheduleDryRunResult> {
	const url = `${schedulingBasePath(slug, festivalShortName)}/drafts/${encodeURIComponent(versionId)}/validate`;
	return schedulingJsonRequest<ScheduleDryRunResult>(idToken, url, "POST", {});
}

export function publishScheduleDraft(
	idToken: string,
	slug: string,
	festivalShortName: string,
	versionId: string,
	idempotencyKey?: string,
): Promise<ScheduleVersionSummary> {
	const url = `${schedulingBasePath(slug, festivalShortName)}/drafts/${encodeURIComponent(versionId)}/publish`;
	return schedulingJsonRequest<ScheduleVersionSummary>(
		idToken,
		url,
		"POST",
		idempotencyKey ? { idempotencyKey } : {},
	);
}

export async function stageAndValidateScheduleCsv(
	input: StageAndValidateScheduleCsvInput,
): Promise<StageAndValidateScheduleCsvResult> {
	const parsed = parseScheduleAssignmentCsv(input.csvText);
	if (parsed.issues.length > 0) {
		return {
			draft: null,
			dryRun: {
				versionId: "",
				versionNumber: 0,
				valid: false,
				totalRows: 0,
				validRowCount: 0,
				issues: parsed.issues,
			},
		};
	}

	const chunks = chunkScheduleAssignmentRows(parsed.rows);
	const firstChunk = chunks[0] ?? [];
	const draft = await createScheduleDraft(
		input.idToken,
		input.slug,
		input.festivalShortName,
		{
			sourceFilename: input.sourceFilename ?? null,
			idempotencyKey: input.idempotencyKey ?? null,
			rows: firstChunk,
		},
	);

	for (let i = 1; i < chunks.length; i += 1) {
		await appendScheduleDraftRows(
			input.idToken,
			input.slug,
			input.festivalShortName,
			draft.id,
			chunks[i],
		);
	}

	const dryRun = await validateScheduleDraft(
		input.idToken,
		input.slug,
		input.festivalShortName,
		draft.id,
	);
	return { draft, dryRun };
}
