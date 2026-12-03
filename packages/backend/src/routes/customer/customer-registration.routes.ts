import {
	DiscardDraftClassRegistrationBodySchema,
	EvaluateRegistrationEligibilityInputSchema,
	type ProposedPurchaseLineItem,
	RegistrationEligibleClassesQuerySchema,
	RegistrationSearchQuerySchema,
	RegistrationTeachersQuerySchema,
	RepertoirePieceSchema,
	serializeRegistrationReportCsv,
	WithdrawClassRegistrationBodySchema,
} from "@festival/common";
import { type Context, Hono } from "hono";
import { getCookie } from "hono/cookie";
import * as v from "valibot";
import { toJsonError } from "../../auth/tenant-context.js";
import type { ClassCheckoutService } from "../../checkout/class-checkout-service.js";
import {
	CUSTOMER_SESSION_COOKIE,
	type CustomerAccountService,
} from "../../customer/customer-account-service.js";
import type { ClassRegistrationService } from "../../domains/class-registration/index.js";
import { AppError } from "../../errors/app-error.js";
import { assertNoBearerPrincipal } from "../customer-auth/customer-auth.routes.js";
import { resolveRequestOrigin } from "../shared/csrf-guard.js";
import {
	type CoLocatedRouteSecurity,
	defineRouteSecurity,
} from "../shared/route-security-metadata.js";
import {
	jsonValidator,
	preValidationGuard,
	queryValidator,
} from "../shared/schema-validator.js";
import {
	assertValidRepertoirePieces,
	type BrowserClassCheckoutDto,
	buildCustomerClassCheckoutRoutes,
	CUSTOMER_CLASS_CHECKOUT_ROUTE_SECURITY,
	type CustomerEnv,
	handleClassCheckout,
	handleClassCheckoutStatus,
	readValidJsonOrBody,
	requireCustomerAccountService,
	requireSlug,
	withCustomerAccount,
} from "./customer-class-checkout.routes.js";
import {
	buildCustomerPendingCheckoutRoutes,
	CUSTOMER_PENDING_CHECKOUT_ROUTE_SECURITY,
	type CustomerPendingCheckoutRoutesOptions,
} from "./customer-pending-checkout.routes.js";

const REG_BASE = "/festivals/:festivalShortName/registration";
const REG_ITEM = "/class-registrations/:registrationId";

const customerRegRoute = (
	method: "GET" | "POST" | "PATCH",
	path: string,
	csrfRequired: boolean,
): CoLocatedRouteSecurity =>
	defineRouteSecurity({
		method,
		path,
		authenticationClass: "customer",
		csrfRequired,
		browserAllowed: true,
	});

const CUSTOMER_REGISTRATION_CORE_SECURITY = [
	customerRegRoute("GET", `${REG_BASE}/concerto-catalog`, false),
	customerRegRoute("GET", `${REG_BASE}/teachers`, false),
	customerRegRoute("GET", `${REG_BASE}/eligible-classes`, false),
	customerRegRoute("GET", `${REG_BASE}/accompanists`, false),
	customerRegRoute("POST", `${REG_BASE}/eligibility`, true),
	customerRegRoute("GET", "/class-registrations", false),
	customerRegRoute("GET", `${REG_BASE}/class-registrations`, false),
	customerRegRoute("GET", "/registration-reports", false),
	customerRegRoute("GET", "/registration-reports/export.csv", false),
	customerRegRoute("PATCH", `${REG_ITEM}/metadata`, true),
	customerRegRoute("PATCH", `${REG_BASE}${REG_ITEM}/metadata`, true),
	customerRegRoute("POST", `${REG_ITEM}/withdraw`, true),
	customerRegRoute("POST", `${REG_ITEM}/discard`, true),
] as const satisfies readonly CoLocatedRouteSecurity[];

export const CUSTOMER_REGISTRATION_ROUTE_SECURITY = [
	...CUSTOMER_PENDING_CHECKOUT_ROUTE_SECURITY,
	...CUSTOMER_REGISTRATION_CORE_SECURITY.slice(0, 4),
	...CUSTOMER_CLASS_CHECKOUT_ROUTE_SECURITY,
	...CUSTOMER_REGISTRATION_CORE_SECURITY.slice(4),
] as const satisfies readonly CoLocatedRouteSecurity[];

export {
	type BrowserClassCheckoutDto,
	buildCustomerClassCheckoutRoutes,
	CUSTOMER_CLASS_CHECKOUT_ROUTE_SECURITY,
	handleClassCheckout,
	handleClassCheckoutStatus,
};

export interface CustomerRegistrationRoutesOptions
	extends CustomerPendingCheckoutRoutesOptions {
	customerAccountService?: CustomerAccountService;
	classCheckoutService?: ClassCheckoutService;
	classRegistrationService?: ClassRegistrationService;
}

