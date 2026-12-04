# Festival Credential Rotation and Revocation Runbook

This runbook defines the operator procedure for rotating or revoking every credential class documented in `SECURITY.md`, `cloud-setup/.env.example`, and `/opt/monitoring/.env`, including optional private-surface tokens (`FESTIVAL_RUNTIME_TOKEN`, `FESTIVAL_OPERATOR_TOKEN`, `FESTIVAL_EVENT_BUS_TOKEN`, and `FESTIVAL_TENANT_RECONCILIATION_TOKENS_JSON`) that `cloud-setup/02-validate-env.sh` validates whenever present even if not pre-populated in `cloud-setup/.env.example`.

## Zero-Secret-Logging Rules

Follow these rules during both planned maintenance and incident response:

- Never print, echo, paste, or commit secret values, passwords, API tokens, Firebase private keys, encryption keyring material, encrypted ciphertext, session cookies, or CSRF tokens into terminal output, shell history, incident tickets, chat channels, or logs.
- Never pass secrets on command lines where they are exposed to process listings (`ps`). Use `cloud-setup/hardening/03-rotate-env-secret.sh`, `psql` interactive prompts, or stdin/env-file readers that clear sensitive variables on exit.
- Keep all `.env` files at `chmod 600` (`-rw-------`) and validate them after every edit using `02-validate-env.sh`.
- Record only safe metadata in incident logs: timestamp, operator identifier, credential class/key name, affected `organization_slug` (if tenant-scoped), and verification status.

## Owned Incident Response Path

When credential exposure is suspected:

1. **Contain**: If a single tenant's Shopify credential is affected, immediately quarantine that tenant using `cloud-setup/hardening/04-disable-tenant-integration.sh` (see `cloud-setup/hardening/tenant-disable-runbook.md`). If a Firebase account is compromised, disable the user and revoke refresh tokens immediately.
2. **Rotate**: Follow the credential-class procedure below to issue a replacement credential, update the deployment `.env` file (`chmod 600`), validate the file, and restart affected services.
3. **Revoke upstream**: Delete or revoke the superseded credential in PostgreSQL, Google Cloud IAM/Firebase, Shopify Partner/Admin, or external caller secret stores.
4. **Verify**: Confirm public `/healthz` and `/api/bootstrap`, private runtime checks, and that the superseded credential is rejected.
5. **Audit**: Review safe metadata logs (`/var/log/festival/shopify-admin-audit.ndjson`, nginx access logs, and database audit tables) without exporting PII or secrets.

---

## 1. `DB_PASSWORD` (PostgreSQL Application Role)

Rotating `DB_PASSWORD` updates both the PostgreSQL `festivaladmin` role and `cloud-setup/.env`, then restarts the backend container.

1. Run a dry-run rotation to confirm the target env file and key:
   ```bash
   bash cloud-setup/hardening/03-rotate-env-secret.sh \
     --env-file cloud-setup/.env \
     --key DB_PASSWORD \
     --dry-run
   ```
2. Apply the rotation and run the env validator:
   ```bash
   bash cloud-setup/hardening/03-rotate-env-secret.sh \
     --env-file cloud-setup/.env \
     --key DB_PASSWORD \
     --apply \
     --validator cloud-setup/02-validate-env.sh
   ```
3. Apply the new password to the `festivaladmin` role in PostgreSQL without placing the secret in command arguments:
   ```bash
   python3 - cloud-setup/.env <<'PY' | docker exec -i festival-cloud-postgres-1 \
     psql -X -U festivaladmin -d festival_octv3_db -v ON_ERROR_STOP=1
   from pathlib import Path
   import re
   import sys

   for raw in Path(sys.argv[1]).read_text(encoding="utf-8").splitlines():
       line = raw.strip()
       if not line or line.startswith("#"):
           continue
       m = re.fullmatch(r"DB_PASSWORD=(.*)", line)
       if m:
           val = m.group(1).strip().strip("\"'")
           escaped = val.replace("'", "''")
           sys.stdout.write(f"ALTER ROLE festivaladmin WITH PASSWORD '{escaped}';\n")
           sys.exit(0)
   sys.exit("DB_PASSWORD not found")
   PY
   ```
