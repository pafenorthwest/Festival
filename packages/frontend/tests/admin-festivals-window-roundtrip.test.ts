import { afterEach, describe, expect, it, mock } from "bun:test";
import { existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as babel from "@babel/core";
import {
	type FestivalSummary,
	isFestivalRegistrationOpen,
	type OrganizationRecord,
	validateFestivalRegistrationWindow,
} from "@festival/common";
import solidPreset from "babel-preset-solid";
import { createSignal } from "solid-js";
import { createRenderer } from "solid-js/universal";
import TypeScript from "typescript";
import type { FestivalAppController } from "../src/app/useFestivalAppController.js";
import type { FestivalRegistrationWindowEditorProps } from "../src/components/FestivalRegistrationWindowEditor.js";
import { toRegistrationWindowInputValue } from "../src/pages/adminFestivalsHelpers.js";

interface DNode {
	tag: string;
	text: string;
	props: Record<string, unknown>;
	kids: DNode[];
	parent?: DNode;
}

const mkNode = (tag: string, text = ""): DNode => ({
	tag: tag.toLowerCase(),
	text,
	props: {},
	kids: [],
});
const elKids = (n: DNode) => n.kids.filter((c) => c.tag !== "#text");
const allEls = (n: DNode): DNode[] =>
	elKids(n).flatMap((c) => [c, ...allEls(c)]);
const textOf = (n: DNode): string =>
	n.tag === "#text" ? n.text : n.kids.map(textOf).join("");

function detach(n: DNode): void {
	const idx = n.parent?.kids.indexOf(n) ?? -1;
	if (idx >= 0) n.parent?.kids.splice(idx, 1);
	n.parent = undefined;
}

const solidDom = createRenderer<DNode>({
	createElement: (t) => mkNode(t),
	createTextNode: (v) => mkNode("#text", String(v)),
	isTextNode: (n) => n.tag === "#text",
	replaceText: (n, v) => {
		n.text = String(v);
	},
	insertNode: (p, n, anchor) => {
		detach(n);
		n.parent = p;
		const idx = anchor ? p.kids.indexOf(anchor) : -1;
		p.kids.splice(idx < 0 ? p.kids.length : idx, 0, n);
	},
	removeNode: (_p, n) => detach(n),
	setProperty: (n, k, v) => {
		n.props[k === "className" ? "class" : k] = v;
	},
	getParentNode: (n) => n.parent,
	getFirstChild: (n) => n.kids[0],
	getNextSibling: (n) =>
		n.parent ? n.parent.kids[n.parent.kids.indexOf(n) + 1] : undefined,
});

const SRC_DIR = fileURLToPath(new URL("../src/", import.meta.url));
const EXTS = [".tsx", ".ts", "/index.tsx", "/index.ts"];
const resolveSrc = (dir: string, spec: string): string | undefined => {
	if (!spec.startsWith(".")) return undefined;
	const stem = resolve(dir, spec.replace(/\.[jt]sx?$/, ""));
	const hit = EXTS.map((s) => `${stem}${s}`).find(existsSync);
	return (
		hit && `@festival-win-dom/${relative(SRC_DIR, hit).replaceAll("\\", "/")}`
	);
};

type Imp = { node: { source?: { value: string } | null } };
const rewriteRel = (dir: string) => ({
	visitor: {
		"ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration"(p: Imp) {
			const source = p.node.source;
			if (!source) return;
			if (source.value === "solid-js/store") {
				source.value = "solid-js/store/dist/store.js";
			} else {
				source.value = resolveSrc(dir, source.value) ?? source.value;
			}
		},
	},
});

const SOLID_PRESETS = [
	[solidPreset, { generate: "universal", moduleName: "festival-win-test-dom" }],
];

async function loadSolidDom({ path }: { path: string }) {
	const ts = TypeScript.transpileModule(await Bun.file(path).text(), {
		fileName: path,
		compilerOptions: {
			jsx: TypeScript.JsxEmit.Preserve,
			module: TypeScript.ModuleKind.ESNext,
			target: TypeScript.ScriptTarget.ES2022,
		},
	});
	const presets = path.endsWith(".tsx") ? SOLID_PRESETS : [];
	const cfg = { filename: path, presets, plugins: [rewriteRel(dirname(path))] };
	return {
		contents: babel.transformSync(ts.outputText, cfg)?.code ?? "",
		loader: "js" as const,
	};
}

mock.module("festival-win-test-dom", () => solidDom);
Bun.plugin({
	name: "festival-win-universal-tsx",
	setup(b) {
		b.onResolve({ filter: /^@festival-win-dom\// }, ({ path }) => ({
			path: resolve(SRC_DIR, path.slice(18)),
			namespace: "festival-win-dom",
		}));
		b.onLoad({ filter: /.*/, namespace: "festival-win-dom" }, loadSolidDom);
	},
});

