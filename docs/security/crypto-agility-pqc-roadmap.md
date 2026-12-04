# ADR: Crypto-Agility and Post-Quantum Cryptography Readiness

- **Status:** Proposed (Spike)
- **Date:** 2026-12-03
- **Scope:** Festival BFF backend, SolidJS frontend, ingress/egress TLS, external IdPs

## 1. Context & Decision

Cryptographically Relevant Quantum Computers (CRQCs) threaten classical public-key cryptography (RSA, ECDHE, ECDSA) via Shor's algorithm. While CRQCs do not yet exist at scale, encrypted network traffic captured today can be stored and decrypted later—the **Harvest Now, Decrypt Later (HNDL)** threat.

Festival adopts a pragmatic, crypto-agile Post-Quantum Cryptography (PQC) posture aligned with NIST standards:

- **NIST FIPS 203 (`ML-KEM`)** for key encapsulation and hybrid TLS key exchange.
- **NIST FIPS 204 (`ML-DSA`)** for general-purpose digital signatures.
- **NIST FIPS 205 (`SLH-DSA`)** for stateless hash-based signatures where conservative long-term signature assumptions are required.

### Core Decisions

1. **Retain quantum-resistant 256-bit symmetric and hash primitives.** `AES-256-GCM`, `HMAC-SHA256`, and `SHA-256` already provide sufficient post-quantum security margins and will not be replaced.
2. **Prioritize hybrid PQ TLS 1.3 (`X25519MLKEM768`) at ingress and egress.** Transport confidentiality is the only immediate HNDL exposure and is actionable today without application protocol changes.
3. **Build crypto-agility into Festival-owned boundaries.** Decouple key management, envelope metadata, and JWT verification policies from hardcoded classical algorithms so Festival can adopt PQ primitives incrementally without blocking on external Identity Providers (Shopify, Firebase).

## 2. Threat Model & Quantum Risk Assessment

| Threat Category | Quantum Algorithm | Exposure Horizon | Festival Impact & Posture |
| --- | --- | --- | --- |
| **HNDL / Confidentiality** | Shor's algorithm (breaks ECDHE/RSA key exchange) | **Immediate** | Captured ingress/egress TLS traffic containing PII, customer tokens, or checkout sessions could be decrypted retroactively. Mitigate now via hybrid `X25519MLKEM768` TLS 1.3. |
| **Symmetric Encryption & Hashing** | Grover's algorithm (quadratic speedup; halves effective bit strength) | **Low / Already Mitigated** | 256-bit keys and digests (`AES-256-GCM`, `HMAC-SHA256`, `SHA-256`) retain ~128-bit post-quantum security, meeting NIST security level 1+. No primitive replacement required. |
| **Authentication & Digital Signatures** | Shor's algorithm (enables signature forgery) | **Long-term / Upstream-gated** | Forging tokens requires real-time quantum computation at verification time. Currently delegated to Shopify Customer OIDC (`RS256`) and Firebase Admin Auth (`RS256`); transition depends on upstream IdP support. |

```mermaid
flowchart LR
    Client["SolidJS Browser Client"] -->|"Hybrid TLS 1.3 (X25519MLKEM768)"| Ingress["External TLS Terminator + Nginx"]
    Ingress -->|"Internal HTTP + 32-byte Opaque Cookie"| BFF["Festival BFF Backend (Bun 1.4.2)"]
    BFF -->|"AES-256-GCM v2 Envelope at Rest"| DB["PostgreSQL 17 (Private Docker Network)"]
    BFF -->|"TLS 1.3 Egress (BoringSSL)"| Shopify["Shopify APIs & Customer OIDC (RS256)"]
    BFF -->|"TLS 1.3 Egress"| Firebase["Firebase Auth (RS256)"]
```

## 3. Current Cryptographic Inventory & PQ Readiness Matrix

