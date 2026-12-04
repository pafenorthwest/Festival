# Festival Software

Festival Software is a purpose-built platform designed to support the full lifecycle of a performing arts festival—from registration and payments to scheduling and event execution.

The system is engineered to replace legacy tools that fail under load, lack flexibility, and create operational friction during peak registration periods.

See [SECURITY.md](./SECURITY.md) for the enforced trust boundaries and operator guidance, plus [Detailed Roadmap](./specs/ROADMAP-2026.md) and [Sidequests](./specs/SIDEQUESTS-2026.md) for more detailed work breakdown.

## Key Documentation

- [Early 2027 Enhancements Plan](./docs/early-2027-enhancements-plan.md) — post-launch enhancement plan and priorities
- [Class Registration Lifecycle](./specs/class-registration-lifecycle.md) and [Ensemble Registration](./specs/ensemble-registration.md) — active registration lifecycle and collaborative ensemble specifications
- [Class Registration Registrar Runbook](./docs/class-registration-registrar-runbook.md) — staff lookup, checkout recovery, and manual refund correlation
- [Cloud Setup](./cloud-setup/README.md), [Monitoring](./cloud-setup/monitoring/README.md), and [Hardening](./cloud-setup/hardening/README.md) — deployment, observability, and security operations
- [PostgreSQL Migration Protocol](./database/migrations/README.md) — schema snapshots and versioned migration workflow
- [CHANGELOG.md](./CHANGELOG.md) — release history and notable changes

## Core Approach

This platform is built around a **clear separation of responsibilities**:

* **Shopify** handles payments, checkout, and customer identity for families
* **Local Application** manages festival-specific logic, including registrations, metadata, scheduling, and capacity
* **Firebase** supports internal authentication for administrators and staff

This architecture ensures reliability, scalability, and flexibility while leveraging proven external systems where appropriate.

## Key Capabilities

* **Multi-Tenant Organization Management**
  Support for multiple festivals or organizations with strict data isolation and role-based access control
* **Memberships & Payments (Shopify Integration)**
  Memberships and class registrations are purchased through Shopify, ensuring a stable and familiar checkout experience
* **Class Registration & Entitlements**
  Registrations are modeled as entitlements, with rich metadata captured locally (performer details, repertoire, age group)
* **Capacity Management & Waitlists**
  The system enforces class limits, manages waitlists, and ensures fairness during high-demand registration periods
* **High-Performance Registration**
  Designed to handle peak load scenarios (target: 500+ requests/second) without degradation
* **Scheduling & Venue Management**
  Tools to assign performers to rooms and time slots, supporting real-world festival logistics

## Design Principles

* **Own the Critical Logic**
  Inventory, scheduling, and fairness are controlled locally—not delegated to third-party systems
* **Asynchronous by Default**
  Shopify webhooks drive state changes; all integrations are idempotent and replayable
* **Separation of Identity Domains**
  Families authenticate via Shopify; administrators via Firebase
* **Operational Resilience**
  The system is designed to tolerate inconsistencies and includes reconciliation paths between systems


## Roadmap Overview

![Roadmap Timeline 2026](./specs/festival-software-timeline-2026.png)

* **Foundation & Multi-Tenant Core** — Establish authentication, organizations, and data model
* **Memberships & Shopify Integration** — Enable payments and external identity
* **Class Registration & Entitlements** — Capture structured registration data
* **Smart Cart, Capacity & Waitlists** — Enforce limits and fairness
* **Performance & Scale Readiness** — Validate system under load
* **Scheduling & Venue Management** — Support event execution



## Workspaces
- `packages/common`: shared organization, membership, invite, and auth contracts.
- `packages/backend`: Hono API server and PostgreSQL/Firebase-backed organization services.
- `packages/frontend`: SolidJS browser app for sign-in, org creation, invite acceptance, and org landing.
- `packages/shopify-confirmation`: Shopify checkout UI extension adding the **Return to Festival account** link on Thank you and Order status pages.