const { FestivalRegistrationWindowEditor: RenderedWindowEditor } =
	(await import(
		"@festival-win-dom/components/FestivalRegistrationWindowEditor.tsx"
	)) as {
		FestivalRegistrationWindowEditor: (
			props: FestivalRegistrationWindowEditorProps,
		) => DNode;
	};
const { AdminFestivalsPage: RenderedAdminFestivalsPage } = (await import(
	"@festival-win-dom/pages/AdminFestivalsPage.tsx"
)) as {
	AdminFestivalsPage: (props: { app: FestivalAppController }) => DNode;
};
const { FestivalShellProvider } = (await import(
	"@festival-win-dom/app/FestivalShellContext.tsx"
)) as {
	FestivalShellProvider: (props: {
		value: FestivalAppController;
		children: () => DNode;
	}) => DNode;
};
const { CatalogRepertoireProvider } = (await import(
	"@festival-win-dom/domains/catalog/CatalogRepertoireContext.tsx"
)) as {
	CatalogRepertoireProvider: (props: { children: () => DNode }) => DNode;
};
const { createFestivalDataLoaders } = (await import(
	"@festival-win-dom/app/createFestivalDataLoaders.ts"
)) as {
	createFestivalDataLoaders: (state: unknown) => {
		loadOrganization: (slug: string) => Promise<void>;
	};
};

const flushUi = () => new Promise<void>((r) => setTimeout(r, 25));
const originalFetch = globalThis.fetch;
const originalTz = process.env.TZ;

function clickButton(root: DNode, labelMatch: string) {
	const btn = allEls(root).find(
		(el) => el.tag === "button" && textOf(el).includes(labelMatch),
	);
	if (!btn) {
		throw new Error(`Button not found: ${labelMatch}`);
	}
	const onClick = btn.props.onClick as (() => void) | undefined;
	onClick?.();
}

function setInputByLabel(root: DNode, labelText: string, value: string) {
	const label = allEls(root).find(
		(el) => el.tag === "label" && textOf(el).includes(labelText),
	);
	const input = label ? allEls(label).find((el) => el.tag === "input") : null;
	if (!input) {
		throw new Error(`Input not found for label: ${labelText}`);
	}
	const onInput = input.props.onInput as
		| ((event: { currentTarget: { value: string } }) => void)
		| undefined;
	onInput?.({ currentTarget: { value } });
}

function getInputValueByLabel(root: DNode, labelText: string): string {
	const label = allEls(root).find(
		(el) => el.tag === "label" && textOf(el).includes(labelText),
	);
	const input = label ? allEls(label).find((el) => el.tag === "input") : null;
	if (!input) {
		throw new Error(`Input not found for label: ${labelText}`);
	}
	return String(input.props.value ?? "");
}