4. Recreate/restart the backend service so it loads the updated `DB_PASSWORD`:
   ```bash
   docker compose -f cloud-setup/compose.yml up -d --force-recreate backend
   ```
5. Verify public health and bootstrap endpoints:
   ```bash
   curl --fail --silent http://127.0.0.1:8080/healthz
   curl --fail --silent http://127.0.0.1:8080/api/bootstrap >/dev/null
   ```

---

## 2. `FESTIVAL_MONITOR_PASSWORD` (PostgreSQL Monitoring Role)

Rotating `FESTIVAL_MONITOR_PASSWORD` updates `/opt/monitoring/.env`, reapplies the least-privilege `festival_monitor` role password, and restarts the monitoring stack.

1. Dry-run then apply the rotation with the monitoring validator:
   ```bash
   bash cloud-setup/hardening/03-rotate-env-secret.sh \
     --env-file /opt/monitoring/.env \
     --key FESTIVAL_MONITOR_PASSWORD \
     --dry-run

   bash cloud-setup/hardening/03-rotate-env-secret.sh \
     --env-file /opt/monitoring/.env \
     --key FESTIVAL_MONITOR_PASSWORD \
     --apply \
     --validator /opt/monitoring/02-validate-env.sh
   ```
2. Apply the updated role password and run the built-in least-privilege verification:
   ```bash
   bash /opt/monitoring/03-apply-postgres-role.sh
   ```
3. Restart the monitoring services so `postgres-exporter` / Grafana Alloy reconnect with the new password:
   ```bash
   docker compose --env-file /opt/monitoring/.env -f /opt/monitoring/compose.yml up -d --force-recreate
   ```
4. Confirm exporter metrics scrape cleanly and `festival_monitor` still cannot read `orgs.*` tables.

---

## 3. `FESTIVAL_RECONCILIATION_TOKEN` and `FESTIVAL_TENANT_RECONCILIATION_TOKENS_JSON`

These credentials protect `POST /api/internal/reconcile/shopify-orders` and `POST /api/internal/reconcile/firebase-claims` via `X-Festival-Reconciliation-Token`.

### Global `FESTIVAL_RECONCILIATION_TOKEN`

1. Dry-run then apply the rotation:
   ```bash
   bash cloud-setup/hardening/03-rotate-env-secret.sh \
     --env-file cloud-setup/.env \
     --key FESTIVAL_RECONCILIATION_TOKEN \
     --dry-run

   bash cloud-setup/hardening/03-rotate-env-secret.sh \
     --env-file cloud-setup/.env \
     --key FESTIVAL_RECONCILIATION_TOKEN \
     --apply \
     --validator cloud-setup/02-validate-env.sh
   ```
2. Restart the backend container so the new token takes effect.
3. Update the reconciliation worker/scheduler secret store with the replacement token.
4. Verify the old token is rejected and the new token succeeds against the private backend listener.

### Tenant-Scoped `FESTIVAL_TENANT_RECONCILIATION_TOKENS_JSON`

`FESTIVAL_TENANT_RECONCILIATION_TOKENS_JSON` maps individual `organizationId` keys to distinct tenant-bound worker tokens.

1. Generate a new cryptographically random token (`>= 40` URL-safe characters, distinct from all other secrets) and update only the affected `organizationId` entry inside `FESTIVAL_TENANT_RECONCILIATION_TOKENS_JSON` in `cloud-setup/.env` (preserving single-line valid JSON and `chmod 600`).
2. Run `bash cloud-setup/02-validate-env.sh cloud-setup/.env`.
3. Restart the backend container and update the affected tenant worker's secret store.
4. Verify the superseded tenant token fails and the replacement token can reconcile only its bound `organizationId` (and cannot call `POST /api/internal/reconcile/firebase-claims`).

