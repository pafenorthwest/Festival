import { afterEach, describe, expect, it } from "bun:test";
import type { User } from "firebase/auth";
import { createMembershipProductsLoader } from "../src/domains/directory/TeacherDirectoryContext.js";
import {
	acceptInvite,
	createInvite,
	createMembershipProduct,
	createOrganization,
	customerMembershipPurchaseSignInPath,
	dismissWelcome,
	getAdminMembershipProducts,
	getBootstrap,
	getFirebaseSession,
	getInvite,
	getMembershipProducts,
	getMemberships,
	getOrganization,
	getShopifySettings,
	resumeCustomerMembershipPurchase,
	runShopifyDiagnostics,
	saveShopifySettings,
} from "../src/lib/api.js";
import {
	buildShopifyAppUrl,
	missingRequiredShopifyScopes,
} from "../src/pages/AdminIntegrationsPage.js";

let fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

function mockJsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
		},
	});
}

function mockFetch(body: unknown = {}) {
	fetchCalls = [];
	globalThis.fetch = ((url: string | URL | Request, init?: RequestInit) => {
		const requestUrl =
			typeof url === "string"
				? url
				: url instanceof URL
					? url.toString()
					: url.url;
		fetchCalls.push({ url: requestUrl, init });
		return Promise.resolve(mockJsonResponse(body));
	}) as typeof fetch;
}

afterEach(() => {
	fetchCalls = [];
});

async function readFrontendSource(): Promise<string> {
	const domainPaths = Array.from(
		new Bun.Glob("src/domains/**/*.{ts,tsx}").scanSync("."),
	);
	const paths = [
		"src/App.tsx",
		"src/app/AppRoutes.tsx",
		"src/app/FestivalShellContext.tsx",
		"src/app/appFormatting.ts",
		"src/app/appTypes.ts",
		"src/app/createFestivalActions.ts",
		"src/app/createFestivalAppState.ts",
		"src/app/createFestivalDataLoaders.ts",
		"src/app/lazyPages.ts",
		"src/app/useFestivalAppController.ts",
		"src/app/useFestivalLifecycle.ts",
		"src/components/AccessDeniedPanel.tsx",
		"src/components/AppBanners.tsx",
		"src/components/Button.tsx",
		"src/components/CustomerAccountAdminCard.tsx",
		"src/components/FestivalRegistrationWindowEditor.tsx",
		"src/components/AppHeader.tsx",
		"src/components/SignInModal.tsx",
		"src/lib/api.ts",
		"src/lib/api/auth.ts",
		"src/lib/api/catalog.ts",
		"src/lib/api/client.ts",
		"src/lib/api/commerce.ts",
		"src/lib/api/customer.ts",
		"src/lib/api/directory.ts",
		"src/lib/api/org-admin.ts",
		"src/lib/api/registration.ts",
		"src/lib/api/volunteers.ts",
		"src/lib/routePaths.ts",
		"src/lib/routes.ts",
		"src/lib/sanitize-html.ts",
		"src/pages/AdminFestivalsPage.tsx",
		"src/pages/AdminHomePage.tsx",
		"src/pages/AdminIntegrationsPage.tsx",
		"src/pages/AdminMembershipProductsPage.tsx",
		"src/pages/AdminUsersPage.tsx",
		"src/pages/CreateOrganizationPage.tsx",
		"src/pages/HomePage.tsx",
		"src/pages/InviteLandingPage.tsx",
		"src/pages/MembershipPage.tsx",
		"src/pages/OrganizationChooser.tsx",
		"src/pages/OrganizationRootPage.tsx",
		...domainPaths,
	];
	const sources = await Promise.all(paths.map((path) => Bun.file(path).text()));
	return sources.join("\n");
}

