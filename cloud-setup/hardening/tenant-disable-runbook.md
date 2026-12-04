# Single-Tenant Shopify Integration Disable (Quarantine) Runbook

This runbook describes how to immediately disable and quarantine a single organization's Shopify integrations during an incident without affecting any other tenant on the deployment.

## Scope and Safety Guarantees

`cloud-setup/hardening/04-disable-tenant-integration.sh` resolves exactly one organization by `orgs.organizations.slug` inside a single PostgreSQL transaction and fails without making changes if zero rows match.

Within that transaction, it performs only these tenant-scoped actions:

1. Marks `orgs.shopify_integrations` as failed (`verification_status = 'failed'`, `last_failure_category = 'credentials'`, `webhook_readiness_status = 'failed'`, `webhook_failure_category = 'configuration'`), sets `last_error` and `webhook_error` to `'Disabled by operator incident response'`, and increments `integration_version`.
2. Marks `orgs.shopify_customer_account_integrations` as failed (`readiness = 'failed'`), sets `last_error` to `'Disabled by operator incident response'`, and increments `integration_version`.
3. Revokes all active rows in `orgs.shopify_customer_sessions` for that organization (`revoked_at = now()` where `revoked_at IS NULL`).
4. Deletes all pending rows in `orgs.shopify_customer_oauth_states` for that organization.

The script never queries, prints, or logs encrypted secrets, access tokens, session tokens, or CSRF values. It prints only safe operational counts (`organization_slug`, `shopify_integrations_disabled`, `customer_account_integrations_disabled`, `customer_sessions_revoked`, `oauth_states_deleted`, and `mode`).

---

## 1. Pre-Flight Checks

1. Confirm the exact target `--org-slug` (lowercase alphanumeric and hyphens, matching `^[a-z0-9][a-z0-9-]{0,62}$`).
2. Confirm the PostgreSQL container is running (`festival-cloud-postgres-1` by default) or obtain the authorized `--psql-url` for non-Docker/CI environments.
3. Follow zero-secret-logging rules: record only the incident ticket ID, timestamp, operator name, target `--org-slug`, and the script's safe summary counts.

---

## 2. Dry-Run First (Required)

Always run `--dry-run` first. It executes the exact transaction against PostgreSQL and finishes with `ROLLBACK;`, verifying that the organization slug exists and showing the exact row counts that will be affected.

```bash
bash cloud-setup/hardening/04-disable-tenant-integration.sh \
  --org-slug <target-org-slug> \
  --dry-run
```

Expected safe output:

```text
organization_slug=<target-org-slug>
shopify_integrations_disabled=1
customer_account_integrations_disabled=1
customer_sessions_revoked=4
oauth_states_deleted=0
mode=dry-run
```

If your deployment uses non-default Docker/PostgreSQL names, pass `--container <name>`, `--db-user <user>`, and `--db-name <name>`. For direct `psql` execution (for example, in staging/CI), pass `--psql-url <url>`.

---

## 3. Apply Quarantine

Once the dry-run counts match expectations, run with `--apply` to execute inside `BEGIN; ... COMMIT;`:

```bash
bash cloud-setup/hardening/04-disable-tenant-integration.sh \
  --org-slug <target-org-slug> \
  --apply
```

Expected safe output:

```text
organization_slug=<target-org-slug>
shopify_integrations_disabled=1
customer_account_integrations_disabled=1
customer_sessions_revoked=4
oauth_states_deleted=0
mode=applied
```

### In-Memory Token Cache Invalidation

Incrementing `integration_version` invalidates future lookups against the backend's tenant-bound Shopify access token cache. If active credential abuse is suspected and you want to flush all in-memory cached tokens immediately, restart the backend container:

```bash
docker compose --env-file cloud-setup/.env -f cloud-setup/compose.yml restart backend
```

---

## 4. Verify Isolation and Unrelated Tenant Health

Confirm the deployment remains healthy and unrelated tenants are unaffected:

1. Verify public health and bootstrap:
   ```bash
   curl --fail --silent http://127.0.0.1:8080/healthz
   curl --fail --silent http://127.0.0.1:8080/api/bootstrap >/dev/null
   ```
2. Verify an unrelated healthy tenant's public Teacher Membership endpoint still succeeds (replace `<healthy-org-slug>`):
   ```bash
   curl --fail --silent "http://127.0.0.1:8080/api/organizations/<healthy-org-slug>/membership-products" >/dev/null
   ```
3. Optionally inspect safe status metadata (never selecting secret/token columns) to confirm only `<target-org-slug>` was transitioned to `failed`:
   ```bash
   docker exec -i festival-cloud-postgres-1 \
     psql -X -U festivaladmin -d festival_octv3_db \
     -c "SELECT o.slug, si.verification_status, si.webhook_readiness_status, si.integration_version
         FROM orgs.organizations o
         JOIN orgs.shopify_integrations si ON si.organization_id = o.id
         ORDER BY o.slug;"
   ```

---

## 5. Revoke Shopify-Side Credentials

Quarantining the integration inside Festival stops Festival from using the credentials, but does not invalidate them on Shopify's side:

1. In the Shopify Partner Dashboard or Shopify Admin for the affected store, revoke or rotate the compromised app client secret.
2. If Customer Account OAuth credentials were exposed, rotate or revoke the Customer Account client secret as well.
3. If the tenant also has a dedicated worker token in `FESTIVAL_TENANT_RECONCILIATION_TOKENS_JSON`, rotate or remove that tenant's entry per `cloud-setup/hardening/credential-rotation-runbook.md`.
4. Review `/var/log/festival/shopify-admin-audit.ndjson` for any unexpected mutations targeting the affected organization.

---

## 6. Safe Re-Enablement After Incident Closure

Do not manually flip `verification_status` back to `'ok'` in PostgreSQL. Re-enable only through the verified application workflow:

1. Confirm the incident root cause is resolved and replacement Shopify credentials have been generated.
2. Have an authorized Organization Admin for `<target-org-slug>` sign into Festival and save the replacement Shopify Admin (and Customer Account, if used) credentials via the Organization Admin UI.
   - Saving credentials encrypts them under `FESTIVAL_ACTIVE_SECRET_KEY_ID`, increments `integration_version`, and triggers live verification against Shopify.
3. Run Shopify diagnostics and webhook readiness verification in the Organization Admin UI and confirm both report healthy (`verification_status = 'ok'`, `webhook_readiness_status = 'ready'`).
4. Confirm customer authentication creates fresh OAuth states and sessions cleanly.
5. Close the incident ticket with the safe verification timestamp and summary.
