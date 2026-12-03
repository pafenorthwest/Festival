import { Route, useParams } from "@solidjs/router";
import { createMemo, type JSX, Show } from "solid-js";
import {
	AdminCommerceProvider,
	useAdminCommerce,
} from "../domains/admin-commerce/AdminCommerceContext.js";
import { AdminOrgProvider } from "../domains/admin-org/AdminOrgContext.js";
import { CatalogRepertoireProvider } from "../domains/catalog/CatalogRepertoireContext.js";
import { TeacherDirectoryProvider } from "../domains/directory/TeacherDirectoryContext.js";
import { ClassRegistrationProvider } from "../domains/registration/ClassRegistrationContext.js";
import { VolunteersProvider } from "../domains/volunteers/VolunteersContext.js";
import { useFestivalShell } from "./FestivalShellContext.js";
import * as Pages from "./lazyPages.js";

type Shell = ReturnType<typeof useFestivalShell>;

function useOrgScope() {
	const p = useParams();
	return createMemo(() => ({ slug: p.slug ?? "" }), undefined, {
		equals: (prev, next) => prev.slug === next.slug,
	});
}

function useFestivalScope() {
	const p = useParams();
	return createMemo(
		() => ({ slug: p.slug ?? "", festivalSlug: p.festivalSlug ?? "" }),
		undefined,
		{
			equals: (prev, next) =>
				prev.slug === next.slug && prev.festivalSlug === next.festivalSlug,
		},
	);
}

const withOrg = (render: (slug: string, app: Shell) => JSX.Element) => () => {
	const scope = useOrgScope();
	const app = useFestivalShell();
	return (
		<Show when={scope()} keyed>
			{({ slug }) => render(slug, app)}
		</Show>
	);
};

const withFestival =
	(render: (slug: string, festivalSlug: string, app: Shell) => JSX.Element) =>
	() => {
		const scope = useFestivalScope();
		const app = useFestivalShell();
		return (
			<Show when={scope()} keyed>
				{({ slug, festivalSlug }) => render(slug, festivalSlug, app)}
			</Show>
		);
	};

export const withDir = (render: (slug: string, app: Shell) => JSX.Element) =>
	withOrg((slug, app) => (
		<TeacherDirectoryProvider slug={slug}>
			{render(slug, app)}
		</TeacherDirectoryProvider>
	));

export const withVol = (
	render: (slug: string, festivalSlug: string, app: Shell) => JSX.Element,
) =>
	withFestival((slug, festivalSlug, app) => (
		<VolunteersProvider slug={slug}>
			{render(slug, festivalSlug, app)}
		</VolunteersProvider>
	));

export const withCat = (
	render: (slug: string, festivalSlug: string, app: Shell) => JSX.Element,
) =>
	withFestival((slug, festivalSlug, app) => (
		<CatalogRepertoireProvider>
			{render(slug, festivalSlug, app)}
		</CatalogRepertoireProvider>
	));

export const withCom = (render: (slug: string, app: Shell) => JSX.Element) =>
	withOrg((slug, app) => (
		<AdminCommerceProvider slug={slug}>
			{render(slug, app)}
		</AdminCommerceProvider>
	));

function AdminMembershipsInner(props: { app: Shell; slug: string }) {
	const commerce = useAdminCommerce();
	return (
		<TeacherDirectoryProvider
			slug={props.slug}
			shopifyPrerequisiteMet={commerce.shopifyPrerequisiteMet}
		>
			<Pages.AdminMembershipProductsPage app={props.app} />
		</TeacherDirectoryProvider>
	);
}

export function adminRoutes() {
	return (
		<>
			<Route
				path="/admin"
				component={withVol((_s, _f, app) => <Pages.AdminHomePage app={app} />)}
			/>
			<Route
				path="/admin/users"
				component={() => {
					const app = useFestivalShell();
					return (
						<AdminOrgProvider>
							<Pages.AdminUsersPage app={app} />
						</AdminOrgProvider>
					);
				}}
			/>
			<Route
				path="/admin/divisions"
				component={() => {
					const app = useFestivalShell();
					return (
						<AdminOrgProvider>
							<Pages.AdminDivisionsPage app={app} />
						</AdminOrgProvider>
					);
				}}
			/>
			<Route
				path="/admin/settings"
				component={() => {
					const app = useFestivalShell();
					return <Pages.AdminSettingsPage app={app} />;
				}}
			/>
			<Route
				path="/admin/integrations"
				component={withCom((_s, app) => (
					<Pages.AdminIntegrationsPage app={app} />
				))}
			/>
			<Route
				path="/admin/memberships"
				component={withCom((slug, app) => (
					<AdminMembershipsInner app={app} slug={slug} />
				))}
			/>
			<Route
				path="/admin/festivals"
				component={withCat((_s, _f, app) => (
					<Pages.AdminFestivalsPage app={app} />
				))}
			/>
			<Route
				path={["/admin/roster", "/admin/accompanists"]}
				component={withDir((_s, app) => <Pages.AdminRosterPage app={app} />)}
			/>
			<Route
				path="/admin/volunteers"
				component={withVol((slug, _f, app) => (
					<Pages.VolunteerRolesPage app={app} slug={slug} />
				))}
			/>
			<Route
				path="/admin/rooms"
				component={withCat((slug, _f, app) => (
					<Pages.AdminRoomsPage app={app} slug={slug} />
				))}
			/>
			<Route
				path="/admin/concerto-repertoire"
				component={withOrg((slug, app) => (
					<Pages.AdminConcertoRepertoirePage app={app} slug={slug} />
				))}
			/>
			<Route
				path="/admin/checkout-recovery"
				component={withFestival((slug, festivalSlug, app) => (
					<ClassRegistrationProvider slug={slug} festivalSlug={festivalSlug}>
						<Pages.AdminCheckoutRecoveryPage app={app} />
					</ClassRegistrationProvider>
				))}
			/>
			<Route
				path={["/music-review", "/admin/music-review"]}
				component={withCat((slug, _f, app) => (
					<Pages.MusicReviewPage app={app} slug={slug} />
				))}
			/>
			<Route
				path="/billing"
				component={withCom((slug, app) => (
					<Pages.BillingReconciliationPage app={app} slug={slug} />
				))}
			/>
			<Route
				path={["/communications", "/admin/communications"]}
				component={withVol((slug, _f, app) => (
					<Pages.CommunicationTemplatesPage app={app} slug={slug} />
				))}
			/>
			<Route
				path="/festival/:festivalSlug/registrar/lookup"
				component={withFestival((slug, festivalSlug, app) => (
					<Pages.RegistrarLookupPage
						app={app}
						slug={slug}
						festivalSlug={festivalSlug}
					/>
				))}
			/>
		</>
	);
}
