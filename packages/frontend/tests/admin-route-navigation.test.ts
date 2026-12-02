import { expect, it } from "bun:test";
import { fileURLToPath } from "node:url";

it("keeps the organization slug and admin heading after client-side navigation", async () => {
	const fixture = fileURLToPath(
		new URL("./fixtures/admin-route-navigation.ts", import.meta.url),
	);
	const process = Bun.spawn([Bun.which("bun") ?? "bun", fixture], {
		stdout: "ignore",
		stderr: "pipe",
	});
	const [code, errors] = await Promise.all([
		process.exited,
		new Response(process.stderr).text(),
	]);
	expect(errors).toBe("");
	expect(code).toBe(0);
});