| Surface | Current Primitive | Codebase Location | PQ Readiness | Action |
| --- | --- | --- | --- | --- |
| **Secret encryption at rest** | `AES-256-GCM` v2 envelope + AAD | `packages/backend/src/shopify/encryption.ts` | Quantum-resistant | Retain primitive; implement deferred key rotation and re-encryption (`SECURITY.md`). |
| **Shopify webhooks** | `HMAC-SHA256` + `SHA-256` | `packages/backend/src/commerce/shopify-webhook-service.ts` | Quantum-resistant | No change. |
| **Recovery tokens & idempotency digests** | `randomBytes(32)` + `SHA-256` | `packages/backend/src/checkout/checkout-recovery-helpers.ts`, `packages/backend/src/checkout/class-checkout-execution.ts`, `packages/backend/src/commerce/shopify-order-projection-service.ts` | Quantum-resistant | No change. |
| **Private / internal route tokens** | Opaque secrets + `timingSafeEqual` | `packages/backend/src/routes/private-runtime.routes.ts` | Quantum-resistant | Retain; optionally adopt `ML-DSA-65` signed assertions if distributed verification is needed later. |
| **Ingress TLS** | External TLS terminator in front of Nginx | `nginx/festival.conf`, `docker/nginx.festival.conf` | **Actionable now** | Enable TLS 1.3 with hybrid `X25519MLKEM768` at the TLS termination layer. |
| **Egress TLS** | `node:https` and `fetch()` on Bun `1.4.2` / BoringSSL | `packages/backend/src/customer/customer-account-transport.ts` (`node:https`); `packages/backend/src/domains/commerce-projection/shopify-admin-client.ts`, `packages/backend/src/domains/commerce-projection/shopify-graphql-transport.ts`, `packages/backend/src/domains/commerce-projection/shopify-storefront-client.ts`, `packages/backend/src/clients/stripe-client.ts` (`fetch()`) | **Enforced (`node:https`); runtime-default (`fetch()`)** | `customer-account-transport.ts` enforces `minVersion: "TLSv1.3"` and `ecdhCurve: "X25519MLKEM768:X25519:P-256:P-384"`; `fetch()`-based egress clients inherit Bun/BoringSSL TLS defaults and should be audited if stricter per-client policy is required. |
| **Database transport** | `DB_SSL` (`postgres:17-alpine`) | `packages/backend/src/config/env.ts`, `cloud-setup/compose.yml` | Private network today (`DB_SSL: "false"`) | Require TLS 1.3 + PQ key exchange if PostgreSQL moves across untrusted or cross-host networks. |
| **Shopify Customer OIDC** | Hardcoded `RS256` verification | `packages/backend/src/customer/customer-account-service.ts` | Blocked upstream | Refactor verifier for policy-driven algorithm dispatch; await Shopify PQ JWKS publication. |
| **Firebase Admin Auth** | `firebase-admin` `verifyIdToken` (`RS256`) | `packages/backend/src/auth/firebase-auth-verifier.ts` | Blocked upstream | Track Google/Firebase Admin SDK PQ roadmap; upgrade when supported. |

## 4. Architectural Advantage & PQC Constraints

### BFF Session Pattern Advantage

Post-quantum asymmetric artifacts are substantially larger than classical equivalents: `ML-DSA-65` signatures are ~3.3 KB and `ML-KEM-768` ciphertexts are ~1.09 KB. Applications storing JWTs directly in browser cookies risk breaching the 4 KiB per-cookie ceiling once IdPs issue PQ-signed tokens.

Festival's Backend-for-Frontend (BFF) architecture avoids this constraint entirely: the browser holds only a 32-byte opaque session cookie, while the full encrypted session bundle—including upstream OIDC tokens—is stored server-side in `orgs.shopify_customer_sessions`. Upstream PQ token growth will not affect cookie limits or client request headers.

### Payload & Runtime Constraints