## Requirements
- [Bun](https://bun.sh/docs/installation) 1.2.x or newer.
- A Firebase project with a web app plus Firebase Authentication enabled for Google sign-in and email-link sign-in.
- A local PostgreSQL server plus the `psql` CLI.
- A repo-root `.env` file aligned with the checked-in `develop.env` reference.
- `nginx` on `PATH` if you plan to run `bun run prod`.

## Setup

Follow [SETUP.md](SETUP.md) for the full step-by-step setup, including:
- Firebase project and service-account setup.
- PostgreSQL role, database, and schema bootstrap.
- Private scheduled reconciliation for Shopify orders and Firebase custom claims.
- Required env-file values and how they map to the app.
- Local development and production commands.

### Shopify Membership Product Setup

Organization Admins configure Shopify from `/org/:slug/admin/integrations`.
Membership product creation requires a verified organization-scoped Shopify
integration with:

- `store_domain`: a `*.myshopify.com` store domain.
- `client_id`: the app client ID used for Shopify Admin API access.
- `client_secret`: stored encrypted server-side using the tenant-bound Shopify
  keyring configured by `FESTIVAL_SECRET_KEYS_JSON` and
  `FESTIVAL_ACTIVE_SECRET_KEY_ID`.
- `verification_status = ok`: confirms the canonical shop identity. The admin
  membership form can create products only when the independently reported
  `read_products` and `write_products` capabilities are both granted.

The browser calls only Festival backend APIs. Shopify Admin API credentials,
tokens, and raw Admin responses must remain server-side. The backend uses the
saved organization integration and Shopify Admin GraphQL `2026-07`. Access
tokens are held only in an early-expiry, process-local cache keyed by the full
tenant integration identity and are invalidated when credentials are saved or
rotated.

Every attempted Shopify product mutation writes one minimal audit record to
`/var/log/festival/shopify-admin-audit.ndjson`. Deployment operations must
provision that path and own log rotation and retention; Festival does not store
these records in PostgreSQL or rotate the file itself.

Manual release validation for a development store should create one membership
from `/org/:slug/admin/memberships`, confirm the Shopify product has a single
`Plan = Standard` variant, and confirm `/org/:slug/membership` renders current
Shopify-backed name, description, and price. Do not commit development-store
credentials or tokens.

### Shopify Customer Account BFF

Public customers use Shopify's new Customer Accounts through Festival's Hono
backend-for-frontend. This identity is separate from Firebase Admin identity.
Organization Admins configure it in the distinct **Shopify Customer Accounts**
section at `/org/:slug/admin/integrations`; Customer Account credentials are not
the Shopify Admin API credentials described above.

The Admin enters the Headless storefront/account domain, Customer Account client
ID, and replace-only client secret. **Save & Verify** validates Shopify's OIDC and
Customer Account discovery documents and displays the exact server-derived
callback and logout return URLs to configure in Shopify. It does not impersonate
or sign in a customer. The tenant store must use new customer accounts, have the
Headless channel configured, and permit `customer_read_orders`.

Customers visit `/org/:slug/account`. OAuth credentials and Shopify access,
refresh, and ID tokens remain encrypted in PostgreSQL and server-side; the
browser receives only an opaque `Secure`, `HttpOnly`, `SameSite=Lax` Festival
cookie. The Account UI exposes a non-identifying session state, Festival's local
copy of the customer's name, email, structured mailing address, and phone, plus
an allowlisted order view (number/date, totals/currency, financial and
fulfillment status, cancellation/refund summary, and line items). Customer
profile edits do not mutate Shopify. Raw GraphQL responses, Shopify customer
IDs, Festival's internal customer ID, and ownership selectors are excluded.

Festival resolves or creates the organization-scoped customer atomically during
the verified OAuth callback before creating the session. Profile fields track
their source and update time so a later Shopify projection can fill blank or
Shopify-sourced fields without overwriting Festival-edited fields. Organization
Admin profile search and detail APIs return only customers who consented to the
current privacy-notice version and write PII-free access audit records. The
Teacher Membership checkout records that explicit consent decision (#78). Staff
lookup is available via Checkout Recovery and the read-only registrar lookup
(shipped in PR `#525`; see
[docs/class-registration-registrar-runbook.md](./docs/class-registration-registrar-runbook.md)).

### Shopify confirmation-page return

The confirmation extension adds **Return to Festival account** on Shopify's Thank you and Order status pages. It sends customers to the configured Festival organization's account with `checkout=processing`, preserving that return if Festival sign-in is required. The account reads server-confirmed membership status; the link itself grants no membership. See [extension setup and activation](packages/shopify-confirmation/README.md). Shopify app deployment and editor placement are required in addition to deploying Festival.

### Shopify paid-order webhook and reconciliation

For each verified tenant that sells a Teacher Membership, register exactly one
Shopify `orders/paid` webhook at API version `2026-07` to:

```text
https://<festival-public-origin>/api/shopify/webhooks/orders-paid
```

The endpoint accepts only `POST`, validates the raw-body HMAC with that tenant's
encrypted Shopify app client secret, and accepts neither browser credentials nor
CORS preflight. It persists only a payload hash and safe delivery/order metadata,
then re-reads paid facts through tenant-bound Admin `read_orders`; the webhook
payload never grants a membership. Do not configure a broader webhook path or
point the subscription at nginx's private backend port.

Set a distinct scheduler token and a private backend origin (not the public
nginx origin):

```dotenv
FESTIVAL_RECONCILIATION_TOKEN=<at-least-32-random-characters>
FESTIVAL_RECONCILIATION_ORIGIN=http://127.0.0.1:3000
```

Run the tenant-scoped command at least daily for every enabled Organization. It
reclaims failed/pending deliveries and uses a bounded 48-hour paid-order overlap
to find missed webhook evidence. A non-zero exit means the scheduler must alert
and retry.

```bash
bun run reconcile:shopify-orders -- --organization <organization-id>
```

For example, an operator-owned cron entry may invoke that command daily from a
deployment directory with its production environment loaded. The command targets
the service-token-protected `/api/internal/reconcile/shopify-orders` backend path;
nginx intentionally default-denies that path, so do not expose it publicly.
When the in-memory `WebhookWorkerQueue` exceeds `maxBacklog` (default `5000`),
accepted delivery IDs are retained in a bounded recovery set up to
`maxPendingRecovery` (default `4 * maxBacklog` = `20000`) and promoted
automatically as workers drain; any excess deliveries beyond `maxPendingRecovery`
increment `recoveryOverflowCount` (exposed with `queued`, `active`, `completed`,
`failed`, `saturated`, `rejectedCount`, `pendingRecoveryCount`, and
`recoveredCount` under `shopifyWebhookQueue` on `/api/internal/diagnostics`,
`/api/internal/metrics`, and `/api/internal/operator/status`) and remain durable
until `/api/internal/reconcile/shopify-orders` runs (making the configured
reconciliation schedule the worst-case recovery latency during a sustained
outage).

Production order access requires Shopify protected-customer-data configuration
or approval in addition to the Headless permission. For Custom distribution,
generate the target-store install link in Partner Dashboard and open it while
signed into the target store to approve installation and released scope changes;
the link is not a Festival credential. Festival fails closed when Shopify denies
or redacts protected order data. Auth start/callback rate limiting is
intentionally deferred until benchmarking and load testing establish an
evidence-based policy; do not interpret the platform's 500 requests/second
performance target as an authentication throttle.

Customer Account discovery, token, JWKS, and GraphQL calls use a dedicated
fail-closed outbound transport. It accepts only HTTPS endpoints on the configured
storefront or an allowlisted Shopify hostname, rejects redirects and non-global
IPv4/IPv6 answers, and pins TLS connections to the validated DNS answer while
retaining hostname certificate verification and HTTP authority. DNS leases and
their keep-alive pools expire together, preventing a later DNS answer from
reusing an earlier validation.

Process-local bounded LRU caches retain only validated DNS answers, discovery
metadata, and approved signing keys. Defaults are 1,024 entries per cache, a
60-second DNS ceiling (shortened by authoritative TTL), five minutes for
discovery and JWKS, 256 KiB per entry, and 16 MiB total retained payload. Saving
an integration invalidates its discovery metadata immediately; an unknown JWT
key ID triggers one coalesced JWKS refresh. Expired or failed entries are never
served stale. These caches exchange bounded memory for less DNS, JSON parsing,
and signature-key preparation; they do not cache tokens, sessions, customer
identity, orders, or GraphQL responses and are not shared between backend
processes.

## Commands
- `bun install`
- `bun run dev:frontend`
- `bun run dev:backend`
- `bun run dev`
- `bun run prod:backend`
- `bun run prod`
- `bun run migrate` — apply pending versioned SQL migrations in `database/migrations/` via `scripts/migrate.ts`.
- `bun run format:check`
- `bun run lint`
- `bun run verify:toolchain`
- `bun run check:sql` — standalone SQL parameter validation for backend SQL, schema, and PostgreSQL fixture changes; it is not run by `bun run test`.
- `bun run check:schema-parity` — verify parity between the canonical TypeScript schema and `database/postgres17-schema.sql`.
- `bun run build`
- `bun run test`
- `bun run test:e2e`
- `bun run benchmark:customer-account-cache`

## Docker Compose

Quick start:

```bash
docker compose up --build
```

Run with Firebase Auth emulator mock:

```bash
docker compose -f docker-compose.yml -f docker-compose.mock.yml up --build
```

For full Docker prerequisites, environment setup, ports, teardown, and troubleshooting, see [SETUP.md Docker Compose section](./SETUP.md#6-run-with-docker-compose).

## Verification
- `bun run format:check`
- `bun run check:sql` for backend SQL, schema, or PostgreSQL fixture changes
- `bun run build`
- `bun run test`

## Continuous Deployment (CD)

The repository provides an automated Continuous Deployment pipeline in [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml) alongside [`.github/workflows/integration.yml`](./.github/workflows/integration.yml) and [`.github/workflows/pr-checks.yml`](./.github/workflows/pr-checks.yml):

1. **Automated Verification (`verify`)**: Triggered on pushes to `release` / `release/v*`, SemVer tags (`v*.*.*`), or manual `workflow_dispatch`. Runs `bun install --frozen-lockfile`, `bun run format:check`, `bun run build`, `bun run test`, and `bun run check:sql` on pinned Bun `1.4.2`.
2. **Container Build & Push (`build-and-push`)**: Builds `docker/backend.Dockerfile` and `docker/frontend.Dockerfile` with Buildx GHA layer caching and pushes immutable commit-SHA and release-tagged images to GitHub Container Registry (`ghcr.io/<owner>/festival-backend` and `ghcr.io/<owner>/festival-frontend`).
3. **Target Host Rollout (`deploy`)**: Deploys to the explicitly resolved GitHub Environment (`integration` for `refs/heads/release`, `staging` for `refs/heads/release/v*`, `production` for `refs/tags/v*`, or the selected `workflow_dispatch` environment) using environment-scoped `DEPLOY_HOST`, `DEPLOY_SSH_PRIVATE_KEY`, and `DEPLOY_PUBLIC_URL` via SSH (`cloud-setup/03-prepare-images.sh` and `docker compose --env-file cloud-setup/.env -f cloud-setup/compose.yml up -d --no-build --pull never`).
4. **Post-Deploy Smoke Verification (`smoke-test`)**: Polls `${DEPLOY_PUBLIC_URL}/healthz` (`{"status":"ok"}`) and `${DEPLOY_PUBLIC_URL}/api/organizations/pafe/landing` with retry/backoff before marking the deployment run healthy.