---

## 4. `FESTIVAL_RUNTIME_TOKEN`, `FESTIVAL_OPERATOR_TOKEN`, and `FESTIVAL_EVENT_BUS_TOKEN`

Each private surface uses its own distinct header token (`X-Festival-Runtime-Token`, `X-Festival-Operator-Token`, `X-Festival-Event-Bus-Token`). Never share a token value across keys. These optional private-surface tokens (along with `FESTIVAL_TENANT_RECONCILIATION_TOKENS_JSON`) are not pre-populated in `cloud-setup/.env.example`, but `cloud-setup/02-validate-env.sh` validates their format and distinctness whenever they are present in `cloud-setup/.env`.

For each key being rotated (`KEY` in `FESTIVAL_RUNTIME_TOKEN`, `FESTIVAL_OPERATOR_TOKEN`, `FESTIVAL_EVENT_BUS_TOKEN`):

1. Dry-run then apply rotation:
   ```bash
   bash cloud-setup/hardening/03-rotate-env-secret.sh \
     --env-file cloud-setup/.env \
     --key "$KEY" \
     --dry-run

   bash cloud-setup/hardening/03-rotate-env-secret.sh \
     --env-file cloud-setup/.env \
     --key "$KEY" \
     --apply \
     --validator cloud-setup/02-validate-env.sh
   ```
2. Restart the backend container.
3. Update the corresponding private caller:
   - `FESTIVAL_RUNTIME_TOKEN`: private readiness/diagnostics/metrics probe caller (`/api/internal/ready`, `/api/internal/diagnostics`, `/api/internal/metrics`).
   - `FESTIVAL_OPERATOR_TOKEN`: operator status tooling (`/api/internal/operator/status`).
   - `FESTIVAL_EVENT_BUS_TOKEN`: paid-order event-bus delivery consumer (`/api/internal/events/shopify-orders-paid`).
4. Verify the old token is rejected and the new token succeeds on the private backend listener.

---

## 5. `FIREBASE_PRIVATE_KEY` and Compromised Firebase User Sessions

### Service Account Key Rotation (`FIREBASE_PRIVATE_KEY`)

1. In Google Cloud IAM (or Firebase Console -> Project Settings -> Service Accounts), create a new JSON key for `FIREBASE_CLIENT_EMAIL`.
   - For active compromise, delete or disable the exposed key immediately.
   - For planned rotation, keep the old key briefly until cutover verification completes, then delete it.
2. Convert the PEM private key into a single-line value using literal `\n` separators and update `FIREBASE_PRIVATE_KEY` in `cloud-setup/.env` while preserving `chmod 600`.
3. Securely delete the downloaded service account JSON file from disk after updating `cloud-setup/.env`.
4. Run `bash cloud-setup/02-validate-env.sh cloud-setup/.env`.
5. Restart the backend container and verify Firebase ID token verification succeeds (`GET /api/firebase-session` with a valid test session).
6. Delete the superseded service account key in Google Cloud IAM.

### Revoking Compromised Firebase User Sessions

If an administrator or staff Firebase account is compromised:

1. Disable the affected user account in Firebase Authentication Console (or via Firebase Admin SDK `updateUser(uid, { disabled: true })`).
2. Revoke all refresh tokens for the user (`revokeRefreshTokens(uid)`) so no new Firebase ID tokens can be minted.
3. Review Festival organization membership/role records and audit logs (`/var/log/festival/shopify-admin-audit.ndjson` and customer-profile audit rows) for unauthorized actions by that Firebase `uid`.
4. Re-enable the account only after password reset, MFA verification, and incident sign-off.

---

## 6. `FESTIVAL_SECRET_KEYS_JSON` and `FESTIVAL_ACTIVE_SECRET_KEY_ID`

Festival encrypts Shopify client secrets and customer session tokens at rest using a deployment-wide AES-256-GCM keyring (`FESTIVAL_SECRET_KEYS_JSON` and `FESTIVAL_ACTIVE_SECRET_KEY_ID`).

