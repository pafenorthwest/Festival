import { describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { InMemoryCheckoutRepository } from "../src/checkout/checkout-repository.js";
import { InMemoryClassCheckoutExecutionRepository } from "../src/checkout/class-checkout-execution.js";
import {
	ClassCheckoutRecoveryRequiredError,
	ClassCheckoutService,
} from "../src/checkout/class-checkout-service.js";
import { InMemoryMembershipCommerceRepository } from "../src/commerce/membership-commerce-repository.js";
import {
	CUSTOMER_SESSION_COOKIE,
	type CustomerAccountService,
} from "../src/customer/customer-account-service.js";
import { InMemoryCustomerAccountRepository } from "../src/customer/in-memory-customer-account-repository.js";
import { AppError } from "../src/errors/app-error.js";
import { InMemoryOrganizationRepository } from "../src/repo/in-memory-organization-repository.js";
import type { CustomerEnv } from "../src/routes/customer/customer-class-checkout.routes.js";
import {
	buildCustomerRegistrationRoutes,
	type CustomerRegistrationRoutesOptions,
	handleEvaluateEligibility,
} from "../src/routes/customer/customer-registration.routes.js";

type Headers = Record<string, string>;

const AUTH = { Cookie: `${CUSTOMER_SESSION_COOKIE}=sess_1` };
const JSON_HDR = { "Content-Type": "application/json" };
const VALID_UUID = "12345678-1234-4234-8234-1234567890ab";

function createFakeServices() {
	const calls: Record<string, unknown[]> = {
		listTeachers: [],
		listEligibleClasses: [],
		listAccompanists: [],
		listClassRegistrations: [],
		checkoutAccess: [],
		formAccess: [],
		customerSession: [],
		startCheckout: [],
		evaluateEligibility: [],
		updateRegistrationMetadata: [],
	};

	const customerAccountService = {
		listRegistrationTeachers: async (
			slug: string,
			festivalShortName: string,
			sessionId?: string,
			childId?: string,
			divisionId?: string,
		) => {
			calls.listTeachers.push({
				slug,
				festivalShortName,
				sessionId,
				childId,
				divisionId,
			});
			return { teachers: [{ id: "teacher_1", name: "Jane Doe" }] };
		},
		listRegistrationEligibleClasses: async (
			slug: string,
			festivalShortName: string,
			sessionId?: string,
			childId?: string,
			divisionId?: string,
			teacherId?: string,
		) => {
			calls.listEligibleClasses.push({
				slug,
				festivalShortName,
				sessionId,
				childId,
				divisionId,
				teacherId,
			});
			return { classes: [{ id: "class_1", displayName: "Piano Solo" }] };
		},
		listRegistrationAccompanists: async (
			slug: string,
			festivalShortName: string,
			sessionId?: string,
		) => {
			calls.listAccompanists.push({ slug, festivalShortName, sessionId });
			return { accompanists: [{ id: "acc_1", name: "John Smith" }] };
		},
		listClassRegistrations: async (
			slug: string,
			sessionId: string,
			festivalShortName?: string,
		) => {
			calls.listClassRegistrations.push({ slug, sessionId, festivalShortName });
			return { registrations: [{ id: "reg_1", festivalShortName }] };
		},
		updateRegistrationMetadata: async (
			slug: string,
			festivalShortName: string | undefined,
			registrationId: string,
			sessionId: string | undefined,
			csrfToken: string | undefined,
			origin: string | undefined,
			input: unknown,
		) => {
			calls.updateRegistrationMetadata.push({
				slug,
				festivalShortName,
				registrationId,
				sessionId,
				csrfToken,
				origin,
				input,
			});
			if (!sessionId) {
				throw new AppError("Customer session is invalid.", 401);
			}
			if (registrationId === "closed-reg") {
				throw new AppError(
					"Registration metadata edits are closed for this festival.",
					422,
				);
			}
			const typedInput = input as {
				pieces?: Array<{ composer?: unknown; durationSeconds?: unknown }>;
			};
			if (Array.isArray(typedInput?.pieces)) {
				for (const piece of typedInput.pieces) {
					if (typeof piece?.composer !== "string" || !piece.composer.trim()) {
						throw new AppError(
							"Each repertoire piece must have a valid composer.",
							400,
						);
					}
					if (
						typeof piece.durationSeconds !== "number" ||
						piece.durationSeconds <= 0
					) {
						throw new AppError(
							"Each repertoire piece must have a positive whole-number duration in seconds.",
							400,
						);
					}
				}
			}
			return {
				metadata: {
					id: "meta_1",
					organizationId: "org_1",
					checkoutIntentId: "intent_1",
					classEntitlementId: registrationId,
					festivalClassId: "class_1",
					childId: "child_1",
					teacherId: "teacher_1",
					accompanistMembershipId: null,
					repertoireJson: typedInput?.pieces ?? [],
					createdAtIso: "2026-01-01T00:00:00.000Z",
				},
			};
		},
		formAccess: async (
			slug: string,
			sessionId?: string,
			csrfToken?: string,
			origin?: string,
		) => {
			calls.formAccess.push({ slug, sessionId, csrfToken, origin });
			if (!sessionId) throw new AppError("Customer session is invalid.", 401);
			return { organizationId: "org_1", customerId: "cust_1" };
		},
		checkoutAccess: async (
			slug: string,
			sessionId?: string,
			csrfToken?: string,
			origin?: string,
		) => {
			calls.checkoutAccess.push({ slug, sessionId, csrfToken, origin });
			if (!sessionId) throw new AppError("Customer session is invalid.", 401);
			return {
				organizationId: "org_1",
				customerId: "cust_1",
				shopifyCustomerAccessToken: "buyer_tok_1",
			};
		},
		customerSession: async (
			slug: string,
			sessionId?: string,
			csrfToken?: string,
			origin?: string,
		) => {
			calls.customerSession.push({ slug, sessionId, csrfToken, origin });
			if (!sessionId) throw new AppError("Customer session is invalid.", 401);
			return {
				organizationId: "org_1",
				customerId: "cust_1",
			};
		},
	} as unknown as CustomerAccountService;

	const classCheckoutService = {
		evaluateEligibility: async (input: unknown) => {
			calls.evaluateEligibility.push(input);
			const typed = input as {
				organizationId: string;
				customerId: string;
				festivalShortName?: string;
				items: Array<{ childId: string; festivalClassId: string }>;
			};
			if (typed.festivalShortName === "nonexistent-festival") {
				throw new AppError("Active festival not found.", 404);
			}
			if (
				typed.items.some(
					(item) =>
						item.childId === "other_cust_child" ||
						item.childId === "nonexistent_child",
				)
			) {
				throw new AppError("Child not found.", 404);
			}
			return {
				results: typed.items.map((item) => ({
					childId: item.childId,
					festivalClassId: item.festivalClassId,
					eligible: true,
					isEligible: true,
					reasonCode: "AVAILABLE",
				})),
			};
		},
		start: async (input: unknown) => {
			calls.startCheckout.push(input);
			const typedInput = input as {
				festivalShortName?: string;
				festivalClassId?: string;
				pieces?: Array<{ composer?: unknown }>;
			};
			if (typedInput.festivalShortName === "nonexistent-festival") {
				throw new AppError("Active festival not found.", 404);
			}
			if (typedInput.festivalClassId === "cross-festival-class") {
				throw new AppError(
					"Festival class configuration does not belong to the active festival.",
					400,
				);
			}
			if (typedInput.festivalClassId === "other-org-class") {
				throw new AppError("Festival class configuration not found.", 404);
			}
			if (typedInput.festivalClassId === "database-failure-class") {
				const error = new AppError(
					"We couldn't save this class registration. Please try again.",
					500,
					"checkout_database_failure",
				);
				Object.assign(error, {
					rawDatabaseDiagnostic: "synthetic database diagnostic",
				});
				throw error;
			}
			if (Array.isArray(typedInput.pieces)) {
				for (const piece of typedInput.pieces) {
					if (typeof piece?.composer !== "string" || !piece.composer.trim()) {
						throw new AppError(
							"Each repertoire piece must have a valid composer.",
							400,
						);
					}
				}
			}
			return {
				checkoutUrl: "https://checkout.example.com/c/123",
				intentId: "intent_1",
				correlationId: "corr_1",
				intent: {
					id: "intent_1",
					intentType: "class_entry",
					status: "checkout_started",
				},
			};
		},
	} as unknown as ClassCheckoutService;

	return { customerAccountService, classCheckoutService, calls };
}

function createTestApp(options: CustomerRegistrationRoutesOptions = {}) {
	const app = new Hono();
	app.route(
		"/organizations/:slug/customer",
		buildCustomerRegistrationRoutes(options),
	);
	return app;
}

function req(
	app: Hono,
	method: string,
	path: string,
	headers?: Headers,
	body?: string,
) {
	return app.request(`/organizations/fest/customer${path}`, {
		method,
		headers,
		body,
	});
}

describe("deterministic class checkout recovery routes", () => {
	const path = "/festivals/spring-2026/registration/checkout/status";
	const reference = "CCR-8564900F445F";
	const headers = {
		...AUTH,
		...JSON_HDR,
		"X-CSRF-Token": "csrf",
		"Idempotency-Key": VALID_UUID,
		Origin: "https://festival.example",
	};
	it("authenticates status lookup and projects only customer-safe recovery fields", async () => {
		const { customerAccountService, classCheckoutService, calls } =
			createFakeServices();
		let received: unknown;
		Object.assign(classCheckoutService, {
			recoveryStatus: async (input: unknown) => {
				received = input;
				return {
					status: "recovery_required",
					recoveryReference: reference,
					festivalShortName: "spring-2026",
					reasonCode: "shopify_outcome_unknown",
					retryAllowed: false,
					restartAllowed: true,
					shopifyCartId: "secret-cart",
					idempotencyKey: "secret-key",
					buyerAccessToken: "secret-token",
				};
			},
		});
		const result = await req(
			createTestApp({ customerAccountService, classCheckoutService }),
			"POST",
			path,
			headers,
			JSON.stringify({ recoveryReference: reference }),
		);
		expect(result.status).toBe(200);
		expect(result.headers.get("Cache-Control")).toBe("no-store");
		expect(await result.json()).toEqual({
			status: "recovery_required",
			recoveryReference: reference,
			festivalShortName: "spring-2026",
			reasonCode: "shopify_outcome_unknown",
			retryAllowed: false,
			restartAllowed: true,
		});
		expect(calls.formAccess).toHaveLength(1);
		expect(calls.checkoutAccess).toHaveLength(0);
		expect(received).toMatchObject({
			organizationId: "org_1",
			customerId: "cust_1",
			festivalShortName: "spring-2026",
			recoveryReference: reference,
			idempotencyKey: VALID_UUID,
		});
	});
	it("projects submissionMatched on resolved recovery status responses", async () => {
		for (const submissionMatched of [false, true]) {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			Object.assign(classCheckoutService, {
				recoveryStatus: async () => ({
					status: "resolved",
					recoveryReference: reference,
					festivalShortName: "spring-2026",
					reasonCode: "checkout_already_completed",
					retryAllowed: false,
					submissionMatched,
				}),
			});
			const result = await req(
				createTestApp({ customerAccountService, classCheckoutService }),
				"POST",
				path,
				headers,
				JSON.stringify({ recoveryReference: reference }),
			);
			expect(result.status).toBe(200);
			expect(await result.json()).toEqual({
				status: "resolved",
				recoveryReference: reference,
				festivalShortName: "spring-2026",
				reasonCode: "checkout_already_completed",
				retryAllowed: false,
				submissionMatched,
			});
		}
	});
	it("rejects missing authentication, bearer principals, keys, and extra payload fields", async () => {
		const { customerAccountService, classCheckoutService } =
			createFakeServices();
		const app = createTestApp({ customerAccountService, classCheckoutService });
		const body = JSON.stringify({ recoveryReference: reference });
		expect((await req(app, "POST", path, JSON_HDR, body)).status).toBe(401);
		expect(
			(
				await req(
					app,
					"POST",
					path,
					{ ...headers, Authorization: "Bearer principal" },
					body,
				)
			).status,
		).toBe(400);
		expect(
			(await req(app, "POST", path, { ...AUTH, ...JSON_HDR }, body)).status,
		).toBe(400);
		expect(
			(
				await req(
					app,
					"POST",
					path,
					headers,
					JSON.stringify({
						recoveryReference: reference,
						shopifyCartId: "injected",
					}),
				)
			).status,
		).toBe(400);
	});
	it("returns the blocking festival from recorded recovery before OAuth access", async () => {
		const repository = new InMemoryClassCheckoutExecutionRepository();
		await repository.prepare({
			organizationId: "org_1",
			customerId: "cust_1",
			intentId: "intent",
			fingerprint: "fingerprint",
			requestSnapshot: {
				festivalId: "internal-festival-id",
				festivalShortName: "fall-2026",
			},
		});
		const claimed = await repository.claim({
			organizationId: "org_1",
			intentId: "intent",
			owner: "worker",
		});
		if (!claimed) throw new Error("Expected worker claim");
		await repository.recordRecoveryRequired({
			claim: {
				organizationId: "org_1",
				intentId: "intent",
				owner: "worker",
				generation: claimed.generation,
			},
			reason: "shopify_outcome_unknown",
			evidence: { message: "internal-evidence" },
		});
		const record = await repository.get("org_1", "intent");
		if (!record) throw new Error("Expected recorded recovery");
		const { customerAccountService, classCheckoutService, calls } =
			createFakeServices();
		Object.assign(customerAccountService, {
			checkoutAccess: async () => {
				calls.checkoutAccess.push("unexpected-provider-access");
				throw new AppError("Provider unavailable", 503);
			},
		});
		Object.assign(classCheckoutService, {
			preflightRecovery: async () => {
				throw new ClassCheckoutRecoveryRequiredError(record, false);
			},
		});
		const result = await req(
			createTestApp({ customerAccountService, classCheckoutService }),
			"POST",
			"/festivals/spring-2026/registration/checkout",
			headers,
			JSON.stringify({
				lineItems: [
					{
						childId: "child",
						festivalClassId: "class",
						teacherId: "teacher",
						pieces: [],
					},
				],
			}),
		);
		expect(result.status).toBe(409);
		const body = await result.json();
		expect(body.code).toBe("checkout_recovery_required");
		expect(body.recovery).toEqual({
			status: "recovery_required",
			recoveryReference: record.recoveryReference,
			festivalShortName: "fall-2026",
			reasonCode: "shopify_outcome_unknown",
			retryAllowed: false,
			recordedAtIso: record.recoveryRecordedAtIso,
		});
		expect(JSON.stringify(body)).not.toContain("internal-evidence");
		expect(result.headers.get("Cache-Control")).toBe("no-store");
		expect(calls.checkoutAccess).toHaveLength(0);
		expect(calls.startCheckout).toHaveLength(0);
		expect(calls.formAccess).toHaveLength(1);
	});
});

describe("unissued class checkout restart routes", () => {
	const path = "/festivals/spring-2026/registration/checkout/restart";
	const reference = "CCR-8564900F445F";
	const headers = {
		...AUTH,
		...JSON_HDR,
		"X-CSRF-Token": "csrf",
		Origin: "https://festival.example",
	};
	const scope = {
		organizationId: "org_1",
		customerId: "cust_1",
		festivalShortName: "spring-2026",
	};

	it("accepts deployed CCR and legacy UUID references and the returned replacement UUID at checkout", async () => {
		for (const recoveryReference of [reference, VALID_UUID]) {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			Object.assign(classCheckoutService, {
				recoveryStatus: async () => ({
					status: "recovery_required",
					recoveryReference,
					reasonCode: "checkout_expired",
					retryAllowed: false,
					restartAllowed: true,
				}),
				restartUnissuedCart: async () => ({
					replacementKey: VALID_UUID,
					registrations: [],
				}),
			});
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const status = await req(
				app,
				"POST",
				path.replace("/restart", "/status"),
				{ ...headers, "Idempotency-Key": VALID_UUID },
				JSON.stringify({ recoveryReference }),
			);
			expect(status.status).toBe(200);
			const restart = await req(
				app,
				"POST",
				path,
				headers,
				JSON.stringify({ recoveryReference }),
			);
			expect(restart.status).toBe(200);
			const { replacementKey } = await restart.json();
			const checkout = await req(
				app,
				"POST",
				path.replace("/restart", ""),
				{ ...headers, "Idempotency-Key": replacementKey },
				JSON.stringify({
					lineItems: [
						{
							childId: "child",
							festivalClassId: "class",
							teacherId: "teacher",
							pieces: [],
						},
					],
				}),
			);
			expect(checkout.status).toBe(200);
		}
	});

	it("discovers a restart reference using only the tenant customer session", async () => {
		const { customerAccountService, classCheckoutService, calls } =
			createFakeServices();
		const lookups: unknown[] = [];
		Object.assign(customerAccountService, {
			customerReadAccess: async (slug: string, sessionId?: string) => {
				expect(slug).toBe("fest");
				if (!sessionId) throw new AppError("Customer session is invalid.", 401);
				expect(sessionId).toBe("sess_1");
				return scope;
			},
		});
		let availableReference: string | null = reference;
		Object.assign(classCheckoutService, {
			findUnissuedCartRestart: async (input: unknown) => {
				lookups.push(input);
				return { recoveryReference: availableReference };
			},
		});
		const app = createTestApp({ customerAccountService, classCheckoutService });
		const found = await req(app, "GET", path, AUTH);
		expect(found.status).toBe(200);
		expect(found.headers.get("Cache-Control")).toBe("no-store");
		expect(await found.json()).toEqual({ recoveryReference: reference });
		availableReference = null;
		const empty = await req(app, "GET", path, AUTH);
		expect(await empty.json()).toEqual({ recoveryReference: null });
		expect((await req(app, "GET", path)).status).toBe(401);
		expect(
			(await req(app, "GET", path, { ...AUTH, Authorization: "Bearer admin" }))
				.status,
		).toBe(400);
		expect(lookups).toEqual([scope, scope]);
		expect(calls.formAccess).toHaveLength(0);
		expect(calls.checkoutAccess).toHaveLength(0);
	});

	it("restores the saved registrations with a replacement key and omits internal fields", async () => {
		const { customerAccountService, classCheckoutService, calls } =
			createFakeServices();
		const piece = {
			title: "Sonatina",
			composer: "Clementi",
			durationSeconds: 90,
			catalogWorkId: "work_1",
		};
		const registration = {
			lineId: "intent_line_1",
			childId: "child_1",
			childName: "Alex",
			divisionId: "division_1",
			divisionName: "Piano",
			teacherId: "teacher_1",
			teacherName: "Jamie",
			classId: "class_1",
			className: "Solo Piano",
			priceCents: 4500,
			accompanistId: null,
			pieces: [piece],
		};
		let received: unknown;
		Object.assign(classCheckoutService, {
			restartUnissuedCart: async (input: unknown) => {
				received = input;
				return {
					replacementKey: VALID_UUID,
					oldIdempotencyKey: "internal-key",
					shopifyCartId: "internal-cart",
					registrations: [
						{
							...registration,
							shopifyVariantGid: "internal-variant",
							pieces: [{ ...piece, accessToken: "internal-token" }],
						},
					],
				};
			},
		});
		const result = await req(
			createTestApp({ customerAccountService, classCheckoutService }),
			"POST",
			path,
			headers,
			JSON.stringify({ recoveryReference: reference }),
		);
		expect(result.status).toBe(200);
		expect(result.headers.get("Cache-Control")).toBe("no-store");
		expect(await result.json()).toEqual({
			replacementKey: VALID_UUID,
			registrations: [registration],
		});
		expect(received).toEqual({ ...scope, recoveryReference: reference });
		expect(calls.formAccess).toEqual([
			{
				slug: "fest",
				sessionId: "sess_1",
				csrfToken: "csrf",
				origin: "https://festival.example",
			},
		]);
		expect(calls.checkoutAccess).toHaveLength(0);
	});

	it("rejects unauthenticated, cross-origin, and malformed restart submissions", async () => {
		const { customerAccountService, classCheckoutService } =
			createFakeServices();
		const formAccess = customerAccountService.formAccess;
		customerAccountService.formAccess = async (
			slug,
			sessionId,
			csrf,
			origin,
		) => {
			const access = await formAccess(slug, sessionId, csrf, origin);
			if (csrf !== "csrf" || origin !== "https://festival.example")
				throw new AppError("CSRF validation failed.", 403);
			return access;
		};
		const app = createTestApp({ customerAccountService, classCheckoutService });
		const body = { recoveryReference: reference };
		for (const [requestHeaders, payload, status] of [
			[JSON_HDR, body, 401],
			[{ ...headers, Authorization: "Bearer admin" }, body, 400],
			[{ ...headers, "X-CSRF-Token": "" }, body, 403],
			[{ ...headers, Origin: "https://other.example" }, body, 403],
			[headers, { recoveryReference: "invalid" }, 400],
			[headers, { ...body, customerId: "other-customer" }, 400],
		] as const) {
			const response = await req(
				app,
				"POST",
				path,
				requestHeaders,
				JSON.stringify(payload),
			);
			expect(response.status).toBe(status);
			expect(response.headers.get("Cache-Control")).toBe("no-store");
		}
	});
});

describe("Customer Registration Routes", () => {
	describe("GET /festivals/:festivalShortName/registration/teachers", () => {
		it("returns teachers list with valid session", async () => {
			const { customerAccountService, calls } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const path =
				"/festivals/spring-2026/registration/teachers?childId=c1&divisionId=d1";
			const res = await req(app, "GET", path, AUTH);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				teachers: [{ id: "teacher_1", name: "Jane Doe" }],
			});
			expect(calls.listTeachers[0]).toEqual({
				slug: "fest",
				festivalShortName: "spring-2026",
				sessionId: "sess_1",
				childId: "c1",
				divisionId: "d1",
			});
		});

		it("returns 503 when customerAccountService is missing", async () => {
			const app = createTestApp({});
			const res = await req(
				app,
				"GET",
				"/festivals/spring-2026/registration/teachers",
				AUTH,
			);
			expect(res.status).toBe(503);
			expect(await res.json()).toEqual({
				error: "Customer Account is unavailable.",
			});
		});
	});

	describe("GET /festivals/:festivalShortName/registration/eligible-classes", () => {
		it("returns eligible classes with query params", async () => {
			const { customerAccountService, calls } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const path =
				"/festivals/spring-2026/registration/eligible-classes?childId=c1&divisionId=d1&teacherId=t1";
			const res = await req(app, "GET", path, AUTH);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				classes: [{ id: "class_1", displayName: "Piano Solo" }],
			});
			expect(calls.listEligibleClasses[0]).toEqual({
				slug: "fest",
				festivalShortName: "spring-2026",
				sessionId: "sess_1",
				childId: "c1",
				divisionId: "d1",
				teacherId: "t1",
			});
		});
	});

	describe("GET /festivals/:festivalShortName/registration/accompanists", () => {
		it("returns accompanists list with valid session", async () => {
			const { customerAccountService, calls } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const path = "/festivals/spring-2026/registration/accompanists";
			const res = await req(app, "GET", path, AUTH);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				accompanists: [{ id: "acc_1", name: "John Smith" }],
			});
			expect(calls.listAccompanists[0]).toEqual({
				slug: "fest",
				festivalShortName: "spring-2026",
				sessionId: "sess_1",
			});
		});
	});

	describe("POST class checkout", () => {
		it("handles valid checkout with session, CSRF, and idempotency key", async () => {
			const { customerAccountService, classCheckoutService, calls } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
				divisionId: "div_1",
				instrumentId: "instrument_1",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_token_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(200);
			expect(res.headers.get("Cache-Control")).toBe("no-store");
			const json = await res.json();
			expect(json).toEqual({
				checkoutUrl: "https://checkout.example.com/c/123",
				correlationId: "corr_1",
			});
			expect(json).not.toHaveProperty("intent");
			expect(json).not.toHaveProperty("intentId");
			expect(calls.startCheckout.length).toBe(1);
			expect(calls.startCheckout[0]).toMatchObject({
				festivalClassId: "class_1",
				childId: "child_1",
				divisionId: "div_1",
				instrumentId: "instrument_1",
				festivalShortName: "spring-2026",
				buyerAccessToken: "buyer_tok_1",
				idempotencyKey: VALID_UUID,
			});
		});

		it("returns a safe 500 response for a database checkout failure", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				{
					...AUTH,
					...JSON_HDR,
					"Idempotency-Key": VALID_UUID,
					"X-CSRF-Token": "csrf_token_1",
					Origin: "https://fest.example.com",
				},
				JSON.stringify({
					festivalClassId: "database-failure-class",
					childId: "child_1",
				}),
			);

			expect(res.status).toBe(500);
			const json = await res.json();
			expect(json).toEqual({
				error: "We couldn't save this class registration. Please try again.",
				code: "checkout_database_failure",
			});
			expect(json).not.toHaveProperty("rawDatabaseDiagnostic");
			expect(json).not.toHaveProperty("databaseSqlState");
			expect(json).not.toHaveProperty("databaseConstraint");
			expect(json).not.toHaveProperty("databaseTable");
			expect(json).not.toHaveProperty("databaseColumn");
			expect(json).not.toHaveProperty("stage");
			expect(JSON.stringify(json)).not.toContain(
				"synthetic database diagnostic",
			);
		});

		it("handles multi-line checkout with lineItems payload", async () => {
			const { customerAccountService, classCheckoutService, calls } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				lineItems: [
					{
						festivalClassId: "class_1",
						childId: "child_1",
						teacherId: "teacher_1",
						instrumentId: "instrument_1",
						pieces: [
							{ title: "Piece 1", composer: "Bach", durationSeconds: 120 },
						],
					},
					{
						festivalClassId: "class_2",
						childId: "child_2",
						teacherId: "teacher_1",
						pieces: [
							{ title: "Piece 2", composer: "Mozart", durationSeconds: 180 },
						],
					},
				],
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				checkoutUrl: "https://checkout.example.com/c/123",
				correlationId: "corr_1",
			});
			expect(calls.startCheckout.length).toBe(1);
			expect(calls.startCheckout[0]).toMatchObject({
				organizationId: "org_1",
				customerId: "cust_1",
				festivalShortName: "spring-2026",
				lineItems: payload.lineItems,
			});
		});

		it("strips candidate markers from lineItems payload before calling checkoutService.start", async () => {
			const { customerAccountService, classCheckoutService, calls } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				lineItems: [
					{
						id: "candidate:class_1",
						festivalClassId: "class_1",
						childId: "child_1",
						teacherId: "teacher_1",
						pieces: [
							{ title: "Piece 1", composer: "Bach", durationSeconds: 120 },
						],
						isCandidate: true,
					},
				],
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(200);
			expect(calls.startCheckout.length).toBe(1);
			const receivedLines = (
				calls.startCheckout[0] as { lineItems: Array<Record<string, unknown>> }
			).lineItems;
			expect(receivedLines[0].isCandidate).toBeUndefined();
			expect(receivedLines[0].id).toBe("class_1");
		});

		it("handles /class-checkout without festivalShortName in route", async () => {
			const { customerAccountService, classCheckoutService, calls } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
				divisionId: "div_2",
				festivalShortName: "fest_from_body",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/class-checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(200);
			const json = await res.json();
			expect(json).toEqual({
				checkoutUrl: "https://checkout.example.com/c/123",
				correlationId: "corr_1",
			});
			expect(json).not.toHaveProperty("intent");
			expect(json).not.toHaveProperty("intentId");
			expect(calls.startCheckout[0]).toMatchObject({
				divisionId: "div_2",
				festivalShortName: "fest_from_body",
			});
		});

		it("passes divisionId through from payload to checkoutService.start", async () => {
			const { customerAccountService, classCheckoutService, calls } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
				divisionId: "target-division-42",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/class-checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(200);
			expect(calls.startCheckout[0]).toMatchObject({
				divisionId: "target-division-42",
			});
		});

		it("does not forward unvalidated organizationSlug from payload", async () => {
			const { customerAccountService, classCheckoutService, calls } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
				organizationSlug: "unvalidated_slug",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/class-checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(200);
			expect(calls.startCheckout[0]).not.toHaveProperty("organizationSlug");
		});

		it("returns 400 when currency is passed in checkout body", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
				currency: "CAD",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/class-checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Class checkout request contains unexpected fields: currency",
			});
		});

		it("returns 400 when currencyCode is passed in checkout body", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
				currencyCode: "CAD",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/class-checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error:
					"Class checkout request contains unexpected fields: currencyCode",
			});
		});

		it("returns 400 for invalid idempotency key", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const res = await req(
				app,
				"POST",
				"/class-checkout",
				{ ...AUTH, ...JSON_HDR, "Idempotency-Key": "invalid-uuid" },
				JSON.stringify({}),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Checkout request is invalid.",
			});
		});

		it("returns 503 when classCheckoutService is missing", async () => {
			const { customerAccountService } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const res = await req(
				app,
				"POST",
				"/class-checkout",
				{ ...AUTH, ...JSON_HDR, "Idempotency-Key": VALID_UUID },
				JSON.stringify({}),
			);
			expect(res.status).toBe(503);
			expect(await res.json()).toEqual({
				error: "Class checkout is unavailable.",
			});
		});

		it("returns 400 when repertoire piece has missing or blank composer", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
				pieces: [
					{
						title: "Minuet in G",
						composer: "   ",
						durationSeconds: 120,
					},
				],
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Each repertoire piece must have a valid composer.",
			});
		});

		it("returns 400 when repertoire piece omits composer", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
				pieces: [
					{
						title: "Minuet in G",
						durationSeconds: 120,
					},
				],
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Each repertoire piece must have a valid composer.",
			});
		});

		it("passes festivalShortName from route param and succeeds for valid festival", async () => {
			const { customerAccountService, classCheckoutService, calls } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(200);
			expect(calls.startCheckout[0]).toMatchObject({
				festivalShortName: "spring-2026",
			});
		});

		it("returns 404 when festival does not exist", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "class_1",
				childId: "child_1",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/nonexistent-festival/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({
				error: "Active festival not found.",
			});
		});

		it("returns 400 when class belongs to a different festival of the organization (no primary-festival fallback)", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "cross-festival-class",
				childId: "child_1",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error:
					"Festival class configuration does not belong to the active festival.",
			});
		});

		it("returns 404 when class belongs to another organization", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				festivalClassId: "other-org-class",
				childId: "child_1",
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"Idempotency-Key": VALID_UUID,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({
				error: "Festival class configuration not found.",
			});
		});
	});

	describe("POST /festivals/:festivalShortName/registration/eligibility", () => {
		it("returns eligibility results for valid session and items", async () => {
			const { customerAccountService, classCheckoutService, calls } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				items: [
					{ childId: "child_1", festivalClassId: "class_1" },
					{ childId: "child_2", festivalClassId: "class_2" },
				],
			};
			const headers = {
				...AUTH,
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				results: [
					{
						childId: "child_1",
						festivalClassId: "class_1",
						eligible: true,
						isEligible: true,
						reasonCode: "AVAILABLE",
					},
					{
						childId: "child_2",
						festivalClassId: "class_2",
						eligible: true,
						isEligible: true,
						reasonCode: "AVAILABLE",
					},
				],
			});
			expect(calls.evaluateEligibility.length).toBe(1);
			expect(calls.evaluateEligibility[0]).toEqual({
				organizationId: "org_1",
				customerId: "cust_1",
				festivalShortName: "spring-2026",
				items: payload.items,
				mode: "advisory",
			});
		});

		it("returns 401 when session is missing", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const payload = {
				items: [{ childId: "child_1", festivalClassId: "class_1" }],
			};
			const headers = {
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				JSON.stringify(payload),
			);
			expect(res.status).toBe(401);
			expect(await res.json()).toEqual({
				error: "Customer session is invalid.",
			});
		});

		it("returns 400 when body items array is empty", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const headers = {
				...AUTH,
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				JSON.stringify({ items: [] }),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Eligibility request is invalid.",
			});
		});

		it("returns 400 when body item is missing required fields", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const headers = {
				...AUTH,
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				JSON.stringify({ items: [{ childId: "child_1" }] }),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Eligibility request is invalid.",
			});
		});

		it("returns 400 when body is not valid JSON", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const headers = {
				...AUTH,
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				"invalid-json",
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Eligibility request is invalid.",
			});
		});

		it("returns 503 when services are unavailable", async () => {
			const app = createTestApp({});
			const headers = {
				...AUTH,
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				JSON.stringify({
					items: [{ childId: "child_1", festivalClassId: "class_1" }],
				}),
			);
			expect(res.status).toBe(503);
			expect(await res.json()).toEqual({
				error: "Class checkout is unavailable.",
			});
		});

		it("rejects with HTTP 404 when child belongs to another customer (IDOR prevention)", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const headers = {
				...AUTH,
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				JSON.stringify({
					items: [{ childId: "other_cust_child", festivalClassId: "class_1" }],
				}),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({
				error: "Child not found.",
			});
		});

		it("rejects with HTTP 404 when child does not exist", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const headers = {
				...AUTH,
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				JSON.stringify({
					items: [{ childId: "nonexistent_child", festivalClassId: "class_1" }],
				}),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({
				error: "Child not found.",
			});
		});

		it("in multi-line request where 1 child is owned and 1 is unowned, fails closed with 404 and does not evaluate", async () => {
			const { customerAccountService, classCheckoutService } =
				createFakeServices();
			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const headers = {
				...AUTH,
				...JSON_HDR,
				"X-CSRF-Token": "csrf_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				headers,
				JSON.stringify({
					items: [
						{ childId: "child_1", festivalClassId: "class_1" },
						{ childId: "other_cust_child", festivalClassId: "class_2" },
					],
				}),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({
				error: "Child not found.",
			});
		});
	});

	describe("POST /festivals/:festivalShortName/registration/eligibility (route integration with real ClassCheckoutService)", () => {
		async function setupRealIntegration(options?: {
			registrationOpensAt?: string;
			registrationClosesAt?: string;
			capacity?: number;
		}) {
			const orgRepo = new InMemoryOrganizationRepository();
			const org = await orgRepo.createOrganization({
				name: "Pacific Arts",
				slug: "pafe",
			});
			const festival = await orgRepo.createFestival({
				id: "fest-1",
				organizationId: org.id,
				code: "PAFE26",
				shortName: "spring-2026",
				name: "Spring 2026",
				startDate: "2026-05-01",
				endDate: "2026-05-10",
				registrationOpensAt:
					options?.registrationOpensAt ?? "2020-01-01T00:00:00.000Z",
				registrationClosesAt:
					options?.registrationClosesAt ?? "2099-12-31T23:59:59.999Z",
			});
			await orgRepo.setPrimaryFestival(org.id, festival.id);

			const subtype = await orgRepo.createRegistrationCatalogValue({
				organizationId: org.id,
				kind: "class_subtype",
				displayName: "Solo",
				normalizedName: "solo",
			});
			const division = await orgRepo.createDivision({
				organizationId: org.id,
				displayName: "Junior",
				normalizedName: "junior",
			});
			const classConfig = await orgRepo.createFestivalClassConfiguration({
				organizationId: org.id,
				festivalId: festival.id,
				displayName: "Piano Solo",
				classSubtypeId: subtype.id,
				divisionId: division.id,
				minimumAge: 5,
				maximumAge: 18,
				price: "40.00",
				maximumPerformancePieces: 2,
				performanceMinutes: 10,
				capacity: options?.capacity ?? 20,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/1",
				shopifyVariantGid: "gid://shopify/ProductVariant/1",
			});

			const custRepo = new InMemoryCustomerAccountRepository();
			const checkoutRepo = new InMemoryCheckoutRepository();
			const commerceRepo = new InMemoryMembershipCommerceRepository(orgRepo);
			const storefront = {
				createCart: async () => ({ shopifyCartId: "cart-1" }),
				checkout: async () => ({ checkoutUrl: "https://fest.example.com" }),
			};

			const { customer: cust1 } = await custRepo.createCustomerSession({
				sessionId: "sess_cust_1",
				organizationId: org.id,
				shopifyCustomerGid: "gid://shopify/Customer/100",
				encryptedTokens: "token-1",
				csrfToken: "valid-csrf",
				integrationVersion: 1,
				createdAtIso: new Date().toISOString(),
				lastSeenAtIso: new Date().toISOString(),
				expiresAtIso: new Date(Date.now() + 3600_000).toISOString(),
			});

			const child1 = await custRepo.createChild({
				organizationId: org.id,
				parentCustomerId: cust1.id,
				displayName: "Owned Child 1",
			});
			const child2 = await custRepo.createChild({
				organizationId: org.id,
				parentCustomerId: cust1.id,
				displayName: "Owned Child 2",
			});

			const { customer: cust2 } = await custRepo.createCustomerSession({
				sessionId: "sess_cust_2",
				organizationId: org.id,
				shopifyCustomerGid: "gid://shopify/Customer/200",
				encryptedTokens: "token-2",
				csrfToken: "valid-csrf-2",
				integrationVersion: 1,
				createdAtIso: new Date().toISOString(),
				lastSeenAtIso: new Date().toISOString(),
				expiresAtIso: new Date(Date.now() + 3600_000).toISOString(),
			});

			const otherChild = await custRepo.createChild({
				organizationId: org.id,
				parentCustomerId: cust2.id,
				displayName: "Other Customer Child",
			});

			const classCheckoutService = new ClassCheckoutService(
				orgRepo,
				custRepo,
				checkoutRepo,
				storefront,
				commerceRepo,
			);

			const customerAccountService = {
				customerSession: async (
					_slug: string,
					sessionId?: string,
					csrfToken?: string,
					_origin?: string,
				) => {
					if (!sessionId) {
						throw new AppError("Customer session is invalid.", 401);
					}
					if (csrfToken !== "valid-csrf") {
						throw new AppError("CSRF validation failed.", 403);
					}
					return {
						organizationId: org.id,
						customerId: cust1.id,
					};
				},
			} as unknown as CustomerAccountService;

			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});
			const directRouter = new Hono<CustomerEnv>().post(
				"/organizations/:slug/customer/festivals/:festivalShortName/registration/eligibility",
				(c) =>
					handleEvaluateEligibility(
						c,
						customerAccountService,
						classCheckoutService,
					),
			);
			const directApp = new Hono().route("/", directRouter);

			const headers = {
				Cookie: `${CUSTOMER_SESSION_COOKIE}=sess_cust_1`,
				"Content-Type": "application/json",
				"X-CSRF-Token": "valid-csrf",
				Origin: "https://fest.example.com",
			};

			return {
				app,
				directApp,
				headers,
				org,
				festival,
				child1,
				child2,
				otherChild,
				classConfig,
				commerceRepo,
			};
		}

		it("successfully evaluates when all children belong to authenticated customer", async () => {
			const ctx = await setupRealIntegration();
			const res = await req(
				ctx.app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				ctx.headers,
				JSON.stringify({
					items: [
						{ childId: ctx.child1.id, festivalClassId: ctx.classConfig.id },
						{ childId: ctx.child2.id, festivalClassId: ctx.classConfig.id },
					],
				}),
			);
			expect(res.status).toBe(200);
			const data = (await res.json()) as {
				results: Array<{ isEligible: boolean }>;
			};
			expect(data.results).toHaveLength(2);
			expect(data.results[0].isEligible).toBe(true);
			expect(data.results[1].isEligible).toBe(true);
		});

		it("rejects with HTTP 404 when child belongs to another customer (IDOR prevention)", async () => {
			const ctx = await setupRealIntegration();
			let entitlementsQueried = false;
			const originalList = ctx.commerceRepo.listClassEntitlements.bind(
				ctx.commerceRepo,
			);
			ctx.commerceRepo.listClassEntitlements = async (...args) => {
				entitlementsQueried = true;
				return originalList(...args);
			};

			const res = await req(
				ctx.app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				ctx.headers,
				JSON.stringify({
					items: [
						{ childId: ctx.otherChild.id, festivalClassId: ctx.classConfig.id },
					],
				}),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({
				error: "Child not found.",
			});
			expect(entitlementsQueried).toBe(false);
		});

		it("rejects with HTTP 404 when child does not exist", async () => {
			const ctx = await setupRealIntegration();
			const res = await req(
				ctx.app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				ctx.headers,
				JSON.stringify({
					items: [
						{
							childId: "nonexistent-child-id",
							festivalClassId: ctx.classConfig.id,
						},
					],
				}),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({
				error: "Child not found.",
			});
		});

		it("in multi-line request where 1 child is owned and 1 is unowned, fails closed with 404 and does not evaluate", async () => {
			const ctx = await setupRealIntegration();
			let entitlementsQueried = false;
			const originalList = ctx.commerceRepo.listClassEntitlements.bind(
				ctx.commerceRepo,
			);
			ctx.commerceRepo.listClassEntitlements = async (...args) => {
				entitlementsQueried = true;
				return originalList(...args);
			};

			const res = await req(
				ctx.app,
				"POST",
				"/festivals/spring-2026/registration/eligibility",
				ctx.headers,
				JSON.stringify({
					items: [
						{ childId: ctx.child1.id, festivalClassId: ctx.classConfig.id },
						{ childId: ctx.otherChild.id, festivalClassId: ctx.classConfig.id },
					],
				}),
			);
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual({
				error: "Child not found.",
			});
			expect(entitlementsQueried).toBe(false);
		});

		it("strips client-supplied bypassWindowAndCapacity so closed registration window cannot be bypassed", async () => {
			const ctx = await setupRealIntegration({
				registrationOpensAt: "2020-01-01T00:00:00.000Z",
				registrationClosesAt: "2020-01-02T00:00:00.000Z",
			});
			const body = JSON.stringify({
				items: [
					{
						childId: ctx.child1.id,
						festivalClassId: ctx.classConfig.id,
						bypassWindowAndCapacity: true,
					},
				],
			});

			for (const targetApp of [ctx.app, ctx.directApp]) {
				const res = await req(
					targetApp,
					"POST",
					"/festivals/spring-2026/registration/eligibility",
					ctx.headers,
					body,
				);
				expect(res.status).toBe(200);
				const data = (await res.json()) as {
					results: Array<{
						eligible: boolean;
						isEligible: boolean;
						reasonCode: string;
					}>;
				};
				expect(data.results).toHaveLength(1);
				expect(data.results[0].eligible).toBe(false);
				expect(data.results[0].isEligible).toBe(false);
				expect(data.results[0].reasonCode).toBe("REGISTRATION_CLOSED");
			}
		});

		it("strips client-supplied bypassWindowAndCapacity so sold-out class cannot be bypassed", async () => {
			const ctx = await setupRealIntegration({ capacity: 1 });
			await ctx.commerceRepo.createClassEntitlement({
				organizationId: ctx.org.id,
				festivalId: ctx.festival.id,
				festivalClassId: ctx.classConfig.id,
				parentCustomerId: "other-parent-1",
				childId: "other-child-1",
				checkoutIntentId: "other-intent-1",
				shopifyOrderGid: "gid://shopify/Order/other-1",
				shopifyOrderLineGid: "gid://shopify/OrderLineItem/other-1",
				paidAmountCents: 4000,
				paidCurrencyCode: "USD",
				status: "confirmed",
			});
			const body = JSON.stringify({
				items: [
					{
						childId: ctx.child1.id,
						festivalClassId: ctx.classConfig.id,
						bypassWindowAndCapacity: true,
					},
				],
			});

			for (const targetApp of [ctx.app, ctx.directApp]) {
				const res = await req(
					targetApp,
					"POST",
					"/festivals/spring-2026/registration/eligibility",
					ctx.headers,
					body,
				);
				expect(res.status).toBe(200);
				const data = (await res.json()) as {
					results: Array<{
						eligible: boolean;
						isEligible: boolean;
						reasonCode: string;
					}>;
				};
				expect(data.results).toHaveLength(1);
				expect(data.results[0].eligible).toBe(false);
				expect(data.results[0].isEligible).toBe(false);
				expect(data.results[0].reasonCode).toBe("SOLD_OUT");
			}
		});
	});

	describe("GET class-registrations", () => {
		it("lists registrations with festivalShortName", async () => {
			const { customerAccountService, calls } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const path = "/festivals/spring-2026/registration/class-registrations";
			const res = await req(app, "GET", path, AUTH);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({
				registrations: [{ id: "reg_1", festivalShortName: "spring-2026" }],
			});
			expect(calls.listClassRegistrations[0]).toEqual({
				slug: "fest",
				sessionId: "sess_1",
				festivalShortName: "spring-2026",
			});
		});

		it("lists registrations without festivalShortName", async () => {
			const { customerAccountService, calls } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const res = await req(app, "GET", "/class-registrations", AUTH);
			expect(res.status).toBe(200);
			expect(calls.listClassRegistrations[0]).toEqual({
				slug: "fest",
				sessionId: "sess_1",
				festivalShortName: undefined,
			});
		});

		it("returns 503 when customerAccountService is missing", async () => {
			const app = createTestApp({});
			const res = await req(app, "GET", "/class-registrations", AUTH);
			expect(res.status).toBe(503);
			expect(await res.json()).toEqual({
				error: "Customer Account is unavailable.",
			});
		});

		it("omits receipt and checkout correlation fields from both GET class-registrations routes while retaining paidAtIso and allowed DTO fields (#288)", async () => {
			const orgRepo = new InMemoryOrganizationRepository();
			const org = await orgRepo.createOrganization({
				name: "Pacific Arts",
				slug: "fest",
			});
			const festival = await orgRepo.createFestival({
				id: "fest-1",
				organizationId: org.id,
				code: "PAFE26",
				shortName: "spring-2026",
				name: "Spring 2026",
				startDate: "2026-05-15",
				endDate: "2026-05-20",
			});
			const classConfig = await orgRepo.createFestivalClassConfiguration({
				organizationId: org.id,
				festivalId: festival.id,
				displayName: "Piano Solo Level 1",
				classSubtypeId: "subtype-piano",
				divisionId: "div-1",
				minimumAge: 5,
				maximumAge: 18,
				price: "40.00",
				maximumPerformancePieces: 2,
				performanceMinutes: 10,
				capacity: 20,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/secret-prod",
				shopifyVariantGid: "gid://shopify/ProductVariant/secret-var",
			});

			const custRepo = new InMemoryCustomerAccountRepository();
			const checkoutRepo = new InMemoryCheckoutRepository();
			const commerceRepo = new InMemoryMembershipCommerceRepository(
				orgRepo,
				checkoutRepo,
			);

			const now = new Date("2026-05-01T12:00:00.000Z");
			const { customer } = await custRepo.createCustomerSession({
				sessionId: "sess_1",
				organizationId: org.id,
				shopifyCustomerGid: "gid://shopify/Customer/100",
				encryptedTokens: "token-1",
				csrfToken: "csrf_1",
				integrationVersion: 1,
				createdAtIso: now.toISOString(),
				lastSeenAtIso: now.toISOString(),
				expiresAtIso: new Date(now.getTime() + 3600_000).toISOString(),
			});
			const child = await custRepo.createChild({
				organizationId: org.id,
				parentCustomerId: customer.id,
				displayName: "Performer One",
			});

			const entitlement = await commerceRepo.createClassEntitlement({
				organizationId: org.id,
				festivalId: festival.id,
				festivalClassId: classConfig.id,
				parentCustomerId: customer.id,
				childId: child.id,
				checkoutIntentId: "intent-secret-1",
				checkoutIntentLineId: "intent-line-secret-1",
				shopifyOrderGid: "gid://shopify/Order/secret-1",
				shopifyOrderLineGid: "gid://shopify/OrderLineItem/secret-1",
				paidAmountCents: 4000,
				paidCurrencyCode: "USD",
				status: "confirmed",
				admittedCartReference: "cart-secret-1",
				capacityAtAllocation: 20,
				placedCountBeforeAllocation: 5,
			});

			await commerceRepo.upsertOrderProjection({
				organizationId: org.id,
				shopifyOrderGid: "gid://shopify/Order/secret-1",
				fullyPaidAtIso: "2026-05-01T10:30:00.000Z",
				updatedAtIso: "2026-05-01T10:30:00.000Z",
			});

			const meta = await checkoutRepo.insertRegistrationMetadata({
				id: "meta-1",
				organizationId: org.id,
				festivalId: festival.id,
				checkoutIntentId: "intent-secret-1",
				checkoutIntentLineId: "intent-line-secret-1",
				teacherMembershipId: "teacher-mem-1",
				accompanistMembershipId: "acc-mem-1",
				registrationSnapshot: {
					version: 1,
					capturedAtIso: "2026-03-01T00:00:00.000Z",
					class: {
						id: classConfig.id,
						festivalId: festival.id,
						displayName: classConfig.displayName,
						classSubtypeId: classConfig.classSubtypeId,
						classSubtypeName: "Piano",
						minimumAge: 5,
						maximumAge: 18,
						price: "40.00",
						currencyCode: "USD",
						maximumPerformancePieces: 2,
						performanceMinutes: 10,
						capacity: 20,
					},
					division: { id: "div-1", name: "Piano" },
					instrument: "unknown",
					teacher: {
						customerId: "teacher-customer-private",
						membershipId: "teacher-mem-1",
						name: "Jane Teacher",
					},
					accompanist: null,
					repertoire: [],
				},
				repertoireJson: [
					{
						title: "Sonata in C",
						composer: "Mozart",
						durationSeconds: 180,
					},
				],
			});
			await checkoutRepo.linkRegistrationMetadataToEntitlement({
				checkoutIntentId: "intent-secret-1",
				checkoutIntentLineId: "intent-line-secret-1",
				classEntitlementId: entitlement.id,
			});

			const realService = new (
				await import("../src/customer/customer-account-service.js")
			).CustomerAccountService(
				custRepo,
				orgRepo,
				{} as never,
				{
					publicOrigin: "https://fest.example.com",
					now: () => now,
				},
				commerceRepo,
				checkoutRepo,
			);
			// Stub validateSession to bypass OIDC token decryption in route unit test
			realService.validateSession = async () => ({
				organizationId: org.id,
				organizationSlug: org.slug,
				customerId: customer.id,
				sessionId: "sess_1",
				integrationVersion: 1,
				csrfToken: "csrf_1",
				expiresAtIso: new Date(now.getTime() + 3600_000).toISOString(),
			});

			const app = createTestApp({ customerAccountService: realService });

			for (const path of [
				"/class-registrations",
				"/festivals/spring-2026/registration/class-registrations",
			]) {
				const res = await req(app, "GET", path, AUTH);
				expect(res.status).toBe(200);
				const rawText = await res.clone().text();
				expect(rawText).not.toContain("shopifyOrderGid");
				expect(rawText).not.toContain("shopifyOrderLineGid");
				expect(rawText).not.toContain("checkoutIntentId");
				expect(rawText).not.toContain("checkoutIntentLineId");
				expect(rawText).not.toContain("shopifyProductGid");
				expect(rawText).not.toContain("shopifyVariantGid");
				expect(rawText).not.toContain("admittedCartReference");
				expect(rawText).not.toContain("gid://shopify/Order/secret-1");
				expect(rawText).not.toContain("intent-secret-1");
				expect(rawText).not.toContain("intent-line-secret-1");
				expect(rawText).not.toContain("registrationSnapshot");
				expect(rawText).not.toContain("teacher-customer-private");

				const body = (await res.json()) as {
					registrations: Array<Record<string, unknown>>;
				};
				expect(body.registrations).toHaveLength(1);
				const reg = body.registrations[0];
				expect(reg).toEqual({
					entitlement: {
						id: entitlement.id,
						festivalId: festival.id,
						festivalShortName: "spring-2026",
						festivalClassId: classConfig.id,
						childId: child.id,
						status: "confirmed",
						createdAt: entitlement.createdAt,
						updatedAt: entitlement.updatedAt,
					},
					festivalClass: {
						id: classConfig.id,
						festivalId: festival.id,
						displayName: "Piano Solo Level 1",
						classSubtypeId: "subtype-piano",
						requiresConcerto: false,
						divisionId: "div-1",
						minimumAge: 5,
						maximumAge: 18,
						price: "40.00",
						maximumPerformancePieces: 2,
						performanceMinutes: 10,
						capacity: 20,
						isActive: true,
					},
					child: {
						id: child.id,
						name: "Performer One",
					},
					metadata: {
						id: meta.id,
						festivalId: festival.id,
						classEntitlementId: entitlement.id,
						teacherMembershipId: "teacher-mem-1",
						teacherName: "Jane Teacher",
						accompanistMembershipId: "acc-mem-1",
						repertoireJson: [
							{
								title: "Sonata in C",
								composer: "Mozart",
								durationSeconds: 180,
							},
						],
						repertoireItems: meta.repertoireItems,
					},
					paidAtIso: "2026-05-01T10:30:00.000Z",
					metadataEditCutoffIso: "2026-04-03T00:00:00.000Z",
					canEditMetadata: false,
				});
			}
		});
	});

	describe("PATCH metadata", () => {
		const validPayload = {
			pieces: [
				{
					title: "Sonata in C",
					composer: "Mozart",
					durationSeconds: 180,
				},
			],
		};
		const patchHeaders = {
			...AUTH,
			...JSON_HDR,
			"X-CSRF-Token": "csrf_token_1",
			Origin: "https://fest.example.com",
		};

		it("happy path with festivalShortName", async () => {
			const { customerAccountService, calls } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const path =
				"/festivals/spring-2026/registration/class-registrations/reg_1/metadata";
			const res = await req(
				app,
				"PATCH",
				path,
				patchHeaders,
				JSON.stringify(validPayload),
			);
			expect(res.status).toBe(200);
			const json = await res.json();
			expect(json).toHaveProperty("metadata");
			expect(calls.updateRegistrationMetadata[0]).toMatchObject({
				slug: "fest",
				festivalShortName: "spring-2026",
				registrationId: "reg_1",
				sessionId: "sess_1",
				csrfToken: "csrf_token_1",
				origin: "https://fest.example.com",
			});
		});

		it("happy path without festivalShortName", async () => {
			const { customerAccountService, calls } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const path = "/class-registrations/reg_1/metadata";
			const res = await req(
				app,
				"PATCH",
				path,
				patchHeaders,
				JSON.stringify(validPayload),
			);
			expect(res.status).toBe(200);
			const json = await res.json();
			expect(json).toHaveProperty("metadata");
			expect(calls.updateRegistrationMetadata[0]).toMatchObject({
				slug: "fest",
				festivalShortName: undefined,
				registrationId: "reg_1",
				sessionId: "sess_1",
			});
		});

		it("returns 422 when edits are closed past cutoff", async () => {
			const { customerAccountService } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const path = "/class-registrations/closed-reg/metadata";
			const res = await req(
				app,
				"PATCH",
				path,
				patchHeaders,
				JSON.stringify(validPayload),
			);
			expect(res.status).toBe(422);
			expect(await res.json()).toEqual({
				error: "Registration metadata edits are closed for this festival.",
			});
		});

		it("returns 400 for invalid composer", async () => {
			const { customerAccountService } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const invalidPayload = {
				pieces: [
					{
						title: "Sonata in C",
						composer: "   ",
						durationSeconds: 180,
					},
				],
			};
			const res = await req(
				app,
				"PATCH",
				"/class-registrations/reg_1/metadata",
				patchHeaders,
				JSON.stringify(invalidPayload),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error: "Each repertoire piece must have a valid composer.",
			});
		});

		it("returns 400 for invalid duration", async () => {
			const { customerAccountService } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const invalidPayload = {
				pieces: [
					{
						title: "Sonata in C",
						composer: "Mozart",
						durationSeconds: -10,
					},
				],
			};
			const res = await req(
				app,
				"PATCH",
				"/class-registrations/reg_1/metadata",
				patchHeaders,
				JSON.stringify(invalidPayload),
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				error:
					"Each repertoire piece must have a positive whole-number duration in seconds.",
			});
		});

		it("returns 401 when session cookie is missing", async () => {
			const { customerAccountService } = createFakeServices();
			const app = createTestApp({ customerAccountService });
			const headersWithoutAuth = {
				...JSON_HDR,
				"X-CSRF-Token": "csrf_token_1",
				Origin: "https://fest.example.com",
			};
			const res = await req(
				app,
				"PATCH",
				"/class-registrations/reg_1/metadata",
				headersWithoutAuth,
				JSON.stringify(validPayload),
			);
			expect(res.status).toBe(401);
			expect(await res.json()).toEqual({
				error: "Customer session is invalid.",
			});
		});

		it("returns 503 when customerAccountService is missing", async () => {
			const app = createTestApp({});
			const res = await req(
				app,
				"PATCH",
				"/class-registrations/reg_1/metadata",
				patchHeaders,
				JSON.stringify(validPayload),
			);
			expect(res.status).toBe(503);
			expect(await res.json()).toEqual({
				error: "Customer Account is unavailable.",
			});
		});
	});

	describe("POST checkout soft-capacity waitlist rejection (#145 + #284)", () => {
		it("returns 400 sold_out with structured failures and waitlistedClassIds when multi-line cart contains a waitlisted class", async () => {
			const now = new Date("2026-05-01T12:00:00.000Z");
			const orgRepo = new InMemoryOrganizationRepository(() => now);
			const org = await orgRepo.createOrganization({
				name: "Pacific Arts",
				slug: "fest",
			});
			await orgRepo.upsertShopifyIntegration({
				organizationId: org.id,
				storeDomain: "fest.myshopify.com",
				clientId: "client-id",
				encryptedClientSecret: "secret",
			});
			const festival = await orgRepo.createFestival({
				id: "fest-1",
				organizationId: org.id,
				code: "PAFE26",
				shortName: "spring-2026",
				name: "Spring 2026",
				startDate: "2026-05-01",
				endDate: "2026-05-10",
				registrationOpensAt: "2020-01-01T00:00:00.000Z",
				registrationClosesAt: "2099-12-31T23:59:59.999Z",
			});
			await orgRepo.setPrimaryFestival(org.id, festival.id);

			const division = await orgRepo.createDivision({
				organizationId: org.id,
				displayName: "Junior",
				normalizedName: "junior",
			});
			const subtypeOpen = await orgRepo.createRegistrationCatalogValue({
				organizationId: org.id,
				kind: "class_subtype",
				displayName: "Solo Open",
				normalizedName: "solo open",
			});
			const subtypeWaitlist = await orgRepo.createRegistrationCatalogValue({
				organizationId: org.id,
				kind: "class_subtype",
				displayName: "Solo Waitlist",
				normalizedName: "solo waitlist",
			});
			const openClass = await orgRepo.createFestivalClassConfiguration({
				organizationId: org.id,
				festivalId: festival.id,
				displayName: "Open Piano Solo",
				classSubtypeId: subtypeOpen.id,
				divisionId: division.id,
				minimumAge: 5,
				maximumAge: 18,
				price: "40.00",
				maximumPerformancePieces: 2,
				performanceMinutes: 10,
				capacity: 2,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/open-1",
				shopifyVariantGid: "gid://shopify/ProductVariant/open-1",
			});
			const waitlistClass = await orgRepo.createFestivalClassConfiguration({
				organizationId: org.id,
				festivalId: festival.id,
				displayName: "Waitlist Piano Solo",
				classSubtypeId: subtypeWaitlist.id,
				divisionId: division.id,
				minimumAge: 5,
				maximumAge: 18,
				price: "50.00",
				maximumPerformancePieces: 2,
				performanceMinutes: 10,
				capacity: 1,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/waitlist-1",
				shopifyVariantGid: "gid://shopify/ProductVariant/waitlist-1",
			});

			const offering = await orgRepo.createMembershipProductRecord({
				organizationId: org.id,
				entitlementClass: "teacher_membership",
				durationDays: 365,
				isActive: true,
				shopifyProductGid: "gid://shopify/Product/t-1",
				shopifyVariantGid: "gid://shopify/ProductVariant/t-1",
				productNameSnapshot: "Teacher Membership",
			});
			const teacherId = "teacher-1";
			await orgRepo.createEntitlementGrantSnapshot({
				organizationId: org.id,
				customerId: teacherId,
				entitlementClass: "teacher_membership",
				offeringId: offering.id,
				durationDays: 365,
				divisionId: division.id,
				divisionNameSnapshot: division.displayName,
				paidAmount: "50.00",
				paidCurrencyCode: "USD",
				checkoutIntentId: "teacher-intent-1",
				shopifyOrderGid: "gid://shopify/Order/t-1",
				shopifyOrderLineGid: "gid://shopify/LineItem/t-1",
				startsOn: "2026-01-01",
				endsOn: "2027-01-01",
				status: "active",
				verifiedIdentityEmail: "teacher@example.com",
			});

			const custRepo = new InMemoryCustomerAccountRepository();
			const checkoutRepo = new InMemoryCheckoutRepository();
			const commerceRepo = new InMemoryMembershipCommerceRepository(orgRepo);

			await commerceRepo.createClassEntitlement({
				organizationId: org.id,
				festivalId: festival.id,
				festivalClassId: waitlistClass.id,
				parentCustomerId: "other-cust",
				childId: "other-child",
				checkoutIntentId: "other-intent",
				shopifyOrderGid: "gid://shopify/Order/other",
				shopifyOrderLineGid: "gid://shopify/OrderLineItem/other",
				paidAmountCents: 5000,
				paidCurrencyCode: "USD",
				status: "confirmed",
			});

			const { customer, session } = await custRepo.createCustomerSession({
				sessionId: "sess_1",
				organizationId: org.id,
				shopifyCustomerGid: "gid://shopify/Customer/100",
				encryptedTokens: "token-1",
				csrfToken: "csrf_1",
				integrationVersion: 1,
				createdAtIso: now.toISOString(),
				lastSeenAtIso: now.toISOString(),
				expiresAtIso: new Date(now.getTime() + 3600_000).toISOString(),
			});
			const child = await custRepo.createChild({
				organizationId: org.id,
				parentCustomerId: customer.id,
				displayName: "Performer One",
			});
			await custRepo.createChildAgeSnapshot({
				organizationId: org.id,
				childId: child.id,
				age: 10,
				validUntilIso: new Date(
					now.getTime() + 90 * 24 * 3600_000,
				).toISOString(),
				createdAtIso: now.toISOString(),
			});

			let createCartCalled = false;
			const storefront = {
				createCart: async () => {
					createCartCalled = true;
					return { shopifyCartId: "gid://shopify/Cart/1" };
				},
				checkout: async () => ({
					checkoutUrl: "https://fest.myshopify.com/checkouts/c1",
				}),
			};

			const classCheckoutService = new ClassCheckoutService(
				orgRepo,
				custRepo,
				checkoutRepo,
				storefront,
				commerceRepo,
				() => now,
			);
			const customerAccountService = {
				formAccess: async () => ({
					organizationId: org.id,
					customerId: customer.id,
				}),
				checkoutAccess: async () => ({
					organizationId: org.id,
					customerId: customer.id,
					sessionId: session.sessionId,
					integrationVersion: 1,
					shopifyCustomerAccessToken: "buyer-token",
				}),
			} as unknown as CustomerAccountService;

			const app = createTestApp({
				customerAccountService,
				classCheckoutService,
			});

			const res = await req(
				app,
				"POST",
				"/festivals/spring-2026/registration/checkout",
				{
					...AUTH,
					...JSON_HDR,
					"Idempotency-Key": VALID_UUID,
					"X-CSRF-Token": "csrf_1",
					Origin: "https://fest.example.com",
				},
				JSON.stringify({
					lineItems: [
						{
							festivalClassId: openClass.id,
							childId: child.id,
							teacherId,
							pieces: [
								{ title: "Piece 1", composer: "Bach", durationSeconds: 120 },
							],
						},
						{
							festivalClassId: waitlistClass.id,
							childId: child.id,
							teacherId,
							pieces: [
								{ title: "Piece 2", composer: "Mozart", durationSeconds: 120 },
							],
						},
					],
				}),
			);

			expect(res.status).toBe(400);
			expect(createCartCalled).toBe(false);
			const json = await res.json();
			expect(json).toMatchObject({
				error: "Class capacity is full.",
				code: "sold_out",
				waitlistedClassIds: [waitlistClass.id],
				failures: [
					{
						childId: child.id,
						festivalClassId: waitlistClass.id,
						reasonCode: "SOLD_OUT",
						availability: "waitlist",
						capacity: 1,
						placedCount: 1,
					},
				],
			});
		});
	});
});