function requireClassRegistrationService(
	service: ClassRegistrationService | undefined,
): ClassRegistrationService {
	if (!service) {
		throw new AppError("Class registration service is unavailable.", 503);
	}
	return service;
}

function withRegAccount<T>(
	c: Context<CustomerEnv>,
	cas: CustomerAccountService | undefined,
	fn: (
		s: CustomerAccountService,
		req: { slug: string; fest?: string; cookie?: string },
	) => Promise<T>,
) {
	return withCustomerAccount(c, cas, (s) =>
		fn(s, {
			slug: requireSlug(c),
			fest: c.req.param("festivalShortName"),
			cookie: getCookie(c, CUSTOMER_SESSION_COOKIE),
		}),
	);
}

function preCheckMetadataPieces(raw: unknown): void {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
	assertValidRepertoirePieces((raw as { pieces?: unknown }).pieces);
}

const CustomerUpdateRegistrationMetadataBodySchema = v.objectWithRest(
	{
		pieces: v.optional(v.array(RepertoirePieceSchema)),
		accompanistId: v.optional(v.nullable(v.string())),
		accompanistMembershipId: v.optional(v.nullable(v.string())),
		teacherMembershipId: v.optional(v.nullable(v.string())),
	},
	v.unknown(),
);

function handleUpdateRegistrationMetadata(
	c: Context<CustomerEnv>,
	options: CustomerRegistrationRoutesOptions,
	body: unknown,
) {
	return withRegAccount(
		c,
		options.customerAccountService,
		(s, { slug, fest, cookie }) =>
			s.updateRegistrationMetadata(
				slug,
				fest,
				c.req.param("registrationId") ?? "",
				cookie,
				c.req.header("X-CSRF-Token"),
				resolveRequestOrigin(c),
				body,
				options.classRegistrationService,
			),
	);
}

interface CustomerLifecycleContext {
	registrationService: ClassRegistrationService;
	registrationId: string;
	session: { organizationId: string; customerId: string };
}
const lifecycleContextCache = new WeakMap<Request, CustomerLifecycleContext>();

async function resolveCustomerLifecycleContext(
	c: Context<CustomerEnv>,
	cas?: CustomerAccountService,
	crs?: ClassRegistrationService,
): Promise<CustomerLifecycleContext> {
	const cached = lifecycleContextCache.get(c.req.raw);
	if (cached) return cached;
	assertNoBearerPrincipal(c.req.header("Authorization"));
	const accountService = requireCustomerAccountService(cas);
	const registrationService = requireClassRegistrationService(crs);
	const registrationId = c.req.param("registrationId") ?? "";
	const session = await accountService.customerSession(
		requireSlug(c),
		getCookie(c, CUSTOMER_SESSION_COOKIE),
		c.req.header("X-CSRF-Token"),
		resolveRequestOrigin(c),
	);
	const context = { registrationService, registrationId, session };
	lifecycleContextCache.set(c.req.raw, context);
	return context;
}

async function handleWithdrawRegistration(
	c: Context<CustomerEnv>,
	options: CustomerRegistrationRoutesOptions,
	body: { reason?: string | null },
) {
	try {
		const ctx = await resolveCustomerLifecycleContext(
			c,
			options.customerAccountService,
			options.classRegistrationService,
		);
		return c.json(
			await ctx.registrationService.withdraw({
				organizationId: ctx.session.organizationId,
				registrationId: ctx.registrationId,
				actor: { actorType: "parent", actorId: ctx.session.customerId },
				reason: typeof body.reason === "string" ? body.reason : null,
			}),
		);
	} catch (error) {
		return toJsonError(c, error);
	}
}

async function handleDiscardDraftRegistration(
	c: Context<CustomerEnv>,
	options: CustomerRegistrationRoutesOptions,
	body: { reason?: string | null },
) {
	try {
		const ctx = await resolveCustomerLifecycleContext(
			c,
			options.customerAccountService,
			options.classRegistrationService,
		);
		return c.json(
			await ctx.registrationService.discardDraft({
				organizationId: ctx.session.organizationId,
				registrationId: ctx.registrationId,
				actor: { actorType: "parent", actorId: ctx.session.customerId },
				reason: typeof body.reason === "string" ? body.reason : null,
			}),
		);
	} catch (error) {
		return toJsonError(c, error);
	}
}

interface EligibilityContext {
	checkoutService: ClassCheckoutService;
	session: { organizationId: string; customerId: string };
}
const eligibilityContextCache = new WeakMap<Request, EligibilityContext>();

