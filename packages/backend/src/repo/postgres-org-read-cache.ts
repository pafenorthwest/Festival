import type {
	FestivalRecord,
	OrganizationRecord,
	RegistrationCatalogValue,
} from "@festival/common";
import { BoundedAsyncCache } from "../lib/bounded-async-cache.js";
import type { DomainCacheInvalidator } from "../lib/domain-cache-invalidator.js";
import type { OrganizationRepository } from "./organization-repository.js";
import type { ShopifyIntegrationRecord } from "./organization-repository-types.js";

const ORG_CACHE_TTL_MS = 5_000;

type OrgDivision = Awaited<
	ReturnType<OrganizationRepository["listDivisions"]>
>[number];
type OrgTeacherGrant = Awaited<
	ReturnType<OrganizationRepository["findActiveTeacherEntitlementGrant"]>
>;
type OrgContactMap = Awaited<
	ReturnType<OrganizationRepository["findMembershipCustomerContacts"]>
>;

function byteSize(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value ?? null));
}

function makeCache<V>(cacheNullish = true) {
	return new BoundedAsyncCache<string, V>({
		maxEntries: 256,
		maxEntryBytes: 256 * 1024,
		maxTotalBytes: 8 * 1024 * 1024,
		cacheNullish,
	});
}

/** Short-TTL, invalidation-backed cache for read-mostly org/catalog/Shopify config. */
export class PostgresOrgReadCache {
	private active = false;
	private unsubscribe?: () => void;
	private readonly orgById = makeCache<OrganizationRecord | null>();
	private readonly orgTimezone = makeCache<string>();
	private readonly shopifyIntegration =
		makeCache<ShopifyIntegrationRecord | null>();
	private readonly festivalByShortName = makeCache<FestivalRecord | null>();
	private readonly festivalsByOrg = makeCache<FestivalRecord[]>();
	private readonly divisions = makeCache<OrgDivision[]>();
	private readonly catalogValues = makeCache<RegistrationCatalogValue[]>();
	private readonly teacherGrant = makeCache<OrgTeacherGrant>();
	private readonly memberContacts = makeCache<OrgContactMap>();

	bind(invalidator: DomainCacheInvalidator): void {
		this.unsubscribe?.();
		this.active = true;
		this.unsubscribe = invalidator.subscribe((event) => {
			if (event.type === "CachesCleared") {
				this.clearAll();
			} else if (event.type === "OrgUpdated") {
				this.invalidateOrg(event.organizationId);
			} else if (event.type === "FestivalCatalogUpdated") {
				this.invalidateCatalog(event.organizationId);
			} else if (event.type === "MembershipChanged") {
				this.invalidateMembership(event.organizationId);
			} else if (event.type === "ShopifySecretRotated") {
				if (event.organizationId) {
					this.invalidateShopify(event.organizationId);
				} else {
					this.shopifyIntegration.deleteWhere(() => true);
				}
			}
		});
	}

	getOrLoadOrgById(
		orgId: string,
		loader: () => Promise<OrganizationRecord | null>,
	): Promise<OrganizationRecord | null> {
		if (!this.active) return loader();
		return this.orgById.getOrLoad(orgId, async () => {
			const value = await loader();
			return { value, ttlMs: ORG_CACHE_TTL_MS, bytes: byteSize(value) };
		});
	}

	getOrLoadTimezone(
		orgId: string,
		loader: () => Promise<string>,
	): Promise<string> {
		if (!this.active) return loader();
		return this.orgTimezone.getOrLoad(orgId, async () => {
			const value = await loader();
			return { value, ttlMs: ORG_CACHE_TTL_MS, bytes: byteSize(value) };
		});
	}

	getOrLoadShopifyIntegration(
		orgId: string,
		loader: () => Promise<ShopifyIntegrationRecord | null>,
	): Promise<ShopifyIntegrationRecord | null> {
		if (!this.active) return loader();
		return this.shopifyIntegration.getOrLoad(orgId, async () => {
			const value = await loader();
			return { value, ttlMs: ORG_CACHE_TTL_MS, bytes: byteSize(value) };
		});
	}

	getOrLoadFestivalByShortName(
		orgId: string,
		shortName: string,
		loader: () => Promise<FestivalRecord | null>,
	): Promise<FestivalRecord | null> {
		if (!this.active) return loader();
		const key = `${orgId}\0${shortName.trim().toLowerCase()}`;
		return this.festivalByShortName.getOrLoad(key, async () => {
			const value = await loader();
			return { value, ttlMs: ORG_CACHE_TTL_MS, bytes: byteSize(value) };
		});
	}

