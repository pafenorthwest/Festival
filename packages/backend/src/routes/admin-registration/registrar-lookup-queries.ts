import type {
	ClassRegistrationState,
	RegistrarEvidenceCategory,
	RegistrarLookupEntryDto,
	RegistrarLookupPaymentEvidenceSection,
	RegistrarLookupRegistrationSection,
} from "@festival/common";
import { sql } from "bun";

interface RegistrarRegistrationLookupRow {
	id: string;
	state: string;
	festival_id: string;
	festival_short_name: string;
	festival_name: string;
	festival_class_id: string;
	class_name: string;
	child_id: string;
	child_name: string;
	parent_customer_id: string;
	parent_name: string | null;
	parent_email: string | null;
	queued_at: string | Date | null;
	offered_at: string | Date | null;
	registered_at: string | Date | null;
	withdrawn_at: string | Date | null;
	discarded_at: string | Date | null;
	r_checkout_intent_id: string | null;
	r_shopify_order_gid: string | null;
	r_paid_amount_cents: number | string | null;
	r_paid_currency_code: string | null;
	r_admitted_cart_reference: string | null;
	ci_id: string | null;
	ci_correlation_id: string | null;
	ci_cart_reference: string | null;
	ci_status: string | null;
	ci_expires_at: string | Date | null;
	ci_amount: string | null;
	ci_currency_code: string | null;
	sop_order_gid: string | null;
	sop_fully_paid_at: string | Date | null;
	sop_currency_code: string | null;
}

interface RegistrarDirectCheckoutRow {
	ci_id: string;
	ci_correlation_id: string;
	ci_cart_reference: string | null;
	ci_status: string;
	ci_expires_at: string | Date;
	amount: string | null;
	currency_code: string | null;
	sop_order_gid: string | null;
	sop_fully_paid_at: string | Date | null;
	sop_currency_code: string | null;
}

function toIsoOrNull(value: string | Date | null): string | null {
	if (value === null || value === undefined) return null;
	return value instanceof Date ? value.toISOString() : String(value);
}