async function resolveEligibilityContext(
	c: Context<CustomerEnv>,
	accountService?: CustomerAccountService,
	checkoutService?: ClassCheckoutService,
): Promise<EligibilityContext> {
	const cached = eligibilityContextCache.get(c.req.raw);
	if (cached) return cached;
	assertNoBearerPrincipal(c.req.header("Authorization"));
	if (!accountService || !checkoutService) {
		throw new AppError("Class checkout is unavailable.", 503);
	}
	const session = await accountService.customerSession(
		requireSlug(c),
		getCookie(c, CUSTOMER_SESSION_COOKIE),
		c.req.header("X-CSRF-Token"),
		resolveRequestOrigin(c),
	);
	const ctx = { checkoutService, session };
	eligibilityContextCache.set(c.req.raw, ctx);
	return ctx;
}

function parseEligibilityPayload(raw: unknown): {
	items: ProposedPurchaseLineItem[];
} {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new AppError("Eligibility request is invalid.", 400);
	}
	const { items } = raw as { items?: unknown };
	const isNonEmptyStr = (v: unknown) =>
		typeof v === "string" && v.trim() !== "";
	const invalid =
		!Array.isArray(items) ||
		items.length === 0 ||
		items.some(
			(i) =>
				!i ||
				typeof i !== "object" ||
				Array.isArray(i) ||
				!isNonEmptyStr((i as { childId?: unknown }).childId) ||
				!isNonEmptyStr((i as { festivalClassId?: unknown }).festivalClassId),
		);
	if (invalid) throw new AppError("Eligibility request is invalid.", 400);
	const sanitizedItems: ProposedPurchaseLineItem[] = (
		items as ProposedPurchaseLineItem[]
	).map(({ bypassWindowAndCapacity: _bypassWindowAndCapacity, ...item }) => {
		return item;
	});
	return { items: sanitizedItems };
}

export async function handleEvaluateEligibility(
	c: Context<CustomerEnv>,
	accountService?: CustomerAccountService,
	checkoutService?: ClassCheckoutService,
) {
	try {
		const { checkoutService: service, session } =
			await resolveEligibilityContext(c, accountService, checkoutService);
		const { items } = parseEligibilityPayload(
			await readValidJsonOrBody(c, "Eligibility request is invalid."),
		);
		const result = await service.evaluateEligibility({
			organizationId: session.organizationId,
			customerId: session.customerId,
			festivalShortName: c.req.param("festivalShortName"),
			items,
			mode: "advisory",
		});
		return c.json({ results: result.results });
	} catch (error) {
		return toJsonError(c, error);
	}
}

function makeReadGuard(cas: CustomerAccountService | undefined) {
	return preValidationGuard((c) => {
		assertNoBearerPrincipal(c.req.header("Authorization"));
		requireCustomerAccountService(cas);
		requireSlug(c);
	});
}

function buildRegistrationSearchRoutes(
	cas: CustomerAccountService | undefined,
) {
	const guardAccount = makeReadGuard(cas);
	return new Hono<CustomerEnv>()
		.get(
			`${REG_BASE}/teachers`,
			guardAccount,
			queryValidator(RegistrationTeachersQuerySchema),
			(c) => {
				const q = c.req.valid("query");
				return withRegAccount(c, cas, (s, { slug, fest, cookie }) =>
					s.listRegistrationTeachers(
						slug,
						fest ?? "",
						cookie,
						q.childId ?? "",
						q.divisionId ?? "",
					),
				);
			},
		)
		.get(
			`${REG_BASE}/eligible-classes`,
			guardAccount,
			queryValidator(RegistrationEligibleClassesQuerySchema),
			(c) => {
				const q = c.req.valid("query");
				return withRegAccount(c, cas, (s, { slug, fest, cookie }) =>
					s.listRegistrationEligibleClasses(
						slug,
						fest ?? "",
						cookie,
						q.childId ?? "",
						q.divisionId ?? "",
						q.teacherId ?? "",
					),
				);
			},
		);
}

async function handleRegistrationReportCsv(
	c: Context<CustomerEnv>,
	options: CustomerRegistrationRoutesOptions,
) {
	try {
		assertNoBearerPrincipal(c.req.header("Authorization"));
		const cas = requireCustomerAccountService(options.customerAccountService);
		const report = await cas.getRegistrationReport(
			requireSlug(c),
			getCookie(c, CUSTOMER_SESSION_COOKIE),
			{ role: c.req.query("role"), festivalShortName: c.req.query("festival") },
			options.classRegistrationService,
		);
		const csv = serializeRegistrationReportCsv(report.rows);
		const festSlug =
			(report.festivalShortName ?? "all")
				.trim()
				.replace(/[^A-Za-z0-9_-]/g, "-") || "all";
		const filename = `my-registrations-${report.role}-${festSlug}.csv`;
		return c.body(csv, 200, {
			"Content-Type": "text/csv; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			"Content-Disposition": `attachment; filename="${filename}"`,
		});
	} catch (error) {
		return toJsonError(c, error);
	}
}