> **CRITICAL CONSTRAINT (`SECURITY.md`)**: Re-encryption and safe key retirement are not implemented. When rotating the active encryption key, **add** a new 32-byte key under a new key ID and point `FESTIVAL_ACTIVE_SECRET_KEY_ID` to it, while **retaining all prior key IDs** in `FESTIVAL_SECRET_KEYS_JSON`. **NEVER remove a prior key ID while any encrypted database row still references it**, or decryption of existing integrations and sessions will fail.

1. Generate a new 32-byte random key encoded as canonical base64 (do not log or store it in tickets):
   ```bash
   python3 -c 'import base64, secrets; print(base64.b64encode(secrets.token_bytes(32)).decode("ascii"))'
   ```
2. Add the new key ID (for example, `key-2`) alongside all existing key IDs (for example, `key-1`) in `FESTIVAL_SECRET_KEYS_JSON` in `cloud-setup/.env`:
   ```text
   FESTIVAL_SECRET_KEYS_JSON={"key-1":"<existing-base64-key>","key-2":"<new-base64-key>"}
   FESTIVAL_ACTIVE_SECRET_KEY_ID=key-2
   ```
3. Ensure `cloud-setup/.env` remains `chmod 600` and validate with `bash cloud-setup/02-validate-env.sh cloud-setup/.env`.
4. Restart the backend container.
5. Verify existing Shopify integrations continue to pass verification (confirming retained keys decrypt cleanly) and that saving updated Shopify credentials encrypts under the new active key ID.

---

## 7. Per-Tenant Shopify Client Credentials

Shopify Admin and Customer Account client credentials are scoped per organization and encrypted in PostgreSQL.

1. If compromise is suspected, immediately quarantine the single affected tenant using `cloud-setup/hardening/04-disable-tenant-integration.sh` (see `cloud-setup/hardening/tenant-disable-runbook.md`).
2. Rotate or revoke the compromised app client secret (and Customer Account client secret if configured) in the Shopify Partner Dashboard / Shopify Admin.
3. Once the incident is contained, have an authorized Organization Admin enter the replacement credentials in Festival's Organization Admin UI. Saving credentials encrypts them under `FESTIVAL_ACTIVE_SECRET_KEY_ID`, increments `integration_version`, and forces live verification against Shopify.
4. Run Shopify diagnostics and webhook readiness checks in the Organization Admin UI to confirm recovery.

---

## Post-Rotation Verification Checklist

After any rotation, confirm:

- [ ] `cloud-setup/.env` (and `/opt/monitoring/.env`, if touched) has permissions `600` (`stat -c '%a' <path>` returns `600`).
- [ ] `02-validate-env.sh` exits `0` for every modified env file.
- [ ] Public `GET /healthz` returns `{"status":"ok"}`.
- [ ] Public `GET /api/bootstrap` returns `200 OK`.
- [ ] Private `/api/internal/ready` (via loopback/private network with `X-Festival-Runtime-Token`) reports healthy.
- [ ] Superseded credentials are rejected by their target service.
- [ ] No secret material appears in container logs, nginx logs, shell history, or incident tickets.

## Rollback Guidance

- **Compromise response**: Never roll back to a compromised or exposed credential. If a new credential fails due to a mismatch (for example, backend restarted before updating a worker caller), fix the caller or perform a fresh rotation instead of restoring the exposed value.
- **Planned rotation misconfiguration**: Before a non-emergency planned rotation, an operator may create a temporary `chmod 600` backup of the env file on the host (never in git or shared storage). If an unexpected format or dependency mismatch occurs, restore the backup, re-run `02-validate-env.sh`, restart the affected container, and remove the temporary backup immediately once verified.
- **Database passwords (`DB_PASSWORD`, `FESTIVAL_MONITOR_PASSWORD`)**: Remember that PostgreSQL role passwords and `.env` values must match; rolling back an `.env` file requires also reverting the corresponding PostgreSQL `ALTER ROLE` password if it was already applied.
