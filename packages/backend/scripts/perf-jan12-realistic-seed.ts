import { randomUUID } from "node:crypto";
import { sql } from "bun";
import type { composeAppDependencies } from "../src/app.js";
import {
	SHOPIFY_CUSTOMER_TOKENS_PURPOSE,
	type ShopifySecretKeyring,
} from "../src/shopify/encryption.js";
import { type BurstUser, TOTAL_USERS } from "./perf-prelaunch-burst-seed.js";

export const EXTRA_USER_COUNT = 100;

export async function seedExtraUsersAndWaitlistClass(
	schema: string,
	deps: Awaited<ReturnType<typeof composeAppDependencies>>,
	keyring: ShopifySecretKeyring,
	orgId: string,
	festivalId: string,
	divisionId: string,
) {
	const now = new Date();
	const validUntil = new Date(now.getTime() + 60 * 86_400_000).toISOString();
	const extraUsers: BurstUser[] = [];
	const custIds: string[] = [];
	const custGids: string[] = [];
	const custNames: string[] = [];
	const custEmails: string[] = [];
	const childIds: string[] = [];
	const childNames: string[] = [];
	const snapIds: string[] = [];
	const sessIds: string[] = [];
	const encTokens: string[] = [];
	const csrfTokens: string[] = [];

	for (let i = 0; i <= EXTRA_USER_COUNT; i += 1) {
		const isFiller = i === EXTRA_USER_COUNT;
		const idx = TOTAL_USERS + i;
		const tag = isFiller ? "waitlist-filler" : String(idx).padStart(4, "0");
		const customerId = `burst-cust-${tag}`;
		const childId = `burst-child-${tag}`;
		const sessionId = `burst-sess-${tag}`;
		const csrfToken = `burst-csrf-${tag}`;
		custIds.push(customerId);
		custGids.push(`gid://shopify/Customer/${customerId}`);
		custNames.push(`Burst User ${tag}`);
		custEmails.push(`user.${tag}@burst.test`);
		childIds.push(childId);
		childNames.push(`Performer ${tag}`);
		snapIds.push(`burst-snap-${tag}`);
		sessIds.push(sessionId);
		csrfTokens.push(csrfToken);
		encTokens.push(
			keyring.encrypt(
				JSON.stringify({
					accessToken: `tok-${tag}`,
					refreshToken: `ref-${tag}`,
					idToken: `id-${tag}`,
					accessExpiresAtIso: "2035-01-01T00:00:00.000Z",
					issuer: "https://shopify.com/authentication/shop",
				}),
				{ organizationId: orgId, purpose: SHOPIFY_CUSTOMER_TOKENS_PURPOSE },
			),
		);
		if (!isFiller) {
			extraUsers.push({ idx, customerId, childId, sessionId, csrfToken });
		}
	}

	await sql.unsafe(
		`INSERT INTO ${schema}.festival_customers (id, organization_id, shopify_customer_gid, name, email, phone, created_at, updated_at)
		 SELECT id, $1, gid, name, email, '+15555550199', NOW(), NOW()
		 FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[]) AS t(id, gid, name, email)`,
		[
			orgId,
			sql.array(custIds, "text"),
			sql.array(custGids, "text"),
			sql.array(custNames, "text"),
			sql.array(custEmails, "text"),
		],
	);
	await sql.unsafe(
		`INSERT INTO ${schema}.festival_children (id, organization_id, parent_customer_id, display_name, created_at)
		 SELECT cid, $1, pid, cname, NOW()
		 FROM UNNEST($2::text[], $3::text[], $4::text[]) AS t(cid, pid, cname)`,
		[
			orgId,
			sql.array(childIds, "text"),
			sql.array(custIds, "text"),
			sql.array(childNames, "text"),
		],
	);
	await sql.unsafe(
		`INSERT INTO ${schema}.festival_child_age_snapshots (id, child_id, organization_id, age, created_at, valid_until)
		 SELECT sid, cid, $1, 12, $2::timestamptz, $3::timestamptz
		 FROM UNNEST($4::text[], $5::text[]) AS t(sid, cid)`,
		[
			orgId,
			now.toISOString(),
			validUntil,
			sql.array(snapIds, "text"),
			sql.array(childIds, "text"),
		],
	);
	await sql.unsafe(
		`INSERT INTO ${schema}.shopify_customer_sessions
		   (session_id, organization_id, customer_id, shopify_customer_gid, encrypted_tokens, csrf_token, integration_version, created_at, last_seen_at, expires_at)
		 SELECT sid, $1, cid, gid, tok, csrf, 1, $2::timestamptz, $2::timestamptz, '2035-01-01T00:00:00.000Z'::timestamptz
		 FROM UNNEST($3::text[], $4::text[], $5::text[], $6::text[], $7::text[]) AS t(sid, cid, gid, tok, csrf)`,
		[
			orgId,
			now.toISOString(),
			sql.array(sessIds, "text"),
			sql.array(custIds, "text"),
			sql.array(custGids, "text"),
			sql.array(encTokens, "text"),
			sql.array(csrfTokens, "text"),
		],
	);

	const soloRow = await sql.unsafe(
		`SELECT id FROM ${schema}.registration_catalog_values WHERE organization_id = $1 AND kind = 'class_subtype' AND normalized_name = 'solo' LIMIT 1`,
		[orgId],
	);
	const soloSubtypeId = String(soloRow[0]?.id ?? "");
	if (!soloSubtypeId) throw new Error("Solo subtype not found in seed schema.");

	const waitlistFull =
		await deps.tenantOrg.repository.createFestivalClassConfigurationWithCapacityAudit(
			{
				organizationId: orgId,
				festivalId,
				displayName: "waitlist-full",
				divisionId,
				classSubtypeId: soloSubtypeId,
				minimumAge: 6,
				maximumAge: 18,
				price: "45.00",
				maximumPerformancePieces: 2 as const,
				performanceMinutes: 10,
				capacity: 1,
				shopifyProductGid: `gid://shopify/Product/${randomUUID().slice(0, 8)}`,
				shopifyVariantGid: `gid://shopify/ProductVariant/${randomUUID().slice(0, 8)}`,
			},
			"realistic-seed",
		);

	const fillerCustomerId = custIds[EXTRA_USER_COUNT] ?? "";
	const fillerChildId = childIds[EXTRA_USER_COUNT] ?? "";
	await deps.classCheckout.classRegistrationService.confirmVerifiedPayment({
		organizationId: orgId,
		festivalId,
		festivalClassId: waitlistFull.id,
		parentCustomerId: fillerCustomerId,
		childId: fillerChildId,
		shopifyOrderGid: "gid://shopify/Order/waitlist-filler-1",
		shopifyOrderLineGid: "gid://shopify/LineItem/waitlist-filler-1",
		paidAmountCents: 4500,
		paidCurrencyCode: "USD",
		actor: { actorType: "system", actorId: "webhook" },
	});

	return { extraUsers, waitlistFull };
}