	getOrLoadFestivals(
		orgId: string,
		loader: () => Promise<FestivalRecord[]>,
	): Promise<FestivalRecord[]> {
		if (!this.active) return loader();
		return this.festivalsByOrg.getOrLoad(orgId, async () => {
			const value = await loader();
			return { value, ttlMs: ORG_CACHE_TTL_MS, bytes: byteSize(value) };
		});
	}

	getOrLoadDivisions(
		orgId: string,
		includeInactive: boolean | undefined,
		loader: () => Promise<OrgDivision[]>,
	): Promise<OrgDivision[]> {
		if (!this.active) return loader();
		const key = `${orgId}\0${Boolean(includeInactive)}`;
		return this.divisions.getOrLoad(key, async () => {
			const value = await loader();
			return { value, ttlMs: ORG_CACHE_TTL_MS, bytes: byteSize(value) };
		});
	}

	getOrLoadCatalogValues(
		orgId: string,
		kind: string,
		activeOnly: boolean | undefined,
		loader: () => Promise<RegistrationCatalogValue[]>,
	): Promise<RegistrationCatalogValue[]> {
		if (!this.active) return loader();
		const key = `${orgId}\0${kind}\0${Boolean(activeOnly)}`;
		return this.catalogValues.getOrLoad(key, async () => {
			const value = await loader();
			return { value, ttlMs: ORG_CACHE_TTL_MS, bytes: byteSize(value) };
		});
	}

	getOrLoadTeacherGrant(
		input: {
			organizationId: string;
			customerId: string;
			divisionId: string;
			onDate?: string;
		},
		loader: () => Promise<OrgTeacherGrant>,
	): Promise<OrgTeacherGrant> {
		if (!this.active) return loader();
		const key = `${input.organizationId}\0${input.customerId}\0${input.divisionId}\0${input.onDate ?? ""}`;
		return this.teacherGrant.getOrLoad(key, async () => {
			const value = await loader();
			return { value, ttlMs: ORG_CACHE_TTL_MS, bytes: byteSize(value) };
		});
	}

	getOrLoadMembershipContacts(
		orgId: string,
		customerIds: string[],
		loader: () => Promise<OrgContactMap>,
	): Promise<OrgContactMap> {
		if (!this.active || customerIds.length === 0) return loader();
		const key = `${orgId}\0${[...customerIds].sort().join(",")}`;
		return this.memberContacts.getOrLoad(key, async () => {
			const value = await loader();
			return {
				value,
				ttlMs: ORG_CACHE_TTL_MS,
				bytes: byteSize([...value.entries()]),
			};
		});
	}

	invalidateShopify(orgId: string): void {
		this.shopifyIntegration.deleteWhere((k) => k === orgId);
	}

	invalidateMembership(orgId: string): void {
		const prefix = `${orgId}\0`;
		this.teacherGrant.deleteWhere((k) => k.startsWith(prefix));
		this.memberContacts.deleteWhere((k) => k.startsWith(prefix));
	}

	invalidateCatalog(orgId: string): void {
		const prefix = `${orgId}\0`;
		this.festivalByShortName.deleteWhere((k) => k.startsWith(prefix));
		this.festivalsByOrg.deleteWhere((k) => k === orgId);
		this.divisions.deleteWhere((k) => k.startsWith(prefix));
		this.catalogValues.deleteWhere((k) => k.startsWith(prefix));
	}

	invalidateOrg(orgId: string): void {
		this.orgById.deleteWhere((k) => k === orgId);
		this.orgTimezone.deleteWhere((k) => k === orgId);
		this.invalidateShopify(orgId);
		this.invalidateCatalog(orgId);
		this.invalidateMembership(orgId);
	}

	clearAll(): void {
		this.orgById.deleteWhere(() => true);
		this.orgTimezone.deleteWhere(() => true);
		this.shopifyIntegration.deleteWhere(() => true);
		this.festivalByShortName.deleteWhere(() => true);
		this.festivalsByOrg.deleteWhere(() => true);
		this.divisions.deleteWhere(() => true);
		this.catalogValues.deleteWhere(() => true);
		this.teacherGrant.deleteWhere(() => true);
		this.memberContacts.deleteWhere(() => true);
	}
}