function makeFestival(
	overrides: Partial<FestivalSummary> = {},
): FestivalSummary {
	return {
		id: "fest-spring-27",
		code: "SPRING",
		shortName: "spring-27",
		isPrimary: true,
		name: "PAFE Spring Festival 2027",
		startDate: "2027-03-30",
		endDate: "2027-04-03",
		registrationOpensAt: null,
		registrationClosesAt: null,
		createdAtIso: "2026-11-01T00:00:00.000Z",
		...overrides,
	};
}

function makeOrg(timezone = "America/Los_Angeles"): OrganizationRecord {
	return {
		id: "org-pafe",
		name: "PAFE",
		slug: "pafe",
		timezone,
		defaultCurrencyCode: "USD",
		createdAtIso: "2026-10-01T00:00:00.000Z",
	};
}

function createHarnessApp(initialOrg: OrganizationRecord | null) {
	const [organization, setOrganization] =
		createSignal<OrganizationRecord | null>(initialOrg);
	const [isOrganizationLoading, setIsOrganizationLoading] = createSignal(false);
	const [organizationError, setOrganizationError] = createSignal("");
	const [session, setSession] = createSignal({ authenticated: true });
	const [isBusy, setIsBusy] = createSignal(false);
	const [statusMessage, setStatusMessage] = createSignal("");
	const [errorMessage, setErrorMessage] = createSignal("");

	const app = {
		route: () => ({ kind: "org-admin-festivals" as const, slug: "pafe" }),
		firebaseUser: () => ({
			uid: "admin-1",
			getIdToken: async () => "token-1",
		}),
		isAdminMember: () => true,
		sessionMembership: () => ({
			organizationId: "org-pafe",
			organizationName: "PAFE",
			organizationSlug: "pafe",
			role: "Admin" as const,
			showWelcome: false,
		}),
		session,
		setSession,
		organization,
		setOrganization,
		isOrganizationLoading,
		setIsOrganizationLoading,
		organizationError,
		setOrganizationError,
		isBusy,
		setIsBusy,
		statusMessage,
		setStatusMessage,
		errorMessage,
		setErrorMessage,
		clearMessages: () => {
			setStatusMessage("");
			setErrorMessage("");
		},
		navigate: () => {},
	} as unknown as FestivalAppController & {
		setOrganization: typeof setOrganization;
		setIsOrganizationLoading: typeof setIsOrganizationLoading;
		setOrganizationError: typeof setOrganizationError;
	};
	const loaders = createFestivalDataLoaders(app);
	(app as unknown as Record<string, unknown>).loadOrganization =
		loaders.loadOrganization;

	return app;
}

afterEach(() => {
	globalThis.fetch = originalFetch;
	if (originalTz === undefined) {
		delete process.env.TZ;
	} else {
		process.env.TZ = originalTz;
	}
});

