import { describe, expect, it } from "bun:test";
import { createPhase2Fixture } from "./phase2-checkout-payment-fixture.js";

describe("class-checkout registration policy duplicate blocking", () => {
	it("blocks checkout when classRegistrationId is omitted and child holds an available_for_registration record", async () => {
		const f = await createPhase2Fixture();
		const cls = await f.addClass({
			displayName: "Offered Duplicate Block",
			capacity: 5,
		});
		const promoted = await f.createPromotedReg(cls);

		await expect(f.startCheckout([f.makeLine(cls)])).rejects.toMatchObject({
			status: 409,
			code: "already_registered",
		});

		const linked = await f.startCheckout([
			f.makeLine(cls, { classRegistrationId: promoted.registration.id }),
		]);
		expect(linked.checkoutUrl).toContain("/checkouts/");
	});
});