- **Request body limits:** The 64 KiB JSON request body cap in `packages/backend/src/security/request-security.ts` comfortably accommodates individual PQ signatures or encapsulated keys, but must be re-evaluated if future endpoints batch multiple PQ-signed envelopes in a single payload.
- **Container & native dependency hygiene:** Avoid native C/`liboqs` addons in `oven/bun:1.4.2-alpine` containers to preserve deterministic musl/Alpine builds and minimize supply-chain/ABI risk. Rely on BoringSSL or OpenSSL 3.5+ for transport-layer TLS, and use audited pure-TypeScript implementations (`@noble/post-quantum`) if application-layer PQC is introduced.

## 5. Phased Migration Roadmap

### Phase 0: Immediate Transport Hardening (Now)

- [x] Verify external edge ingress TLS (`int.artsfestival.online` via Cloudflare) negotiates TLS 1.3 with hybrid `X25519MLKEM768`.
- [x] Enforce `minVersion: "TLSv1.3"` and `ecdhCurve: "X25519MLKEM768:X25519:P-256:P-384"` on outbound HTTPS transport in `packages/backend/src/customer/customer-account-transport.ts`, and verify BoringSSL PQ group negotiation on pinned Bun `1.4.2` (`www.googleapis.com`, `shopify.com`, `cloudflare.com`).
- [ ] Verify origin-hop PQ TLS between Cloudflare edge and the Ubuntu 24.04 host (Cloudflare Tunnel, Caddy, or Nginx with OpenSSL 3.5+/BoringSSL) and automate the PQ TLS probe in the ops runbook.
- [ ] Document TLS 1.3 + PQ requirements as a mandatory gate before enabling cross-host or managed PostgreSQL (`DB_SSL`).

#### Phase 0 Verification Evidence

- **Local runtime probe (`bun 1.4.5`, Windows x64, 2026-12-03):** Verified TLS 1.3 handshakes against `www.googleapis.com` (`TLSv1.3`, `TLS_AES_256_GCM_SHA384`), `shopify.com` (`TLSv1.3`, `TLS_AES_128_GCM_SHA256`), and `cloudflare.com` (`TLSv1.3`, `TLS_AES_128_GCM_SHA256`).
- **Pinned runtime re-verification (`bun 1.4.2`, 2026-12-03):** Re-verified PQ-only `ecdhCurve: "X25519MLKEM768"` egress handshakes against `www.googleapis.com`, `shopify.com`, and `cloudflare.com` on the pinned runtime (`package.json` `bun@1.4.2`); full `format:check`, `lint`, `build`, and `test` suites passed on Bun `1.4.2`.
- **PQ-only handshake proof:** Connections configured with `minVersion: "TLSv1.3"` and `ecdhCurve: "X25519MLKEM768"` (no classical fallback) succeeded against all three hosts.
- **Control check:** Passing `ecdhCurve: "INVALID_CURVE_XYZ"` threw `ERR_CRYPTO_OPERATION_FAILED: Failed to set ECDH curve`, confirming BoringSSL actively validates and applies `ecdhCurve`.
- **Runtime caveats:** Bun's `getEphemeralKeyInfo()` returns `{}` on TLS 1.3, so PQ group negotiation was confirmed via PQ-only enforcement rather than socket metadata.
- **Egress hardening status:** `packages/backend/src/customer/customer-account-transport.ts` is updated to enforce `minVersion: "TLSv1.3"` and `ecdhCurve: "X25519MLKEM768:X25519:P-256:P-384"` (preferring hybrid PQ with `X25519`, `P-256`, and `P-384` fallback).
- **Ingress confirmation:** `nginx/festival.conf` and `docker/nginx.festival.conf` serve plain HTTP on port `8080` with no `ssl_*` directives; edge TLS is terminated externally.

##### Ingress & Ubuntu 24.04 Guidance