describe("Issue #458: Pacific registration window save and reload across non-UTC browser TZ", () => {
	it("preserves offset-less seconds and normalizes offset timestamps under America/New_York runtime TZ", () => {
		process.env.TZ = "America/New_York";
		expect(
			toRegistrationWindowInputValue(
				"2027-01-12T12:00:00",
				"America/Los_Angeles",
			),
		).toBe("2027-01-12T12:00");
		expect(
			toRegistrationWindowInputValue(
				"2027-01-12 20:00:00+00",
				"America/Los_Angeles",
			),
		).toBe("2027-01-12T12:00");
		expect(
			toRegistrationWindowInputValue(
				"2027-02-17T07:59:00.000Z",
				"America/Los_Angeles",
			),
		).toBe("2027-02-16T23:59");
	});

	it("does not display UTC times or allow editing in UTC before organization timezone finishes hydrating", async () => {
		process.env.TZ = "America/New_York";
		const persisted = makeFestival({
			registrationOpensAt: "2027-01-12T20:00:00.000Z",
			registrationClosesAt: "2027-02-17T07:59:00.000Z",
		});

		globalThis.fetch = ((input: string | URL | Request) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (url.endsWith("/admin/festivals")) {
				return Promise.resolve(
					new Response(JSON.stringify({ festivals: [persisted] }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					}),
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify({ classSubtypes: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}) as typeof fetch;

		const app = createHarnessApp(null);
		app.setIsOrganizationLoading(true);

		const root = mkNode("div");
		const dispose = solidDom.render(
			() =>
				FestivalShellProvider({
					value: app,
					children: () =>
						CatalogRepertoireProvider({
							children: () => RenderedAdminFestivalsPage({ app }),
						}),
				}),
			root,
		);

		try {
			await flushUi();
			const windowTextBeforeOrg = textOf(
				allEls(root).find((el) =>
					String(el.props.class ?? "").includes("festival-registration-window"),
				) ?? mkNode("span"),
			);
			expect(windowTextBeforeOrg).not.toContain("2027-01-12 20:00");
			expect(windowTextBeforeOrg).not.toContain("2027-02-17 07:59");

			const editButtonBeforeOrg = allEls(root).find(
				(el) =>
					el.tag === "button" && textOf(el).includes("Registration window"),
			);
			expect(editButtonBeforeOrg?.props.disabled).toBe(true);

			app.setOrganization(makeOrg("America/Los_Angeles"));
			app.setIsOrganizationLoading(false);
			await flushUi();

			const windowTextAfterOrg = textOf(
				allEls(root).find((el) =>
					String(el.props.class ?? "").includes("festival-registration-window"),
				) ?? mkNode("span"),
			);
			expect(windowTextAfterOrg).toContain(
				"2027-01-12 12:00 – 2027-02-16 23:59",
			);
			const editButtonAfterOrg = allEls(root).find(
				(el) =>
					el.tag === "button" && textOf(el).includes("Registration window"),
			);
			expect(editButtonAfterOrg?.props.disabled).toBe(false);
		} finally {
			dispose();
		}
	});

	it("reactively updates editor drafts when organization timezone hydrates after mount", async () => {
		process.env.TZ = "America/New_York";
		const [timezone, setTimezone] = createSignal<string | null>(null);
		const festival = makeFestival({
			registrationOpensAt: "2027-01-12T20:00:00.000Z",
			registrationClosesAt: "2027-02-17T07:59:00.000Z",
		});

		const root = mkNode("div");
		const dispose = solidDom.render(
			() =>
				RenderedWindowEditor({
					festival,
					slug: "pafe",
					get timezone() {
						return timezone() as string;
					},
					getIdToken: async () => "token-1",
					onSaved: () => {},
					onCancel: () => {},
				}),
			root,
		);

		try {
			await flushUi();
			setTimezone("America/Los_Angeles");
			await flushUi();

			expect(getInputValueByLabel(root, "Registration opens at")).toBe(
				"2027-01-12T12:00",
			);
			expect(getInputValueByLabel(root, "Registration closes at")).toBe(
				"2027-02-16T23:59",
			);
		} finally {
			dispose();
		}
	});

	it("completes initial save, reload, edit, and eligibility check for America/Los_Angeles from an America/New_York browser", async () => {
		process.env.TZ = "America/New_York";
		let storedFestival = makeFestival();
		const requests: Array<{
			method: string;
			url: string;
			body: Record<string, unknown> | null;
		}> = [];

		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			const method = init?.method ?? "GET";
			if (url.endsWith("/admin/festivals") && method === "GET") {
				return Promise.resolve(
					new Response(JSON.stringify({ festivals: [storedFestival] }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					}),
				);
			}
			if (url.endsWith("/registration-window") && method === "PUT") {
				const body = JSON.parse(String(init?.body ?? "{}")) as {
					registrationOpensAt: string | null;
					registrationClosesAt: string | null;
				};
				requests.push({ method, url, body });
				const check = validateFestivalRegistrationWindow(
					body,
					"America/Los_Angeles",
				);
				if (!check.isValid) {
					return Promise.resolve(
						new Response(JSON.stringify({ error: check.errors.join(" ") }), {
							status: 400,
							headers: { "Content-Type": "application/json" },
						}),
					);
				}
				storedFestival = {
					...storedFestival,
					registrationOpensAt: check.opensAtIso,
					registrationClosesAt: check.closesAtIso,
				};
				return Promise.resolve(
					new Response(JSON.stringify({ festival: storedFestival }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					}),
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify({ classSubtypes: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}) as typeof fetch;

		const renderPage = () => {
			const app = createHarnessApp(makeOrg("America/Los_Angeles"));
			const root = mkNode("div");
			const dispose = solidDom.render(
				() =>
					FestivalShellProvider({
						value: app,
						children: () =>
							CatalogRepertoireProvider({
								children: () => RenderedAdminFestivalsPage({ app }),
							}),
					}),
				root,
			);
			return { root, dispose };
		};

		// Initial configuration save
		const firstView = renderPage();
		try {
			await flushUi();
			clickButton(firstView.root, "Registration window");
			await flushUi();
			setInputByLabel(
				firstView.root,
				"Registration opens at",
				"2027-01-12T12:00",
			);
			setInputByLabel(
				firstView.root,
				"Registration closes at",
				"2027-02-16T23:59",
			);
			clickButton(firstView.root, "Save registration window");
			await flushUi();

			expect(requests[0]?.body).toEqual({
				registrationOpensAt: "2027-01-12T12:00",
				registrationClosesAt: "2027-02-16T23:59",
			});
			expect(storedFestival.registrationOpensAt).toBe(
				"2027-01-12T20:00:00.000Z",
			);
			expect(storedFestival.registrationClosesAt).toBe(
				"2027-02-17T07:59:00.000Z",
			);
			expect(textOf(firstView.root)).toContain(
				"2027-01-12 12:00 – 2027-02-16 23:59",
			);
		} finally {
			firstView.dispose();
		}

		// Reload and edit existing window
		const reloadedView = renderPage();
		try {
			await flushUi();
			expect(textOf(reloadedView.root)).toContain(
				"2027-01-12 12:00 – 2027-02-16 23:59",
			);
			clickButton(reloadedView.root, "Registration window");
			await flushUi();
			expect(
				getInputValueByLabel(reloadedView.root, "Registration opens at"),
			).toBe("2027-01-12T12:00");
			expect(
				getInputValueByLabel(reloadedView.root, "Registration closes at"),
			).toBe("2027-02-16T23:59");

			setInputByLabel(
				reloadedView.root,
				"Registration closes at",
				"2027-02-17T23:59",
			);
			clickButton(reloadedView.root, "Save registration window");
			await flushUi();

			expect(storedFestival.registrationOpensAt).toBe(
				"2027-01-12T20:00:00.000Z",
			);
			expect(storedFestival.registrationClosesAt).toBe(
				"2027-02-18T07:59:00.000Z",
			);
			expect(
				isFestivalRegistrationOpen(
					storedFestival,
					new Date("2027-01-12T19:59:59.999Z"),
					"America/Los_Angeles",
				),
			).toBe(false);
			expect(
				isFestivalRegistrationOpen(
					storedFestival,
					new Date("2027-01-12T20:00:00.000Z"),
					"America/Los_Angeles",
				),
			).toBe(true);
		} finally {
			reloadedView.dispose();
		}
	});

	it("blocks creating a festival with a registration window before organization timezone loads", async () => {
		process.env.TZ = "Asia/Tokyo";
		let postCount = 0;
		globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (url.endsWith("/admin/festivals") && init?.method === "POST") {
				postCount += 1;
			}
			return Promise.resolve(
				new Response(JSON.stringify({ festivals: [], classSubtypes: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}) as typeof fetch;

		const app = createHarnessApp(null);
		app.setIsOrganizationLoading(true);
		const root = mkNode("div");
		const dispose = solidDom.render(
			() =>
				FestivalShellProvider({
					value: app,
					children: () =>
						CatalogRepertoireProvider({
							children: () => RenderedAdminFestivalsPage({ app }),
						}),
				}),
			root,
		);

		try {
			await flushUi();
			setInputByLabel(root, "Festival short name", "spring-27");
			setInputByLabel(root, "Festival name", "Spring 2027");
			setInputByLabel(root, "Start date", "2027-03-30");
			setInputByLabel(root, "End date", "2027-04-03");
			setInputByLabel(
				root,
				"Registration opens at (optional)",
				"2027-01-12T12:00",
			);
			setInputByLabel(
				root,
				"Registration closes at (optional)",
				"2027-02-16T23:59",
			);
			clickButton(root, "Create festival");
			await flushUi();

			expect(postCount).toBe(0);
			expect(app.errorMessage()).toContain("timezone");
		} finally {
			dispose();
		}
	});

	it("surfaces organization load failure with a Retry button and keeps window editing disabled until retry succeeds", async () => {
		process.env.TZ = "America/New_York";
		const persisted = makeFestival({
			registrationOpensAt: "2027-01-12T20:00:00.000Z",
			registrationClosesAt: "2027-02-17T07:59:00.000Z",
		});
		let orgAttempts = 0;

		globalThis.fetch = ((input: string | URL | Request) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (url.endsWith("/organizations/pafe")) {
				orgAttempts += 1;
				if (orgAttempts === 1) {
					return Promise.resolve(
						new Response(
							JSON.stringify({
								error: "Organization settings temporarily unavailable.",
							}),
							{
								status: 503,
								headers: { "Content-Type": "application/json" },
							},
						),
					);
				}
				return Promise.resolve(
					new Response(
						JSON.stringify({
							organization: makeOrg("America/Los_Angeles"),
							membership: {
								organizationId: "org-pafe",
								organizationName: "PAFE",
								organizationSlug: "pafe",
								role: "Admin",
								showWelcome: false,
							},
						}),
						{
							status: 200,
							headers: { "Content-Type": "application/json" },
						},
					),
				);
			}
			if (url.endsWith("/admin/festivals")) {
				return Promise.resolve(
					new Response(JSON.stringify({ festivals: [persisted] }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					}),
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify({ classSubtypes: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}) as typeof fetch;

		const app = createHarnessApp(null);
		const root = mkNode("div");
		const dispose = solidDom.render(
			() =>
				FestivalShellProvider({
					value: app,
					children: () =>
						CatalogRepertoireProvider({
							children: () => RenderedAdminFestivalsPage({ app }),
						}),
				}),
			root,
		);

		try {
			await app.loadOrganization("pafe").catch(() => {});
			await flushUi();

			expect(app.isOrganizationLoading()).toBe(false);
			expect(textOf(root)).toContain(
				"Organization settings temporarily unavailable.",
			);
			const windowCell =
				allEls(root).find((el) =>
					String(el.props.class ?? "").includes("festival-registration-window"),
				) ?? mkNode("span");
			expect(textOf(windowCell)).not.toContain("Loading registration window");

			const editButtonBeforeRetry = allEls(root).find(
				(el) =>
					el.tag === "button" && textOf(el).includes("Registration window"),
			);
			expect(editButtonBeforeRetry?.props.disabled).toBe(true);

			clickButton(root, "Retry");
			await flushUi();

			expect(orgAttempts).toBe(2);
			expect(textOf(root)).not.toContain(
				"Organization settings temporarily unavailable.",
			);
			expect(textOf(windowCell)).toContain(
				"2027-01-12 12:00 – 2027-02-16 23:59",
			);
			const editButtonAfterRetry = allEls(root).find(
				(el) =>
					el.tag === "button" && textOf(el).includes("Registration window"),
			);
			expect(editButtonAfterRetry?.props.disabled).toBe(false);

			clickButton(root, "Registration window");
			await flushUi();
			expect(getInputValueByLabel(root, "Registration opens at")).toBe(
				"2027-01-12T12:00",
			);
			expect(getInputValueByLabel(root, "Registration closes at")).toBe(
				"2027-02-16T23:59",
			);
		} finally {
			dispose();
		}
	});
});

describe("Issue #333: Festival admin card layout and expanded window editor structure", () => {
	it("separates festival details, actions, and expanded window editor while keeping Classes usable", async () => {
		const festival = makeFestival({
			isPrimary: false,
			registrationOpensAt: "2027-01-12T20:00:00.000Z",
			registrationClosesAt: "2027-02-17T07:59:00.000Z",
		});
		const navigatedPaths: string[] = [];

		globalThis.fetch = ((input: string | URL | Request) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (url.endsWith("/admin/festivals")) {
				return Promise.resolve(
					new Response(JSON.stringify({ festivals: [festival] }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					}),
				);
			}
			return Promise.resolve(
				new Response(
					JSON.stringify({
						classSubtypes: [
							{
								id: "sub-1",
								organizationId: "org-pafe",
								displayName: "Solo",
								isActive: true,
								displayOrder: 1,
								requiredSubtypeId: null,
								createdAtIso: "2026-11-01T00:00:00.000Z",
								updatedAtIso: "2026-11-01T00:00:00.000Z",
							},
						],
					}),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				),
			);
		}) as typeof fetch;

		const app = createHarnessApp(makeOrg("America/Los_Angeles"));
		(app as unknown as { navigate: (path: string) => void }).navigate = (
			path: string,
		) => {
			navigatedPaths.push(path);
		};

		const root = mkNode("div");
		const dispose = solidDom.render(
			() =>
				FestivalShellProvider({
					value: app,
					children: () =>
						CatalogRepertoireProvider({
							children: () => RenderedAdminFestivalsPage({ app }),
						}),
				}),
			root,
		);

		try {
			await flushUi();

			const card = allEls(root).find((el) =>
				String(el.props.class ?? "").includes("festival-row"),
			);
			expect(card).toBeDefined();
			const directSections = card ? elKids(card) : [];
			expect(directSections.map((el) => el.props.class)).toEqual([
				"festival-row-details",
				"festival-row-actions",
			]);

			const details = directSections[0];
			const actions = directSections[1];
			expect(textOf(details)).toContain("PAFE Spring Festival 2027");
			expect(textOf(details)).toContain("Start:");
			expect(textOf(details)).toContain("End:");

			const classesButton = allEls(actions).find((el) =>
				String(el.props.class ?? "").includes("festival-classes-button"),
			);
			expect(classesButton).toBeDefined();
			expect(classesButton?.props.disabled).toBe(false);
			(classesButton?.props.onClick as (() => void) | undefined)?.();
			expect(navigatedPaths).toEqual([
				"/org/pafe/festival/spring-27/admin/classes",
			]);

			// Expand registration window editor
			clickButton(root, "Registration window");
			await flushUi();

			const expandedSections = card ? elKids(card) : [];
			expect(expandedSections.map((el) => el.props.class)).toEqual([
				"festival-row-details",
				"festival-row-actions",
				"festival-window-editor",
			]);

			const editor = expandedSections[2];
			expect(textOf(editor)).toContain("Registration opens at");
			expect(textOf(editor)).toContain("Registration closes at");
			expect(textOf(editor)).toContain("Save registration window");
			expect(textOf(editor)).toContain("Clear window");
			expect(textOf(editor)).toContain("Cancel");

			// Classes button remains intact and clickable while editor is open
			const classesButtonWhileEditing = allEls(expandedSections[1]).find((el) =>
				String(el.props.class ?? "").includes("festival-classes-button"),
			);
			expect(classesButtonWhileEditing?.props.disabled).toBe(false);
			(
				classesButtonWhileEditing?.props.onClick as (() => void) | undefined
			)?.();
			expect(navigatedPaths).toHaveLength(2);

			// Cancel collapses editor while keeping details and actions intact
			clickButton(editor, "Cancel");
			await flushUi();

			const collapsedSections = card ? elKids(card) : [];
			expect(collapsedSections.map((el) => el.props.class)).toEqual([
				"festival-row-details",
				"festival-row-actions",
			]);
			expect(
				allEls(collapsedSections[1]).find((el) =>
					String(el.props.class ?? "").includes("festival-classes-button"),
				)?.props.disabled,
			).toBe(false);
		} finally {
			dispose();
		}
	});

	it("renders Open dashboard as primary and enabled even when no class subtypes exist, with ordered secondary actions", async () => {
		const festival = makeFestival({
			isPrimary: false,
			shortName: "spring-27",
		});
		const navigatedPaths: string[] = [];

		globalThis.fetch = ((input: string | URL | Request) => {
			const url =
				typeof input === "string"
					? input
					: input instanceof URL
						? input.toString()
						: input.url;
			if (url.endsWith("/admin/festivals")) {
				return Promise.resolve(
					new Response(JSON.stringify({ festivals: [festival] }), {
						status: 200,
						headers: { "Content-Type": "application/json" },
					}),
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify({ classSubtypes: [] }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
			);
		}) as typeof fetch;

		const app = createHarnessApp(makeOrg("America/Los_Angeles"));
		(app as unknown as { navigate: (path: string) => void }).navigate = (
			path: string,
		) => {
			navigatedPaths.push(path);
		};

		const root = mkNode("div");
		const dispose = solidDom.render(
			() =>
				FestivalShellProvider({
					value: app,
					children: () =>
						CatalogRepertoireProvider({
							children: () => RenderedAdminFestivalsPage({ app }),
						}),
				}),
			root,
		);

		try {
			await flushUi();

			const actions = allEls(root).find((el) =>
				String(el.props.class ?? "").includes("festival-row-actions"),
			);
			expect(actions).toBeDefined();

			const buttons = allEls(actions as DNode).filter(
				(el) => el.tag === "button",
			);
			expect(
				buttons.map(
					(btn) =>
						btn.props["aria-label"] ??
						textOf(btn).replace(/🎓/g, "").replace(/\s+/g, " ").trim(),
				),
			).toEqual([
				"Open dashboard for spring-27",
				"Classes",
				"Registration window",
				"Make primary",
			]);

			const [dashboardBtn, classesBtn, windowBtn, primaryBtn] = buttons;
			expect(dashboardBtn?.props.disabled).toBeFalsy();
			const dashboardName = allEls(dashboardBtn as DNode).find(
				(el) => el.props.class === "festival-dashboard-button-name",
			);
			expect(dashboardName && textOf(dashboardName)).toBe("spring-27");
			const dashboardIcon = allEls(dashboardBtn as DNode).find(
				(el) => el.props.class === "material-symbols-outlined",
			);
			expect(dashboardIcon && textOf(dashboardIcon)).toBe("meeting_room");
			expect(dashboardIcon?.props["aria-hidden"]).toBe("true");
			expect(dashboardBtn?.props["data-preload-path"]).toBe(
				"/org/pafe/festival/spring-27/admin",
			);
			expect(String(dashboardBtn?.props.class ?? "")).not.toContain(
				"secondary-button",
			);

			(dashboardBtn?.props.onClick as (() => void) | undefined)?.();
			expect(navigatedPaths).toEqual(["/org/pafe/festival/spring-27/admin"]);

			expect(classesBtn?.props.disabled).toBe(true);
			expect(String(classesBtn?.props.class ?? "")).toContain(
				"secondary-button",
			);
			expect(String(windowBtn?.props.class ?? "")).toContain(
				"secondary-button",
			);
			expect(String(primaryBtn?.props.class ?? "")).toContain(
				"secondary-button",
			);
		} finally {
			dispose();
		}
	});
});