describe("organization onboarding integration", () => {
	it("shows the issue 81 Shopify setup instructions before the integration form", async () => {
		const pageSource = await Bun.file(
			"src/pages/AdminIntegrationsPage.tsx",
		).text();
		const setupIndex = pageSource.indexOf("Shopify app setup instructions");
		const integrationIndex = pageSource.indexOf("Shopify Integration");

		expect(setupIndex).toBeGreaterThanOrEqual(0);
		expect(integrationIndex).toBeGreaterThan(setupIndex);
		expect(pageSource).toContain(
			'<details class="panel flow-panel shopify-setup-card" open>',
		);
		expect(pageSource).toContain(
			"<summary>Shopify app setup instructions</summary>",
		);
		expect(pageSource).toContain("PAFE Test 2026-08");
		expect(pageSource).toContain("SHOPIFY_REQUIRED_SCOPES.join");
		expect(pageSource).toContain("Use legacy install flow");
		expect(pageSource).toContain("Embedded");
		expect(pageSource).toContain("Webhooks API version");
		expect(pageSource).toContain("2026-07");
		expect(pageSource).toContain("window.location.origin");
		expect(pageSource).toContain("route.slug");
		expect(pageSource).toContain("Production Shopify app URLs must use HTTPS.");
		expect(pageSource).not.toContain("localStorage");
		expect(pageSource).not.toContain("clipboard");
		expect(buildShopifyAppUrl("https://festival.passmore.xyz", "new")).toBe(
			"https://festival.passmore.xyz/org/new/admin",
		);
	});

	it("shows the homepage directory, signup offer, and organizer sign-in", async () => {
		const homePage = await Bun.file("src/pages/HomePage.tsx").text();
		const appHeader = await Bun.file("src/components/AppHeader.tsx").text();

		expect(homePage).toContain('<h1 id="home-join">Join Now</h1>');
		expect(homePage).toMatch(
			/<p>Sign up with Google or email to start your organization\.<\/p>\s*<p>Free to join and use for sign ups before March 10th 2027<\/p>/,
		);
		expect(homePage).toContain("buildOrgRootPath(organization.slug)");
		expect(homePage).toContain("organization.name");
		expect(homePage).toContain('src="/festival-registration-preview.jpg"');
		expect(homePage).toContain('props.app.openSignInModal("create-org")');
		expect(homePage).toMatch(/>\s*Sign Up\s*<\/Button>/);
		expect(appHeader).toContain("Arts Festival Online");
		expect(appHeader).toContain("Manage and Grow Your Music Festival");
		expect(appHeader).toContain('props.app.openSignInModal("login")');
		expect(appHeader).toMatch(/>\s*Log-In\s*<\/Button>/);
	});

	it("shows only safe Shopify identity and capability diagnostics", async () => {
		const source = await readFrontendSource();
		expect(source).toContain("Verified shop:");
		expect(source).toContain("Verified required scopes");
		expect(source).toContain("missingRequiredShopifyScopes");
		expect(source).toContain("hasVerifiedShopifyScope");
		expect(source).not.toContain("settings.grantedScopes");
		expect(source).not.toContain("accessToken");
	});

	it("wires the private Storefront token as a server-only replaceable field", async () => {
		const source = await Bun.file("src/pages/AdminIntegrationsPage.tsx").text();
		expect(source).toContain("Headless private Storefront token");
		expect(source).toContain("hasStorefrontPrivateToken");
		expect(source).toContain("Leave blank to keep existing token");
	});

	it("warns when a verified Shopify integration is missing required scopes", async () => {
		const source = await readFrontendSource();
		const styles = await Bun.file("src/styles.css").text();

		expect(
			missingRequiredShopifyScopes([
				"read_orders",
				"read_products",
				"write_products",
			]),
		).toEqual([
			"read_customers",
			"write_inventory",
			"read_publications",
			"write_publications",
			"customer_read_customers",
			"customer_read_draft_orders",
			"customer_read_metaobjects",
			"customer_read_orders",
		]);
		expect(
			missingRequiredShopifyScopes([
				"read_customers",
				"read_orders",
				"read_products",
				"write_products",
				"write_inventory",
				"read_publications",
				"write_publications",
				"customer_read_customers",
				"customer_read_draft_orders",
				"customer_read_metaobjects",
				"customer_read_orders",
			]),
		).toEqual([]);
		expect(
			missingRequiredShopifyScopes([
				"read_customers",
				"read_orders",
				"read_products",
				"write_products",
				"write_inventory",
				"write_publications",
				"customer_read_customers",
				"customer_read_draft_orders",
				"customer_read_metaobjects",
				"customer_read_orders",
			]),
		).toEqual([]);
		expect(source).toContain(
			"Shopify is verified, but required scopes are missing.",
		);
		expect(source).not.toContain("Manual verification required");
		expect(source).toContain('settings.verificationStatus === "ok"');
		expect(source).toContain("Missing scopes:");
		expect(source).toContain("then run Save &amp; Test again");
		expect(source).toContain('class="shopify-warning-banner" role="alert"');
		expect(styles).toContain(".shopify-warning-banner");
		expect(styles).toContain(".shopify-verified-settings");
		expect(styles).toContain("gap: 0.4rem;");
		expect(styles).toContain("margin-bottom: 1rem;");
		expect(styles).toContain("font-size: 0.88rem;");
		expect(styles).toContain("background: rgba(231, 235, 240, 0.62);");
		expect(styles).toContain("list-style: none;");
	});
	it("keeps issue 22 wired to router, Firebase auth helpers, and API helpers", async () => {
		const source = await readFrontendSource();

		expect(source).toContain("@solidjs/router");
		expect(source).toContain("lib/api.js");
		expect(source).toContain("lib/firebase-auth.js");
		expect(source).toContain("signInWithGoogle");
		expect(source).toContain("sendPasswordlessEmailLink");
		expect(source).toContain("completePasswordlessEmailLinkSignIn");
		expect(source).toContain("subscribeToAuthChanges");
		expect(source).toContain("logoutCurrentUser");
		expect(source).toContain("getBootstrap");
		expect(source).toContain("getFirebaseSession");
		expect(source).toContain("getMemberships");
		expect(source).toContain("createOrganization");
		expect(source).toContain("createInvite");
		expect(source).toContain("getInvite");
		expect(source).toContain("acceptInvite");
		expect(source).toContain("getOrganization");
	});

	it("routes staff with multiple memberships to the Admin organization chooser", async () => {
		const loaders = await Bun.file(
			"src/app/createFestivalDataLoaders.ts",
		).text();
		const routes = await Bun.file("src/app/AppRoutes.tsx").text();
		const chooser = await Bun.file("src/pages/OrganizationChooser.tsx").text();

		expect(loaders).toMatch(
			/if \(membershipResponse\.memberships\.length > 1\) \{\s*state\.navigate\(STAFF_ORGANIZATION_CHOOSER_PATH\);/,
		);
		expect(routes).toContain("path={STAFF_ORGANIZATION_CHOOSER_PATH}");
		expect(chooser).toContain("Choose an organization");
		expect(chooser).toContain("buildOrgPath(membership.organizationSlug)");
	});

	it("keeps logout implemented as Firebase sign-out instead of a no-op", async () => {
		const source = await readFrontendSource();

		expect(source).toContain("await logoutCurrentUser()");
		expect(source).toContain("setSession({ authenticated: false })");
		expect(source).toContain("setMemberships([])");
		expect(source).toContain("resetOnboardingFlowState()");
		expect(source).toContain('navigate("/")');
		expect(source).not.toContain('button("Logout", () => undefined');
	});

	it("keeps passwordless email-link auth as the email sign-in path", async () => {
		const source = await readFrontendSource();
		const authSource = await Bun.file("src/lib/firebase-auth.ts").text();

		expect(source).toContain("sendPasswordlessEmailLink");
		expect(source).toContain("Email Link Auth");
		expect(source).toContain("Send email link");
		expect(source).toContain('setSignInStep("email")');
		expect(authSource).toContain("sendSignInLinkToEmail");
		expect(authSource).toContain("signInWithEmailLink");
	});

	it("keeps the sign-in method dialog narrow with stacked auth choices", async () => {
		const source = await readFrontendSource();
		const styles = await Bun.file("src/styles.css").text();

		expect(source).toContain("sign-in-card");
		expect(source).toContain("auth-method-stack");
		expect(source).toContain("Google Auth");
		expect(source).toContain("Email Link Auth");
		expect(styles).toContain("width: min(360px, 100%)");
		expect(styles).toContain(".auth-method-stack");
		expect(styles).toContain("grid-template-columns: 1fr");
	});

	it("sends bearer tokens through the existing API helpers", async () => {
		mockFetch({ ok: true });

		await getBootstrap();
		await getFirebaseSession("token-1");
		await getMemberships("token-2");
		await createOrganization("token-3", {
			name: "Festival Admins",
			shortName: "pafe",
		});
		await createInvite("token-4", {
			organizationSlug: "pafe",
			email: "reviewer@example.com",
			role: "Music Reviewer",
		});
		await acceptInvite("token-5", "invite-token", { name: "Pat Reviewer" });
		await getOrganization("token-6", "pafe");
		await getMembershipProducts("pafe");
		await createMembershipProduct("token-8", "pafe", {
			name: "Teacher Membership",
			description: "Annual membership",
			price: "75.00",
		});
		await dismissWelcome("token-7", "pafe");
		await getShopifySettings("token-9", "pafe");
		await saveShopifySettings("token-10", "pafe", {
			storeUrl: "example.myshopify.com",
			clientId: "client-id",
			clientSecret: "client-secret",
		});
		await runShopifyDiagnostics("token-11", "pafe");

		expect(
			fetchCalls.map((call) => call.init?.headers as Record<string, string>),
		).toEqual([
			expect.not.objectContaining({ Authorization: expect.any(String) }),
			expect.objectContaining({ Authorization: "Bearer token-1" }),
			expect.objectContaining({ Authorization: "Bearer token-2" }),
			expect.objectContaining({ Authorization: "Bearer token-3" }),
			expect.objectContaining({ Authorization: "Bearer token-4" }),
			expect.objectContaining({ Authorization: "Bearer token-5" }),
			expect.objectContaining({ Authorization: "Bearer token-6" }),
			expect.not.objectContaining({ Authorization: expect.any(String) }),
			expect.objectContaining({ Authorization: "Bearer token-8" }),
			expect.objectContaining({ Authorization: "Bearer token-7" }),
			expect.objectContaining({ Authorization: "Bearer token-9" }),
			expect.objectContaining({ Authorization: "Bearer token-10" }),
			expect.objectContaining({ Authorization: "Bearer token-11" }),
		]);
	});

	it("calls the expected Hono API paths for onboarding integration", async () => {
		mockFetch({ ok: true });

		await getBootstrap();
		await getFirebaseSession("token");
		await getMemberships("token");
		await createOrganization("token", {
			name: "Festival Admins",
			shortName: "pafe",
		});
		await createInvite("token", {
			organizationSlug: "pafe",
			email: "reviewer@example.com",
			role: "Music Reviewer",
		});
		await getInvite("invite-token");
		await acceptInvite("token", "invite-token", { name: "Pat Reviewer" });
		await getOrganization("token", "pafe");
		await getMembershipProducts("pafe");
		await getAdminMembershipProducts("token", "pafe");
		await createMembershipProduct("token", "pafe", {
			name: "Teacher Membership",
			price: "75.00",
		});
		await getShopifySettings("token", "pafe");
		await saveShopifySettings("token", "pafe", {
			storeUrl: "example.myshopify.com",
			clientId: "client-id",
			clientSecret: "client-secret",
		});
		await runShopifyDiagnostics("token", "pafe");

		expect(fetchCalls.map((call) => call.url)).toEqual([
			"/api/bootstrap",
			"/api/firebase-session",
			"/api/memberships",
			"/api/organizations",
			"/api/invites",
			"/api/invites/invite-token",
			"/api/invites/invite-token/accept",
			"/api/organizations/pafe",
			"/api/organizations/pafe/membership-products",
			"/api/organizations/pafe/admin/membership-products",
			"/api/organizations/pafe/admin/membership-products",
			"/api/organizations/pafe/admin/shopify",
			"/api/organizations/pafe/admin/shopify",
			"/api/organizations/pafe/admin/shopify/diagnostics",
		]);
		expect(fetchCalls.at(-1)?.init).toMatchObject({ method: "POST" });
		expect(fetchCalls.at(-1)?.init?.body).toBeUndefined();
	});

	it("renders transient Shopify diagnostic states without changing verification readiness", async () => {
		const pageSource = await Bun.file(
			"src/pages/AdminIntegrationsPage.tsx",
		).text();
		const styles = await Bun.file("src/styles.css").text();

		expect(pageSource).toContain("Run diagnostics");
		expect(pageSource).toContain("Running diagnostics…");
		expect(pageSource).toContain("No diagnostics run yet.");
		expect(pageSource).toContain(
			"Checking paid-order webhook and public Storefront access…",
		);
		expect(pageSource).toContain('result.status === "passed"');
		expect(pageSource).toContain("Action required");
		expect(pageSource).toContain("Diagnostics unavailable");
		expect(pageSource).toContain('settings?.verificationStatus === "ok"');
		expect(pageSource).toContain("Boolean(settings.verifiedShopDomain)");
		expect(pageSource).toContain("setDiagnosticResults([])");
		expect(pageSource).toContain("Paid-order webhook");
		expect(pageSource).toContain("Store and credentials");
		expect(pageSource).toContain("Verified required scopes");
		expect(pageSource).toContain('setDiagnosticError("")');
		expect(styles).toContain(".shopify-diagnostics");
		expect(styles).toContain(".shopify-diagnostic-passed");
		expect(styles).toContain(".shopify-diagnostic-failed");
		expect(styles).toContain(".shopify-diagnostic-error");
	});

	it("wires the public membership page through the backend API only", async () => {
		const source = await readFrontendSource();

		expect(source).toContain('route.kind === "org-membership"');
		expect(source).toContain("getMembershipProducts(slug)");
		expect(source).toContain(
			"Membership information is temporarily unavailable. Please try again",
		);
		expect(source).toContain('catalogOrg()["membership-products"].$path');
		expect(source).not.toContain("myshopify.com/admin");
		expect(source).not.toContain("admin/api/2026-07");
		expect(source).toContain("DOMPurify.sanitize");
		expect(source).toContain("ALLOWED_TAGS");
		expect(source).toContain("ALLOWED_ATTR");
		expect(source).toContain("innerHTML={sanitizeShopifyDescriptionHtml(");
	});

	it("starts customer authentication then calls the server-only checkout endpoint", async () => {
		const page = await Bun.file("src/pages/MembershipPage.tsx").text();
		const commerceApi = await Bun.file("src/lib/api/commerce.ts").text();
		expect(page).toContain('"Purchase"');
		expect(page).toContain("getCustomerSession(route.slug)");
		expect(page).toContain("customerMembershipPurchaseSignInPath(");
		expect(page).toContain(
			"resumeCustomerMembershipPurchase(slug, offeringId)",
		);
		expect(page).toContain("Customer authentication or membership selection");
		expect(page).toContain("Customer authentication was not completed");
		expect(page).toContain("membershipProduct.available");
		expect(page).toContain("startCustomerCheckout(");
		expect(page).toContain("customer.session.csrfToken");
		expect(page).toContain("checkout_in_progress");
		expect(page).toContain("checkout_expired");
		expect(page).toContain("checkout_retryable_upstream");
		expect(page).toContain("checkout_terminal_failure");
		expect(page).toContain("Start a new checkout.");
		expect(page).not.toMatch(/cartCreate|shopifyVariantGid/);
		expect(commerceApi).toContain('"membership-purchase"');
		expect(commerceApi).toContain("orgCust.checkout.$path");
		expect(commerceApi).toContain('"Idempotency-Key"');
		expect(customerMembershipPurchaseSignInPath("pafe", "offering_123")).toBe(
			"/api/organizations/pafe/customer-auth/start?offering=offering_123",
		);

		mockFetch({
			selection: {
				offeringId: "offering_123",
				organizationSlug: "pafe",
				entitlementClass: "teacher_membership",
			},
		});
		await resumeCustomerMembershipPurchase("pafe", "offering_123");
		expect(fetchCalls).toEqual([
			expect.objectContaining({
				url: "/api/organizations/pafe/customer/membership-purchase/offering_123",
			}),
		]);
		expect(
			(fetchCalls[0]?.init?.headers as Record<string, string>).Authorization,
		).toBeUndefined();
	});

	it("surfaces Shopify settings load failures on both admin pages", async () => {
		const commerceSource = await Bun.file(
			"src/domains/admin-commerce/AdminCommerceContext.tsx",
		).text();

		expect(commerceSource).toContain(
			'currentRoute?.kind === "org-admin-integrations"',
		);
		expect(commerceSource).toContain(
			'currentRoute?.kind === "org-admin-memberships"',
		);
		expect(commerceSource).toContain(
			"loadShopifySettings(currentRoute.slug).catch",
		);
		expect(commerceSource).toContain(
			"shell?.setErrorMessage((error as Error).message)",
		);
	});

	it("requires the create organization flow to collect and submit a short name", async () => {
		const source = await readFrontendSource();

		expect(source).toContain("organizationShortName");
		expect(source).toContain("Short name");
		expect(source).toContain("ORGANIZATION_SHORT_NAME_PATTERN");
		expect(source).toContain("shortName:");
		expect(source).toContain("organizationShortName().trim().toLowerCase()");
	});

	it("resets every required festival draft field when onboarding state is cleared", async () => {
		const catalogSource = await Bun.file(
			"src/domains/catalog/CatalogRepertoireContext.tsx",
		).text();

		expect(catalogSource).toContain(
			'const INITIAL_FESTIVAL_DRAFT: FestivalDraft = {\n\tshortName: "",\n\tname: "",',
		);
		expect(catalogSource).toContain("...INITIAL_FESTIVAL_DRAFT");
	});

	it("keeps issue 63 onboarding validation and invite UX wired in the frontend", async () => {
		const source = await readFrontendSource();
		const styles = await Bun.file("src/styles.css").text();

		expect(source).toContain("ORGANIZATION_NAME_PATTERN");
		expect(source).toContain("ORGANIZATION_SHORT_NAME_PATTERN");
		expect(source).toContain("Organization name is required.");
		expect(source).toContain("Short name is required.");
		expect(source).toContain("hasOrganizationNameError()");
		expect(source).toContain("hasOrganizationShortNameError()");
		expect(source).toContain("readOnly={adminOrg.organizationCreated()}");
		expect(source).toContain("INVITE_CARD_SCROLL_DELAY_MS = 600");
		expect(source).toContain("scrollIntoView");
		expect(source).toContain("Send another invite");
		expect(source).toContain("That email has already been invited.");
		expect(source).toContain("e.email.toLowerCase() === normalizedEmail");
		expect(source).toContain("class={`invite-feedback invite-feedback-");
		expect(styles).toContain("invite-feedback-success");
		expect(styles).toContain("invite-feedback-error");
		expect(source).not.toContain(
			"window.location.origin}/invite/{entry.token}",
		);
		expect(styles).toContain(
			':is(input, select, textarea)[aria-invalid="true"]',
		);
		expect(styles).toContain("button:disabled");
		expect(styles).toContain("@keyframes invite-feedback-fade");
	});

	it("clears user-scoped onboarding drafts when the authenticated user changes", async () => {
		const source = await readFrontendSource();

		expect(source).toContain("function resetOnboardingFlowState()");
		expect(source).toContain("setCreatedOrganizationSlug(null)");
		expect(source).toContain("createSignal<InviteSummary[]>([])");
		expect(source).toContain('email: "",');
		expect(source).toContain("state.firebaseUser()?.uid !== user?.uid");
		expect(source).toContain("state.resetOnboardingFlowState();");
	});

	it("keeps admin headers compact with breadcrumbs and header-level back navigation", async () => {
		const source = await readFrontendSource();
		const styles = await Bun.file("src/styles.css").text();

		expect(source).toContain("Admin > Users");
		expect(source).toContain("Admin > Integrations");
		expect(source).toContain("Admin > Memberships");
		expect(source).toContain("Admin > Festivals");
		expect(source).toContain("Admin > Settings");
		expect(source).toContain("Log out {props.app.adminUserLabel()}");
		expect(source).toContain("function shortUserLabel");
		expect(source).toContain("function backToAdmin()");
		expect(source).toContain("clearMessages()");
		expect(source).toContain("validateFestivalDates(draft)");
		expect(source).toContain('class="masthead-actions"');
		expect(source).toContain('variant="compact-header"');
		expect(styles).toContain(".compact-header-button");
		expect(styles).toContain("background: rgba(31, 122, 87, 0.08);");
	});

	it("uses the shared button component with the requested visual tokens", async () => {
		const source = await readFrontendSource();
		const styles = await Bun.file("src/styles.css").text();

		expect(source).toContain(
			'export type ButtonVariant = "primary" | "secondary" | "compact-header"',
		);
		expect(source).toContain('"secondary-button compact-header-button"');
		expect(source).toContain('variant="secondary"');
		expect(styles).toContain("--bullet-accent: #303240;");
		expect(styles).toContain("--bullet-accent-strong: #2a2c40;");
		expect(styles).toContain("button.button {");
		expect(styles).toContain("border-radius: 4px;");
		expect(source).not.toContain("shopify-submit-button");
		expect(styles).not.toContain(".shopify-submit-button");
	});

	it("wires issue 70 admin membership UI through existing admin access control", async () => {
		const source = await readFrontendSource();

		expect(source).toContain('route().kind === "org-admin-memberships"');
		expect(source).toContain("AdminMembershipProductsPage");
		expect(source).toContain("buildOrgAdminMembershipsPath");
		expect(source).toContain("admin/memberships");
		expect(source).toContain("Only Admin members can manage memberships.");
		expect(source).toContain("props.app.isAdminMember()");
		expect(source).toContain("getAdminMembershipProducts(token, targetSlug)");
		expect(source).toContain("getIdToken(deps.getFirebaseUser())");
		expect(source).toContain("createMembershipProduct(token");
		expect(source).toContain('["membership-products"]');
		expect(source).not.toContain("SHOPIFY_ADMIN_ACCESS_TOKEN");
		expect(source).not.toContain("admin/api/2026-07");
	});

	it("covers issue 70 admin membership create states in source", async () => {
		const source = await readFrontendSource();
		const pageSource = await Bun.file(
			"src/pages/AdminMembershipProductsPage.tsx",
		).text();

		expect(source).toContain("Verified Shopify integration is required");
		expect(source).toContain("shopifyPrerequisiteMet");
		expect(pageSource).toContain(
			'adminCommerce.shopifySettings()?.verificationStatus === "ok"',
		);
		expect(pageSource).toContain(
			'adminCommerce.shopifyPrerequisiteMet() ? "Ready" : "Not Ready"',
		);
		expect(pageSource).toContain("shopify-status-not-ready");
		expect(pageSource).toContain("<Show when={!shopifyIntegrationVerified()}>");
		expect(pageSource).toContain("!adminCommerce.shopifyPrerequisiteMet() ||");
		expect(source).toContain("Membership product created.");
		expect(source).toContain("Plan: Standard");
		expect(source).toContain("isCreatingMembershipProduct()");
		expect(source).toContain('fallback="Create Membership"');
		expect(source).toContain("setCreateMembershipProductAttempted(true)");
		expect(source).toContain("membershipProductValidationMessage()");
		expect(source).toContain("setMembershipProductDraft((current) =>");
		expect(source).toContain("await loadMembershipProducts");
		expect(source).toContain('name: "",');
		expect(source).toContain('description: "",');
		expect(source).toContain('price: "",');
	});

	it("keeps membership offering retirement explicit and Admin-scoped", async () => {
		const commerceSource = await Bun.file("src/lib/api/commerce.ts").text();
		const pageSource = await Bun.file(
			"src/pages/AdminMembershipProductsPage.tsx",
		).text();

		expect(commerceSource).toContain("retireAdminMembershipProduct");
		expect(commerceSource).toContain(
			'orgAdmin["membership-products"][":offeringId"].retire.$path',
		);
		expect(commerceSource).toContain("{ confirmed: true }");
		expect(pageSource).toContain("window.confirm(");
		expect(pageSource).toContain("prevents future purchases");
		expect(pageSource).toContain("Retired");
		expect(pageSource).toContain('"Retire"');
		expect(pageSource).toContain("props.app.isAdminMember()");
	});

	it("surfaces membership product load failures without retaining stale data", async () => {
		let products: unknown[] = [{ id: "stale-product" }];
		let loading = false;
		let loadError = "";
		globalThis.fetch = (() =>
			Promise.resolve(
				mockJsonResponse({ error: "Shopify unavailable" }, 503),
			)) as typeof fetch;

		const loadMembershipProducts = createMembershipProductsLoader({
			getFirebaseUser: () =>
				({
					getIdToken: () => Promise.resolve("firebase-token"),
				}) as unknown as User,
			getSlug: () => "pafe",
			setIsLoadingMembershipProducts(value: boolean) {
				loading = value;
			},
			setMembershipProducts(value: unknown[]) {
				products = value;
			},
			setMembershipProductsLoadError(value: string) {
				loadError = value;
			},
		});
		await loadMembershipProducts("pafe");

		expect(products).toEqual([]);
		expect(loading).toBe(false);
		expect(loadError).toBe(
			"Membership products are temporarily unavailable. Please try again.",
		);
	});

	it("wires Concerto Repertoire workflow card on AdminHomePage and route in AdminRoutes", async () => {
		const homeSource = await Bun.file(
			new URL("../src/pages/AdminHomePage.tsx", import.meta.url),
		).text();
		const adminRoutesSource = await Bun.file(
			new URL("../src/app/AdminRoutes.tsx", import.meta.url),
		).text();

		expect(homeSource).toContain("buildOrgAdminConcertoRepertoirePath");
		expect(homeSource).toContain("<strong>Concerto Repertoire</strong>");
		const cardSection = homeSource.slice(
			Math.max(
				0,
				homeSource.indexOf("buildOrgAdminConcertoRepertoirePath") - 220,
			),
			homeSource.indexOf("<strong>Concerto Repertoire</strong>") + 120,
		);
		expect(cardSection).toContain("disabled={!props.app.isAdminMember()}");
		expect(cardSection).toContain("!props.app.isAdminMember()");

		expect(adminRoutesSource).toContain('path="/admin/concerto-repertoire"');
		expect(adminRoutesSource).toContain("<Pages.AdminConcertoRepertoirePage");
	});
});
