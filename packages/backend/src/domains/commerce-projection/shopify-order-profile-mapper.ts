import type { ShopifyOrderCustomerProfile } from "./shopify-types.js";

export interface ShopifyOrderCustomerContactNode {
	firstName?: string | null;
	lastName?: string | null;
	email?: string | null;
	phone?: string | null;
	defaultAddress?: ShopifyOrderAddressNode | null;
}

export interface ShopifyOrderAddressNode {
	firstName?: string | null;
	lastName?: string | null;
	name?: string | null;
	phone?: string | null;
	address1?: string | null;
	address2?: string | null;
	city?: string | null;
	province?: string | null;
	zip?: string | null;
	countryCodeV2?: string | null;
}

export interface ShopifyOrderContactNode {
	email?: string | null;
	phone?: string | null;
	billingAddress?: ShopifyOrderAddressNode | null;
}

function optionalCustomerText(value: unknown, limit = 255): string | undefined {
	if (typeof value !== "string") return undefined;
	const normalized = value.trim();
	return normalized && normalized.length <= limit ? normalized : undefined;
}

export function mapMailingAddress(
	address: ShopifyOrderAddressNode | null | undefined,
) {
	const line1 = optionalCustomerText(address?.address1, 512);
	const city = optionalCustomerText(address?.city);
	const region = optionalCustomerText(address?.province);
	const postalCode = optionalCustomerText(address?.zip);
	const countryCode = optionalCustomerText(
		address?.countryCodeV2,
	)?.toUpperCase();
	const line2 = optionalCustomerText(address?.address2, 512);
	if (
		!line1 ||
		!city ||
		!region ||
		!postalCode ||
		!countryCode ||
		!/^[A-Z]{2}$/.test(countryCode)
	) {
		return undefined;
	}
	return {
		line1,
		...(line2 ? { line2 } : {}),
		city,
		region,
		postalCode,
		countryCode,
	};
}

function extractContactName(
	source:
		| {
				firstName?: string | null;
				lastName?: string | null;
				name?: string | null;
		  }
		| null
		| undefined,
): string | undefined {
	if (!source) return undefined;
	const parts = [
		optionalCustomerText(source.firstName),
		optionalCustomerText(source.lastName),
	].filter(Boolean);
	return parts.join(" ") || optionalCustomerText(source.name);
}

function firstValidEmail(
	candidates: readonly (string | null | undefined)[],
): string | undefined {
	for (const candidate of candidates) {
		const email = optionalCustomerText(candidate)?.toLowerCase();
		if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return email;
	}
	return undefined;
}

function firstValidPhone(
	candidates: readonly (string | null | undefined)[],
): string | undefined {
	for (const candidate of candidates) {
		const phone = optionalCustomerText(candidate, 31);
		if (phone && /^\+?[0-9][0-9 ().-]{5,30}$/.test(phone)) return phone;
	}
	return undefined;
}

export function mapOrderCustomerProfile(
	customer: ShopifyOrderCustomerContactNode | null | undefined,
	shippingAddress: ShopifyOrderAddressNode | null | undefined,
	orderContact?: ShopifyOrderContactNode,
): ShopifyOrderCustomerProfile | null {
	const name =
		extractContactName(customer) ??
		extractContactName(shippingAddress) ??
		extractContactName(orderContact?.billingAddress) ??
		extractContactName(customer?.defaultAddress);
	const email = firstValidEmail([orderContact?.email, customer?.email]);
	const phone = firstValidPhone([
		orderContact?.phone,
		shippingAddress?.phone,
		orderContact?.billingAddress?.phone,
		customer?.phone,
		customer?.defaultAddress?.phone,
	]);
	const mailingAddress =
		mapMailingAddress(shippingAddress) ??
		mapMailingAddress(orderContact?.billingAddress) ??
		mapMailingAddress(customer?.defaultAddress);
	if (!name && !email && !phone && !mailingAddress) return null;
	return {
		...(name ? { name } : {}),
		...(email ? { email } : {}),
		...(phone ? { phone } : {}),
		...(mailingAddress ? { mailingAddress } : {}),
	};
}