- **Live edge ingress probe (`int.artsfestival.online:443`, Bun `1.4.2`, 2026-12-03):** Confirmed the endpoint is fronted by Cloudflare (`Server: cloudflare`, `HTTP 200` on `/healthz`). A TLS connection with `minVersion: "TLSv1.3"` and PQ-only `ecdhCurve: "X25519MLKEM768"` succeeded (`TLSv1.3`, `TLS_AES_128_GCM_SHA256`).
- **Ubuntu 24.04 (`noble`) OpenSSL caveat:** System OpenSSL on Ubuntu 24.04 is `3.0.x`, which lacks native `X25519MLKEM768` support (requires OpenSSL `3.5+`). For origin or direct TLS termination in front of `127.0.0.1:8080`, use one of:
  - Cloudflare edge + Cloudflare Tunnel (recommended; avoids managing origin TLS certificates and cipher suites directly).
  - Caddy built with Go `1.24+` (`X25519MLKEM768` enabled by default for TLS 1.3).
  - Nginx compiled against OpenSSL `3.5+` or BoringSSL with `ssl_protocols TLSv1.3;` and `ssl_ecdh_curve X25519MLKEM768:X25519;`.
- **Operator PQ-only TLS verification probe:**

```bash
bun -e 'const tls=require("node:tls");const s=tls.connect({host:"int.artsfestival.online",port:443,servername:"int.artsfestival.online",minVersion:"TLSv1.3",ecdhCurve:"X25519MLKEM768"},()=>{console.log(s.getProtocol(),s.getCipher().name);s.end();});s.on("error",e=>{console.error(e.message);process.exit(1);});'
```

### Phase 1: Crypto-Agility Foundations (Next)

- Implement the deferred keyring rotation and background re-encryption workflow for `AES-256-GCM` envelopes in `packages/backend/src/shopify/encryption.ts` (as tracked in `SECURITY.md`).
- Standardize explicit algorithm/version tagging on encrypted envelopes and signed payloads so new algorithms can coexist with legacy formats during transitions.
- Replace hardcoded `RS256` assumptions in `packages/backend/src/customer/customer-account-service.ts` with an allowlist-driven JWT algorithm dispatch policy keyed by JWKS `alg` and `kid`.

### Phase 2: Optional Application-Layer PQC (Demand-Driven)

Introduce application-layer PQC only when a concrete product or compliance use case requires it, using `@noble/post-quantum` with zero native addons:

- Hybrid `X25519 + ML-KEM-768` key wrapping for offline backups or cross-boundary secret escrow.
- `ML-DSA-65` (or `SLH-DSA` for long-lived archival proofs) for tamper-evident audit logs, compliance receipts, or verifiable internal assertions.

### Phase 3: Upstream IdP Transition (Upstream-Gated)

- Monitor Shopify Customer Account OIDC JWKS and Google `firebase-admin` SDK releases for FIPS 204 (`ML-DSA`) or hybrid JWT signature support.
- Enable dual-verification (accepting both classical `RS256` and PQ algorithms via the Phase 1 policy dispatch) during the upstream rollover window, then deprecate classical-only verification once upstream migration completes.

## 6. Non-Goals & Related Documents

### Non-Goals

- **Replacing `AES-256-GCM`, `HMAC-SHA256`, or `SHA-256`:** These primitives are already quantum-resistant at 256-bit strength.
- **Rolling custom cryptography:** All cryptographic primitives must come from audited runtime libraries (BoringSSL/OpenSSL) or audited pure-TS libraries (`@noble/post-quantum`).
- **Blocking product releases on upstream IdP timelines:** Festival will not delay feature delivery waiting for Shopify or Firebase PQC rollouts; crypto-agility ensures readiness when upstream support arrives.

### Related Documents

- `SECURITY.md` — Security baseline, secret encryption, and deferred key-rotation tracking.
- `specs/tech-requirements.md` — Platform runtime, container, and infrastructure requirements.
- `specs/bounded-contexts-2026.md` — Domain boundaries and BFF ownership model.
