import type { AppError } from "@festival/common";
import { sql } from "bun";
import { validateCheckoutSchemaName } from "../domains/class-checkout/checkout-intent-helpers.js";
import { attachCartTx } from "../domains/class-checkout/checkout-intent-queries.js";
import { PostgresCheckoutRepository as DomainPostgresCheckoutRepository } from "../domains/class-checkout/checkout-intent-repository.js";
import type {
	CheckoutCartRecord,
	CheckoutIntentOutcome,
	ClassCheckoutClaim,
} from "../domains/class-checkout/index.js";
import {
	beginRecoveryCartReplacementTx,
	getCartStorefrontBindingQuery,
	retireFailedRecoveryIntentTx,
	setCartStorefrontBindingTx,
} from "./postgres-recovery-cart-queries.js";
import type {
	BeginRecoveryCartReplacementInput,
	CheckoutCartStorefrontBinding,
	RecoveryCartCheckoutRepository,
	RetireFailedRecoveryIntentInput,
} from "./recovery-cart-binding.js";

export class PostgresCheckoutRepository
	extends DomainPostgresCheckoutRepository
	implements RecoveryCartCheckoutRepository
{
	private readonly recoverySchema: string;
	private readonly recoveryNow: () => Date;

	constructor(schema: string, now: () => Date = () => new Date()) {
		super(schema, now);
		this.recoverySchema = validateCheckoutSchemaName(schema);
		this.recoveryNow = now;
	}

	override async attachCart(
		input: Omit<CheckoutCartRecord, "reference" | "createdAtIso" | "status"> & {
			intentId: string;
			capacityCheck?: () => Promise<AppError | null>;
			executionClaim?: ClassCheckoutClaim;
			storefrontBinding?: CheckoutCartStorefrontBinding;
		},
	): Promise<CheckoutCartRecord> {
		const { storefrontBinding, ...attachInput } = input;
		return sql.begin(async (tx) => {
			const cart = await attachCartTx(tx, this.recoverySchema, attachInput);
			if (storefrontBinding) {
				await setCartStorefrontBindingTx(
					tx,
					this.recoverySchema,
					cart.reference,
					storefrontBinding,
				);
			}
			return cart;
		});
	}

	async getCartStorefrontBinding(
		cartReference: string,
		organizationId: string,
	): Promise<CheckoutCartStorefrontBinding | null> {
		return getCartStorefrontBindingQuery(
			sql,
			this.recoverySchema,
			cartReference,
			organizationId,
		);
	}

	async beginRecoveryCartReplacement(
		input: BeginRecoveryCartReplacementInput,
	): Promise<CheckoutIntentOutcome> {
		const nowIso = this.recoveryNow().toISOString();
		return sql.begin((tx) =>
			beginRecoveryCartReplacementTx(tx, this.recoverySchema, input, nowIso),
		);
	}

	async retireFailedRecoveryIntent(
		input: RetireFailedRecoveryIntentInput,
	): Promise<void> {
		await sql.begin((tx) =>
			retireFailedRecoveryIntentTx(tx, this.recoverySchema, input),
		);
	}
}
