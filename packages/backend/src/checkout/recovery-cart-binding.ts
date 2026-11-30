import type { ShopifyIntegrationRecord } from "../repo/organization-repository.js";
import type {
	CheckoutCartRecord,
	CheckoutIntentOutcome,
	CheckoutRepository,
	CreateCheckoutIntentInput,
} from "./checkout-repository.js";

export interface CheckoutCartStorefrontBinding {
	shopDomain: string;
	integrationVersion: number;
	verifiedShopGid?: string;
}

export interface BeginRecoveryCartReplacementInput {
	organizationId: string;
	customerId: string;
	sessionId: string;
	staleIntentId: string;
	staleCartReference: string;
	createInput: CreateCheckoutIntentInput;
}

export interface RetireFailedRecoveryIntentInput {
	organizationId: string;
	customerId: string;
	intentId: string;
	idempotencyKey: string;
}

export interface RecoveryCartCheckoutRepository extends CheckoutRepository {
	attachCart(
		input: Parameters<CheckoutRepository["attachCart"]>[0] & {
			storefrontBinding?: CheckoutCartStorefrontBinding;
		},
	): Promise<CheckoutCartRecord>;
	getCartStorefrontBinding?(
		cartReference: string,
		organizationId: string,
	): Promise<CheckoutCartStorefrontBinding | null>;
	beginRecoveryCartReplacement?(
		input: BeginRecoveryCartReplacementInput,
	): Promise<CheckoutIntentOutcome>;
	retireFailedRecoveryIntent?(
		input: RetireFailedRecoveryIntentInput,
	): Promise<void>;
}

/** Extracts the storefront shop binding snapshot from a Shopify integration record. */
export function toCartStorefrontBinding(
	integration: ShopifyIntegrationRecord,
): CheckoutCartStorefrontBinding {
	return {
		shopDomain: integration.storeDomain.toLowerCase(),
		integrationVersion: integration.integrationVersion,
		...(integration.verifiedShopGid
			? { verifiedShopGid: integration.verifiedShopGid }
			: {}),
	};
}

/** Checks whether a bound cart belongs to the same Shopify shop as the current integration. */
export function isSameStorefrontShop(
	cartBinding: CheckoutCartStorefrontBinding | null | undefined,
	integration: ShopifyIntegrationRecord,
): boolean {
	if (!cartBinding) return false;
	if (cartBinding.verifiedShopGid && integration.verifiedShopGid) {
		return cartBinding.verifiedShopGid === integration.verifiedShopGid;
	}
	const boundDomain = cartBinding.shopDomain.toLowerCase();
	if (boundDomain === integration.storeDomain.toLowerCase()) {
		return true;
	}
	return Boolean(
		integration.verifiedShopDomain &&
			boundDomain === integration.verifiedShopDomain.toLowerCase(),
	);
}

/** Safely parses and validates a stored JSONB storefront binding value. */
export function parseCartStorefrontBinding(
	raw: unknown,
): CheckoutCartStorefrontBinding | null {
	if (raw === null || raw === undefined) return null;
	let parsed: unknown = raw;
	if (typeof raw === "string") {
		try {
			parsed = JSON.parse(raw);
		} catch {
			return null;
		}
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		return null;
	}
	const record = parsed as Record<string, unknown>;
	if (
		typeof record.shopDomain !== "string" ||
		record.shopDomain.trim().length === 0 ||
		typeof record.integrationVersion !== "number" ||
		!Number.isFinite(record.integrationVersion)
	) {
		return null;
	}
	if (
		record.verifiedShopGid !== undefined &&
		typeof record.verifiedShopGid !== "string"
	) {
		return null;
	}
	return {
		shopDomain: record.shopDomain,
		integrationVersion: record.integrationVersion,
		...(record.verifiedShopGid
			? { verifiedShopGid: record.verifiedShopGid }
			: {}),
	};
}
