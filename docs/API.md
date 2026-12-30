---
status: active
last_validated: 2026-12-06
---

# Vox Pop API Documentation Index

Vox Pop defaults to **code and configuration files as the single source of truth** for API contracts. This keeps documentation in sync with execution and prevents manual documentation drift.

---

## 1. Public Platform API (Open Core)
The public REST API (`/api/v1/*`) on Antiphony handles core platform resources (identity, prompts, replies, and audio blobs).

*   **Antiphony Repository**: [github.com/phonicfactory/antiphony](https://github.com/phonicfactory/antiphony)
    *   This is the standalone open-core service defining post, profile, and tenant lexicon declarations.
*   **Interactive Reference**: Renders via Scalar at [docs.antiphony.dev](https://docs.antiphony.dev) (our developer docs site).
*   **Implementation**: Open-core route handlers are defined in the standalone Antiphony service (`api.antiphony.dev`).

---

## 2. App-Specific & Internal APIs
Internal endpoints, webhooks, and BFF (Backend-for-Frontend) endpoints are documented locally within their respective application directories.

*   **App API / BFF Gateway (`apps/vox-pop-api/`)**:
    *   The single `/api/v1/*` API origin for every client (`apps/web`, `apps/public`, `apps/embed`, `apps/mobile`).
    *   Serves prompts, replies, pending/direct audio uploads, inbound audio webhooks (`/api/v1/ingest/{id}`), people CRM (`/api/v1/people/*`), screening rules, notifications, connectors, organizations, and user sessions.
    *   **OpenAPI Specification**: Emitted at [`apps/vox-pop-api/openapi.json`](../apps/vox-pop-api/openapi.json) (regenerate with `npm run openapi -w @vox-pop/api`). The partner-facing subset — routes accepting the `api` audience (exports, audio upload, reply creation), plus flagged public routes (the key exchange, the export's download link, inbound audio webhooks, and the embed widget's three calls) — is emitted beside it at [`apps/vox-pop-api/openapi.public.json`](../apps/vox-pop-api/openapi.public.json) by the same command.
    *   **Versioning and stability**: only `openapi.public.json` is versioned and carries a stability promise; see [`docs/api-versioning.md`](api-versioning.md) for what counts as breaking, how `info.version` moves and how deprecation is announced. The internal `openapi.json` carries no promise.
    *   **Location**: [apps/vox-pop-api/](../apps/vox-pop-api/) (Hono route declarations in `src/adapters/inbound/rest/`).
*   **Internal System API (`/api/v1/system/*`)**:
    *   Shared-secret bearer authenticated callbacks between trusted sibling services (`apps/web`, `apps/public`; formerly `apps/telephony`).
    *   **Location**: Documented in [`docs/system-api.md`](system-api.md) (intentionally excluded from `openapi.json`).
*   **Creator Dashboard Same-Origin Endpoints (`apps/web/`)**:
    *   Endpoints that must remain origin-bound: session cookie minting and teardown (`/api/v1/auth/session`), the AT Protocol OAuth cluster (`/api/v1/atproto/*`), and CSP violation reporting (`/api/v1/csp-report`).
    *   **Location**: `apps/web/src/app/api/v1/*` (authoritative list in `SAME_ORIGIN_PATHS` in `packages/bff-client/client.ts`).
*   **Telephony Integration (Switchboard + BFF)**:
    *   Call-forwarding configuration and phone lookup live on the BFF (`/api/v1/users/me/call-forwarding`, `/api/v1/users/me/phone-lookup`), delegating Twilio operations to the shared Switchboard service (`https://switchboard.bbthorson.workers.dev`). Inbound recording handoff, forwarding verification, and caller SMS confirmation arrive at `/xrpc/audio.voxpop.telephony.*` (retired standalone `apps/telephony/`).
*   **Public Site Endpoints (`apps/public/`)**:
    *   Public oEmbed discovery (`/api/oembed`) and CSP reporting (`/api/csp-report`).
    *   **Location**: `apps/public/src/pages/api/*`.