function buildRegistrationListRoutes(
	options: CustomerRegistrationRoutesOptions,
) {
	const { customerAccountService: cas, classRegistrationService: crs } =
		options;
	const listRegs = (c: Context<CustomerEnv>) =>
		withRegAccount(c, cas, (s, { slug, fest, cookie }) =>
			s.listClassRegistrations(slug, cookie ?? "", fest, crs),
		);
	return new Hono<CustomerEnv>()
		.get(
			`${REG_BASE}/concerto-catalog`,
			makeReadGuard(cas),
			queryValidator(RegistrationSearchQuerySchema),
			(c) =>
				withRegAccount(c, cas, (s, { slug, fest, cookie }) =>
					s.searchRegistrationConcertoCatalog(
						slug,
						fest ?? "",
						cookie,
						c.req.valid("query").q ?? "",
					),
				),
		)
		.get(`${REG_BASE}/accompanists`, (c) =>
			withRegAccount(c, cas, (s, { slug, fest, cookie }) =>
				s.listRegistrationAccompanists(slug, fest ?? "", cookie),
			),
		)
		.get("/class-registrations", listRegs)
		.get(`${REG_BASE}/class-registrations`, listRegs)
		.get("/registration-reports", (c) => {
			c.header("Cache-Control", "no-store");
			return withRegAccount(c, cas, async (s, { slug, cookie }) => ({
				report: await s.getRegistrationReport(
					slug,
					cookie,
					{
						role: c.req.query("role"),
						festivalShortName: c.req.query("festival"),
					},
					crs,
				),
			}));
		})
		.get("/registration-reports/export.csv", (c) =>
			handleRegistrationReportCsv(c, options),
		);
}

function buildMetadataRoutes(options: CustomerRegistrationRoutesOptions) {
	const { customerAccountService: cas } = options;
	const guardMetadata = preValidationGuard(async (c) => {
		assertNoBearerPrincipal(c.req.header("Authorization"));
		await requireCustomerAccountService(cas).checkoutAccess(
			requireSlug(c),
			getCookie(c, CUSTOMER_SESSION_COOKIE),
			c.req.header("X-CSRF-Token"),
			resolveRequestOrigin(c),
		);
	});
	const metadataValidator = jsonValidator(
		CustomerUpdateRegistrationMetadataBodySchema,
		{
			invalidJsonMessage: "Invalid request body.",
			preCheck: preCheckMetadataPieces,
		},
	);
	return new Hono<CustomerEnv>()
		.patch(`${REG_ITEM}/metadata`, guardMetadata, metadataValidator, (c) =>
			handleUpdateRegistrationMetadata(c, options, c.req.valid("json")),
		)
		.patch(
			`${REG_BASE}${REG_ITEM}/metadata`,
			guardMetadata,
			metadataValidator,
			(c) => handleUpdateRegistrationMetadata(c, options, c.req.valid("json")),
		);
}

function buildLifecycleRoutes(options: CustomerRegistrationRoutesOptions) {
	const { customerAccountService: cas, classRegistrationService: crs } =
		options;
	const guardLifecycle = preValidationGuard<CustomerEnv>(async (c) => {
		await resolveCustomerLifecycleContext(c, cas, crs);
	});
	return new Hono<CustomerEnv>()
		.post(
			`${REG_ITEM}/withdraw`,
			guardLifecycle,
			jsonValidator(WithdrawClassRegistrationBodySchema, {
				allowEmptyJsonObject: true,
			}),
			(c) => handleWithdrawRegistration(c, options, c.req.valid("json")),
		)
		.post(
			`${REG_ITEM}/discard`,
			guardLifecycle,
			jsonValidator(DiscardDraftClassRegistrationBodySchema, {
				allowEmptyJsonObject: true,
			}),
			(c) => handleDiscardDraftRegistration(c, options, c.req.valid("json")),
		);
}

export function buildCustomerRegistrationRoutes(
	options: CustomerRegistrationRoutesOptions,
) {
	const { customerAccountService: cas, classCheckoutService: ccs } = options;
	return new Hono<CustomerEnv>()
		.route("/", buildCustomerPendingCheckoutRoutes(options))
		.route("/", buildRegistrationSearchRoutes(cas))
		.route("/", buildRegistrationListRoutes(options))
		.route("/", buildCustomerClassCheckoutRoutes(options))
		.post(
			`${REG_BASE}/eligibility`,
			preValidationGuard<CustomerEnv>(async (c) => {
				await resolveEligibilityContext(c, cas, ccs);
			}),
			jsonValidator(EvaluateRegistrationEligibilityInputSchema, {
				invalidJsonMessage: "Eligibility request is invalid.",
				preCheck: parseEligibilityPayload,
			}),
			(c) => handleEvaluateEligibility(c, cas, ccs),
		)
		.route("/", buildMetadataRoutes(options))
		.route("/", buildLifecycleRoutes(options));
}
