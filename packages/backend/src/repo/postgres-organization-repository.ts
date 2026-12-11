import { defaultPostgresSchemaName } from "../infra/s09-infra.js";
import type { DomainCacheInvalidator } from "../lib/domain-cache-invalidator.js";
import type { OrganizationRepository } from "./organization-repository.js";
import { PostgresMembershipGrantDelegate } from "./postgres-membership-grant-delegate.js";
import { PostgresOrgReadCache } from "./postgres-org-read-cache.js";
import { PostgresProfileDirectoryDelegate } from "./postgres-profile-directory-delegate.js";
import { PostgresShopifyIntegrationDelegate } from "./postgres-shopify-integration-delegate.js";
import { PostgresTenantCatalogFacade } from "./postgres-tenant-catalog-facade.js";

/** PostgreSQL implementation composing S09 domain repositories and S10/S11 delegates. */
export class PostgresOrganizationRepository
	extends PostgresTenantCatalogFacade
	implements OrganizationRepository
{
	private readonly shopifyDelegate: PostgresShopifyIntegrationDelegate;
	private readonly grantDelegate: PostgresMembershipGrantDelegate;
	private readonly profileDelegate: PostgresProfileDirectoryDelegate;
	private readonly readCache = new PostgresOrgReadCache();

	constructor(schema = defaultPostgresSchemaName()) {
		super(schema);
		this.shopifyDelegate = new PostgresShopifyIntegrationDelegate(
			this.schema,
			this.ensureReadyCallback,
		);
		this.grantDelegate = new PostgresMembershipGrantDelegate(
			this.schema,
			this.ensureReadyCallback,
		);
		this.profileDelegate = new PostgresProfileDirectoryDelegate(
			this.schema,
			this.ensureReadyCallback,
		);
	}

	bindCacheInvalidator(invalidator: DomainCacheInvalidator): void {
		this.readCache.bind(invalidator);
	}

	override findOrganizationById(
		...args: Parameters<OrganizationRepository["findOrganizationById"]>
	) {
		return this.readCache.getOrLoadOrgById(args[0], () =>
			super.findOrganizationById(...args),
		);
	}

	override getOrganizationTimezone(
		...args: Parameters<OrganizationRepository["getOrganizationTimezone"]>
	) {
		return this.readCache.getOrLoadTimezone(args[0], () =>
			super.getOrganizationTimezone(...args),
		);
	}

	override async updateOrganizationTimezone(
		...args: Parameters<OrganizationRepository["updateOrganizationTimezone"]>
	) {
		const res = await super.updateOrganizationTimezone(...args);
		this.readCache.invalidateOrg(args[0]);
		return res;
	}

	override listDivisions(
		...args: Parameters<OrganizationRepository["listDivisions"]>
	) {
		return this.readCache.getOrLoadDivisions(args[0], args[1], () =>
			super.listDivisions(...args),
		);
	}

	override async createDivision(
		...args: Parameters<OrganizationRepository["createDivision"]>
	) {
		const res = await super.createDivision(...args);
		this.readCache.invalidateCatalog(args[0].organizationId);
		return res;
	}

	override async updateDivision(
		...args: Parameters<OrganizationRepository["updateDivision"]>
	) {
		const res = await super.updateDivision(...args);
		this.readCache.invalidateCatalog(args[0].organizationId);
		return res;
	}

	override async reorderDivisions(
		...args: Parameters<OrganizationRepository["reorderDivisions"]>
	) {
		const res = await super.reorderDivisions(...args);
		this.readCache.invalidateCatalog(args[0]);
		return res;
	}

	override listFestivals(
		...args: Parameters<OrganizationRepository["listFestivals"]>
	) {
		return this.readCache.getOrLoadFestivals(args[0], () =>
			super.listFestivals(...args),
		);
	}

	override findFestivalByShortName(
		...args: Parameters<OrganizationRepository["findFestivalByShortName"]>
	) {
		return this.readCache.getOrLoadFestivalByShortName(args[0], args[1], () =>
			super.findFestivalByShortName(...args),
		);
	}

	override async createFestival(
		...args: Parameters<OrganizationRepository["createFestival"]>
	) {
		const res = await super.createFestival(...args);
		this.readCache.invalidateCatalog(args[0].organizationId);
		return res;
	}

	override async setPrimaryFestival(
		...args: Parameters<OrganizationRepository["setPrimaryFestival"]>
	) {
		const res = await super.setPrimaryFestival(...args);
		this.readCache.invalidateCatalog(args[0]);
		return res;
	}

	override async updateFestivalRegistrationWindow(
		...args: Parameters<
			OrganizationRepository["updateFestivalRegistrationWindow"]
		>
	) {
		const res = await super.updateFestivalRegistrationWindow(...args);
		this.readCache.invalidateCatalog(args[0]);
		return res;
	}

	override listRegistrationCatalogValues(
		...args: Parameters<OrganizationRepository["listRegistrationCatalogValues"]>
	) {
		return this.readCache.getOrLoadCatalogValues(
			args[0],
			args[1],
			args[2],
			() => super.listRegistrationCatalogValues(...args),
		);
	}

	override async createRegistrationCatalogValue(
		...args: Parameters<
			OrganizationRepository["createRegistrationCatalogValue"]
		>
	) {
		const res = await super.createRegistrationCatalogValue(...args);
		this.readCache.invalidateCatalog(args[0].organizationId);
		return res;
	}

	override async updateRegistrationCatalogValue(
		...args: Parameters<
			OrganizationRepository["updateRegistrationCatalogValue"]
		>
	) {
		const res = await super.updateRegistrationCatalogValue(...args);
		this.readCache.invalidateCatalog(args[0].organizationId);
		return res;
	}

	override async reorderRegistrationCatalogValues(
		...args: Parameters<
			OrganizationRepository["reorderRegistrationCatalogValues"]
		>
	) {
		const res = await super.reorderRegistrationCatalogValues(...args);
		this.readCache.invalidateCatalog(args[0]);
		return res;
	}

	getShopifyIntegration(
		...args: Parameters<OrganizationRepository["getShopifyIntegration"]>
	) {
		return this.readCache.getOrLoadShopifyIntegration(args[0], () =>
			this.shopifyDelegate.getShopifyIntegration(...args),
		);
	}
	getPublicShopifyCatalogDomain(
		...args: Parameters<OrganizationRepository["getPublicShopifyCatalogDomain"]>
	) {
		return this.shopifyDelegate.getPublicShopifyCatalogDomain(...args);
	}
	async upsertShopifyIntegration(
		...args: Parameters<OrganizationRepository["upsertShopifyIntegration"]>
	) {
		const res = await this.shopifyDelegate.upsertShopifyIntegration(...args);
		this.readCache.invalidateShopify(args[0].organizationId);
		return res;
	}
	async updateShopifyVerification(
		...args: Parameters<OrganizationRepository["updateShopifyVerification"]>
	) {
		const res = await this.shopifyDelegate.updateShopifyVerification(...args);
		this.readCache.invalidateShopify(args[0].organizationId);
		return res;
	}
	async updateShopifyWebhookReadiness(
		...args: Parameters<OrganizationRepository["updateShopifyWebhookReadiness"]>
	) {
		const res = await this.shopifyDelegate.updateShopifyWebhookReadiness(
			...args,
		);
		this.readCache.invalidateShopify(args[0].organizationId);
		return res;
	}
	createMembershipProductRecord(
		...args: Parameters<OrganizationRepository["createMembershipProductRecord"]>
	) {
		return this.shopifyDelegate.createMembershipProductRecord(...args);
	}
	updateMembershipProductRecord(
		...args: Parameters<OrganizationRepository["updateMembershipProductRecord"]>
	) {
		return this.shopifyDelegate.updateMembershipProductRecord(...args);
	}
	listMembershipProductRecords(
		...args: Parameters<OrganizationRepository["listMembershipProductRecords"]>
	) {
		return this.shopifyDelegate.listMembershipProductRecords(...args);
	}
	findMembershipProductRecordByClass(
		...args: Parameters<
			OrganizationRepository["findMembershipProductRecordByClass"]
		>
	) {
		return this.shopifyDelegate.findMembershipProductRecordByClass(...args);
	}
	createAccompanistMembershipGrant(
		...args: Parameters<
			OrganizationRepository["createAccompanistMembershipGrant"]
		>
	) {
		return this.grantDelegate.createAccompanistMembershipGrant(...args);
	}
	findCurrentAccompanistMembershipGrant(
		...args: Parameters<
			OrganizationRepository["findCurrentAccompanistMembershipGrant"]
		>
	) {
		return this.grantDelegate.findCurrentAccompanistMembershipGrant(...args);
	}
	listAccompanistMembershipGrants(
		...args: Parameters<
			OrganizationRepository["listAccompanistMembershipGrants"]
		>
	) {
		return this.grantDelegate.listAccompanistMembershipGrants(...args);
	}
	findProductRecordByShopifyProductGid(
		...args: Parameters<
			OrganizationRepository["findProductRecordByShopifyProductGid"]
		>
	) {
		return this.shopifyDelegate.findProductRecordByShopifyProductGid(...args);
	}
	findProductRecordByShopifyVariantGid(
		...args: Parameters<
			OrganizationRepository["findProductRecordByShopifyVariantGid"]
		>
	) {
		return this.shopifyDelegate.findProductRecordByShopifyVariantGid(...args);
	}
	async createEntitlementGrantSnapshot(
		...args: Parameters<
			OrganizationRepository["createEntitlementGrantSnapshot"]
		>
	) {
		const res = await this.grantDelegate.createEntitlementGrantSnapshot(
			...args,
		);
		this.readCache.invalidateMembership(args[0].organizationId);
		return res;
	}
	findActiveTeacherEntitlementGrant(
		...args: Parameters<
			OrganizationRepository["findActiveTeacherEntitlementGrant"]
		>
	) {
		return this.readCache.getOrLoadTeacherGrant(args[0], () =>
			this.grantDelegate.findActiveTeacherEntitlementGrant(...args),
		);
	}
	listEntitlementGrantSnapshots(
		...args: Parameters<OrganizationRepository["listEntitlementGrantSnapshots"]>
	) {
		return this.grantDelegate.listEntitlementGrantSnapshots(...args);
	}
	findMembershipCustomerContacts(
		...args: Parameters<
			OrganizationRepository["findMembershipCustomerContacts"]
		>
	) {
		return this.readCache.getOrLoadMembershipContacts(args[0], args[1], () =>
			this.grantDelegate.findMembershipCustomerContacts(...args),
		);
	}
	async revokeEntitlement(
		...args: Parameters<OrganizationRepository["revokeEntitlement"]>
	) {
		const res = await this.grantDelegate.revokeEntitlement(...args);
		this.readCache.invalidateMembership(args[0].organizationId);
		return res;
	}
	listActiveTeachersForDivision(
		...args: Parameters<OrganizationRepository["listActiveTeachersForDivision"]>
	) {
		return this.grantDelegate.listActiveTeachersForDivision(...args);
	}
	getTeacherProfile(
		...args: Parameters<OrganizationRepository["getTeacherProfile"]>
	) {
		return this.profileDelegate.getTeacherProfile(...args);
	}
	getTeacherProfileById(
		...args: Parameters<OrganizationRepository["getTeacherProfileById"]>
	) {
		return this.profileDelegate.getTeacherProfileById(...args);
	}
	upsertTeacherProfile(
		...args: Parameters<OrganizationRepository["upsertTeacherProfile"]>
	) {
		return this.profileDelegate.upsertTeacherProfile(...args);
	}
	updateTeacherProfileApproval(
		...args: Parameters<OrganizationRepository["updateTeacherProfileApproval"]>
	) {
		return this.profileDelegate.updateTeacherProfileApproval(...args);
	}
	updateTeacherProfileDivisions(
		...args: Parameters<OrganizationRepository["updateTeacherProfileDivisions"]>
	) {
		return this.profileDelegate.updateTeacherProfileDivisions(...args);
	}
	async assignActiveTeacherMembershipDivision(
		...args: Parameters<
			OrganizationRepository["assignActiveTeacherMembershipDivision"]
		>
	) {
		const res =
			await this.profileDelegate.assignActiveTeacherMembershipDivision(...args);
		this.readCache.invalidateMembership(args[0]);
		return res;
	}
	listTeacherProfiles(
		...args: Parameters<OrganizationRepository["listTeacherProfiles"]>
	) {
		return this.profileDelegate.listTeacherProfiles(...args);
	}
	getAccompanistProfile(
		...args: Parameters<OrganizationRepository["getAccompanistProfile"]>
	) {
		return this.profileDelegate.getAccompanistProfile(...args);
	}
	getAccompanistProfileById(
		...args: Parameters<OrganizationRepository["getAccompanistProfileById"]>
	) {
		return this.profileDelegate.getAccompanistProfileById(...args);
	}
	upsertAccompanistProfile(
		...args: Parameters<OrganizationRepository["upsertAccompanistProfile"]>
	) {
		return this.profileDelegate.upsertAccompanistProfile(...args);
	}
	updateAccompanistProfileApproval(
		...args: Parameters<
			OrganizationRepository["updateAccompanistProfileApproval"]
		>
	) {
		return this.profileDelegate.updateAccompanistProfileApproval(...args);
	}
	listAccompanistProfiles(
		...args: Parameters<OrganizationRepository["listAccompanistProfiles"]>
	) {
		return this.profileDelegate.listAccompanistProfiles(...args);
	}
	getPublicDirectoryProfiles(
		...args: Parameters<OrganizationRepository["getPublicDirectoryProfiles"]>
	) {
		return this.profileDelegate.getPublicDirectoryProfiles(...args);
	}
}