function escapeLikePattern(query: string): string {
	return `%${query.toLowerCase().replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
}

function formatSafeOrderReference(
	shopifyOrderGid: string | null,
): string | null {
	const trimmed = shopifyOrderGid?.trim();
	if (!trimmed) return null;
	const tail = trimmed.split("/").pop() ?? trimmed;
	const suffix = tail.length > 8 ? tail.slice(-8) : tail;
	return `ORD-${suffix}`;
}

function formatSafeCheckoutReference(
	cartReference: string | null,
	correlationId: string | null,
	checkoutIntentId: string | null,
): string | null {
	const cart = cartReference?.trim();
	if (cart) return cart;
	const corr = correlationId?.trim();
	if (corr) return corr.length > 16 ? corr.slice(0, 16) : corr;
	const id = checkoutIntentId?.trim();
	if (id) return `CHK-${id.slice(0, 8)}`;
	return null;
}

function parseAmountCents(amount: string | null): number | null {
	if (!amount) return null;
	const numeric = Number(amount);
	return Number.isFinite(numeric) ? Math.round(numeric * 100) : null;
}

function isCheckoutExpired(
	status: string | null,
	expiresAt: string | Date | null,
): boolean {
	if (status === "expired") return true;
	if (!expiresAt) return false;
	const ms =
		expiresAt instanceof Date
			? expiresAt.getTime()
			: Date.parse(String(expiresAt));
	return Number.isFinite(ms) && ms <= Date.now();
}

function classifyStaleCheckout(input: {
	ciStatus: string | null;
	ciExpiresAt: string | Date | null;
	orderGid: string | null;
	verificationTime: string | null;
}): { isStaleOrUnverifiable: boolean; staleReason: string | null } {
	if (input.ciStatus === "needs_review") {
		return {
			isStaleOrUnverifiable: true,
			staleReason: "Checkout requires manual review.",
		};
	}
	if (input.orderGid && !input.verificationTime) {
		return {
			isStaleOrUnverifiable: true,
			staleReason:
				"Linked order projection is missing a verified payment timestamp.",
		};
	}
	if (!input.verificationTime) {
		if (
			input.ciStatus === "expired" ||
			((input.ciStatus === "creating" ||
				input.ciStatus === "ready" ||
				input.ciStatus === "checkout_started") &&
				isCheckoutExpired(input.ciStatus, input.ciExpiresAt))
		) {
			return {
				isStaleOrUnverifiable: true,
				staleReason: "Checkout expired without verified payment.",
			};
		}
		if (input.ciStatus === "failed" || input.ciStatus === "rejected") {
			return {
				isStaleOrUnverifiable: true,
				staleReason:
					"Checkout failed or was rejected before payment verification.",
			};
		}
		if (input.ciStatus === "superseded") {
			return {
				isStaleOrUnverifiable: true,
				staleReason: "Checkout was superseded by a newer attempt.",
			};
		}
	}
	return { isStaleOrUnverifiable: false, staleReason: null };
}

function buildPaymentEvidence(input: {
	state: ClassRegistrationState | null;
	orderGid: string | null;
	verificationTime: string | null;
	cartReference: string | null;
	correlationId: string | null;
	checkoutIntentId: string | null;
	ciStatus: string | null;
	ciExpiresAt: string | Date | null;
	paidAmountCents: number | null;
	paidCurrencyCode: string | null;
}): RegistrarLookupPaymentEvidenceSection {
	const hasVerifiedPayment = input.verificationTime !== null;
	const hasCheckoutOrOrder =
		input.checkoutIntentId !== null ||
		input.orderGid !== null ||
		input.correlationId !== null;
	const { isStaleOrUnverifiable, staleReason } = classifyStaleCheckout({
		ciStatus: input.ciStatus,
		ciExpiresAt: input.ciExpiresAt,
		orderGid: input.orderGid,
		verificationTime: input.verificationTime,
	});

	let evidenceCategory: RegistrarEvidenceCategory;
	let statusLabel: string;
	if (input.state === "registered") {
		evidenceCategory = "completed_registration";
		statusLabel = hasVerifiedPayment
			? "Completed registration (payment verified)"
			: "Completed registration";
	} else if (input.state === "withdrawn") {
		evidenceCategory = "withdrawn_history";
		statusLabel = hasVerifiedPayment
			? "Withdrawn (payment history preserved)"
			: "Withdrawn";
	} else if (hasVerifiedPayment) {
		evidenceCategory = "verified_payment_awaiting_registration";
		statusLabel = "Verified payment awaiting registration";
	} else if (hasCheckoutOrOrder) {
		evidenceCategory = "unresolved_checkout";
		statusLabel = isStaleOrUnverifiable
			? "Unresolved checkout (stale or unverifiable)"
			: "Unresolved checkout (in progress)";
	} else {
		evidenceCategory = "no_linked_order";
		statusLabel = "No linked order";
	}

	return {
		evidenceCategory,
		verificationTime: input.verificationTime,
		safeOrderReference: formatSafeOrderReference(input.orderGid),
		safeCheckoutReference: formatSafeCheckoutReference(
			input.cartReference,
			input.correlationId,
			input.checkoutIntentId,
		),
		paidAmountCents: input.paidAmountCents,
		paidCurrencyCode: input.paidCurrencyCode,
		isStaleOrUnverifiable,
		staleReason,
		statusLabel,
	};
}

function mapRegistrationLookupRow(
	row: RegistrarRegistrationLookupRow,
): RegistrarLookupEntryDto {
	const state = row.state as ClassRegistrationState;
	const registration: RegistrarLookupRegistrationSection = {
		id: row.id,
		state,
		festivalId: row.festival_id,
		festivalShortName: row.festival_short_name,
		festivalName: row.festival_name,
		festivalClassId: row.festival_class_id,
		className: row.class_name,
		childId: row.child_id,
		childName: row.child_name,
		parentCustomerId: row.parent_customer_id,
		parentName: row.parent_name?.trim() || row.parent_email || "Parent",
		parentEmail: row.parent_email,
		queuedAt: toIsoOrNull(row.queued_at),
		offeredAt: toIsoOrNull(row.offered_at),
		registeredAt: toIsoOrNull(row.registered_at),
		withdrawnAt: toIsoOrNull(row.withdrawn_at),
		discardedAt: toIsoOrNull(row.discarded_at),
	};
	const verificationTime = toIsoOrNull(row.sop_fully_paid_at);
	const orderGid = row.r_shopify_order_gid ?? row.sop_order_gid;
	const paidAmountCents =
		row.r_paid_amount_cents !== null
			? Number(row.r_paid_amount_cents)
			: verificationTime
				? parseAmountCents(row.ci_amount)
				: null;
	const paidCurrencyCode =
		row.r_paid_currency_code ??
		row.sop_currency_code ??
		(verificationTime ? row.ci_currency_code : null);

	return {
		registration,
		paymentEvidence: buildPaymentEvidence({
			state,
			orderGid,
			verificationTime,
			cartReference: row.r_admitted_cart_reference ?? row.ci_cart_reference,
			correlationId: row.ci_correlation_id,
			checkoutIntentId: row.r_checkout_intent_id ?? row.ci_id,
			ciStatus: row.ci_status,
			ciExpiresAt: row.ci_expires_at,
			paidAmountCents,
			paidCurrencyCode,
		}),
	};
}

function mapDirectCheckoutRow(
	row: RegistrarDirectCheckoutRow,
): RegistrarLookupEntryDto {
	const verificationTime = toIsoOrNull(row.sop_fully_paid_at);
	return {
		registration: null,
		paymentEvidence: buildPaymentEvidence({
			state: null,
			orderGid: row.sop_order_gid,
			verificationTime,
			cartReference: row.ci_cart_reference,
			correlationId: row.ci_correlation_id,
			checkoutIntentId: row.ci_id,
			ciStatus: row.ci_status,
			ciExpiresAt: row.ci_expires_at,
			paidAmountCents: verificationTime ? parseAmountCents(row.amount) : null,
			paidCurrencyCode:
				row.sop_currency_code ?? (verificationTime ? row.currency_code : null),
		}),
	};
}

export async function queryRegistrarLookupEntries(
	schema: string,
	organizationId: string,
	festivalId: string,
	query: string,
): Promise<RegistrarLookupEntryDto[]> {
	const pattern = escapeLikePattern(query);
	const [registrationRows, directRows] = await Promise.all([
		sql.unsafe(
			`SELECT r.id,
					r.state,
					r.festival_id,
					f.short_name AS festival_short_name,
					f.name AS festival_name,
					r.festival_class_id,
					fc.display_name AS class_name,
					r.child_id,
					ch.display_name AS child_name,
					r.parent_customer_id,
					p.name AS parent_name,
					p.email AS parent_email,
					r.queued_at,
					r.offered_at,
					r.registered_at,
					r.withdrawn_at,
					r.discarded_at,
					r.checkout_intent_id AS r_checkout_intent_id,
					r.shopify_order_gid AS r_shopify_order_gid,
					r.paid_amount_cents AS r_paid_amount_cents,
					r.paid_currency_code AS r_paid_currency_code,
					r.admitted_cart_reference AS r_admitted_cart_reference,
					ci.id AS ci_id,
					ci.correlation_id AS ci_correlation_id,
					ci.cart_reference AS ci_cart_reference,
					ci.status AS ci_status,
					ci.expires_at AS ci_expires_at,
					ci.amount AS ci_amount,
					ci.currency_code AS ci_currency_code,
					sop.shopify_order_gid AS sop_order_gid,
					sop.fully_paid_at AS sop_fully_paid_at,
					sop.currency_code AS sop_currency_code
			 FROM ${schema}.class_registrations r
			 INNER JOIN ${schema}.festivals f
			   ON f.id = r.festival_id
			  AND f.organization_id = r.organization_id
			 INNER JOIN ${schema}.festival_class_configurations fc
			   ON fc.id = r.festival_class_id
			  AND fc.organization_id = r.organization_id
			 INNER JOIN ${schema}.festival_children ch
			   ON ch.id = r.child_id
			  AND ch.organization_id = r.organization_id
			 INNER JOIN ${schema}.festival_customers p
			   ON p.id = r.parent_customer_id
			  AND p.organization_id = r.organization_id
			 LEFT JOIN LATERAL (
				SELECT ci_inner.id,
					   ci_inner.correlation_id,
					   ci_inner.cart_reference,
					   ci_inner.status,
					   ci_inner.expires_at,
					   COALESCE(cil_inner.amount, ci_inner.amount) AS amount,
					   COALESCE(cil_inner.currency_code, ci_inner.currency_code) AS currency_code
				FROM ${schema}.checkout_intents ci_inner
				LEFT JOIN ${schema}.checkout_intent_lines cil_inner
				  ON cil_inner.checkout_intent_id = ci_inner.id
				 AND (
					cil_inner.id = r.checkout_intent_line_id
					OR cil_inner.class_registration_id = r.id
				 )
				WHERE ci_inner.organization_id = r.organization_id
				  AND (
					(r.checkout_intent_id IS NOT NULL AND ci_inner.id = r.checkout_intent_id)
					OR cil_inner.class_registration_id = r.id
				  )
				ORDER BY ci_inner.created_at DESC
				LIMIT 1
			 ) ci ON TRUE
			 LEFT JOIN LATERAL (
				SELECT sop_inner.shopify_order_gid,
					   sop_inner.fully_paid_at,
					   sop_inner.currency_code
				FROM ${schema}.shopify_order_projections sop_inner
				WHERE sop_inner.organization_id = r.organization_id
				  AND (
					(r.shopify_order_gid IS NOT NULL AND sop_inner.shopify_order_gid = r.shopify_order_gid)
					OR (ci.correlation_id IS NOT NULL AND sop_inner.correlation_id = ci.correlation_id)
				  )
				ORDER BY (sop_inner.fully_paid_at IS NOT NULL) DESC, sop_inner.updated_at DESC
				LIMIT 1
			 ) sop ON TRUE
			 WHERE r.organization_id = $1
			   AND r.festival_id = $2
			   AND (
				 LOWER(COALESCE(p.email, '')) LIKE $3 ESCAPE '\\'
				 OR LOWER(COALESCE(ch.display_name, '')) LIKE $3 ESCAPE '\\'
			   )
			   AND (
				 r.state IN ('waitlist', 'available_for_registration', 'registered', 'withdrawn')
				 OR r.checkout_intent_id IS NOT NULL
				 OR r.shopify_order_gid IS NOT NULL
				 OR ci.id IS NOT NULL
				 OR sop.shopify_order_gid IS NOT NULL
			   )
			 ORDER BY r.updated_at DESC, r.id ASC`,
			[organizationId, festivalId, pattern],
		) as Promise<RegistrarRegistrationLookupRow[]>,
		sql.unsafe(
			`SELECT ci.id AS ci_id,
					ci.correlation_id AS ci_correlation_id,
					ci.cart_reference AS ci_cart_reference,
					ci.status AS ci_status,
					ci.expires_at AS ci_expires_at,
					COALESCE(cil.amount, ci.amount) AS amount,
					COALESCE(cil.currency_code, ci.currency_code) AS currency_code,
					sop.shopify_order_gid AS sop_order_gid,
					sop.fully_paid_at AS sop_fully_paid_at,
					sop.currency_code AS sop_currency_code
			 FROM ${schema}.checkout_intents ci
			 LEFT JOIN ${schema}.checkout_intent_lines cil
			   ON cil.checkout_intent_id = ci.id
			  AND cil.line_type = 'class_entry'
			 INNER JOIN ${schema}.festival_class_configurations fc
			   ON fc.id = COALESCE(cil.festival_class_id, ci.festival_class_id)
			  AND fc.organization_id = ci.organization_id
			  AND fc.festival_id = $2
			 INNER JOIN ${schema}.festival_customers p
			   ON p.id = ci.customer_id
			  AND p.organization_id = ci.organization_id
			 LEFT JOIN ${schema}.festival_children ch
			   ON ch.id = COALESCE(cil.child_id, ci.child_id)
			  AND ch.organization_id = ci.organization_id
			 LEFT JOIN LATERAL (
				SELECT sop_inner.shopify_order_gid,
					   sop_inner.fully_paid_at,
					   sop_inner.currency_code
				FROM ${schema}.shopify_order_projections sop_inner
				WHERE sop_inner.organization_id = ci.organization_id
				  AND sop_inner.correlation_id = ci.correlation_id
				ORDER BY (sop_inner.fully_paid_at IS NOT NULL) DESC, sop_inner.updated_at DESC
				LIMIT 1
			 ) sop ON TRUE
			 WHERE ci.organization_id = $1
			   AND ci.intent_type = 'class_entry'
			   AND (
				 LOWER(COALESCE(p.email, '')) LIKE $3 ESCAPE '\\'
				 OR LOWER(COALESCE(ch.display_name, '')) LIKE $3 ESCAPE '\\'
			   )
			   AND cil.class_registration_id IS NULL
			   AND NOT EXISTS (
				 SELECT 1
				 FROM ${schema}.class_registrations cr
				 WHERE cr.organization_id = ci.organization_id
				   AND (
					 (cil.id IS NOT NULL AND cr.checkout_intent_line_id = cil.id)
					 OR (
					   cil.id IS NULL
					   AND (
						 cr.checkout_intent_id = ci.id
						 OR (sop.shopify_order_gid IS NOT NULL AND cr.shopify_order_gid = sop.shopify_order_gid)
					   )
					 )
				   )
			   )
			 ORDER BY ci.created_at DESC, ci.id ASC`,
			[organizationId, festivalId, pattern],
		) as Promise<RegistrarDirectCheckoutRow[]>,
	]);

	return [
		...registrationRows.map(mapRegistrationLookupRow),
		...directRows.map(mapDirectCheckoutRow),
	];
}
