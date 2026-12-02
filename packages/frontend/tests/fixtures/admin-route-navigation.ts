import { mock } from "bun:test";
import assert from "node:assert/strict";
import {
	buildOrgAdminCheckoutRecoveryPath,
	buildOrgAdminConcertoRepertoirePath,
	buildOrgAdminRoomsPath,
	buildOrgPath,
} from "../../src/lib/routePaths.js";

const solid = await import("solid-js/dist/solid.js");
mock.module("solid-js", () => solid);

const [pathname, setPathname] = solid.createSignal("/");
mock.module("@solidjs/router", () => ({
	useLocation: () => ({
		get pathname() {
			return pathname();
		},
	}),
	useNavigate: () => setPathname,
}));
mock.module("../../src/app/useFestivalLifecycle.js", () => ({
	useFestivalLifecycle: () => {},
}));

const { useFestivalAppController } = await import(
	"../../src/app/useFestivalAppController.js"
);

solid.createRoot((dispose) => {
	try {
		const app = useFestivalAppController();
		assert.equal(app.slug, "");

		const slug = "pafe";
		const adminPath = buildOrgPath(slug);
		const destinations = [
			[
				buildOrgAdminCheckoutRecoveryPath,
				"checkout-recovery",
				"Checkout Recovery",
			],
			[buildOrgAdminRoomsPath, "rooms", "Rooms"],
			[
				buildOrgAdminConcertoRepertoirePath,
				"concerto-repertoire",
				"Concerto Repertoire",
			],
		] as const;

		for (const [buildPath, segment, heading] of destinations) {
			app.navigate(adminPath);
			assert.equal(app.slug, slug);
			app.navigate(buildPath(app.slug));
			assert.equal(pathname(), `${adminPath}/${segment}`);
			assert.equal(app.isAdminSubRoute(), true);
			assert.equal(app.adminBreadcrumb(), `Admin > ${heading}`);
		}
	} finally {
		dispose();
	}
});
