# Off-protocol identity (Job 2) — decision record

**Status:** Bridge 3 implemented (2026-12-29); Stage 1 XRPC boundary live (2026-12-30); Phase 2 Step 3 cutover to Switchboard 0.2.0 (`@phonicfactory/switchboard-shared` / `@phonicfactory/switchboard-client`) and retirement of `apps/telephony` (2026-12-30).

Phone numbers and email addresses are spoofable, recycled, and SIM-swappable.
Resolving an off-protocol identifier (`+1...`, future email) to a Vox Pop `uid`
or AT Protocol DID must **never** collapse into a boolean. Every resolution
carries an explicit **confidence tier**, optional carrier/forwarding evidence,
and freshness metadata.

## Confidence tiers

Ordered from weakest to strongest (`packages/shared/types/off-protocol-identity.ts`):

| Tier | Meaning | Allowed uses |
|---|---|---|
| `unverified` | Raw Caller ID with no attestation (`passed_b`, `passed_c`, `none`), or explicit `TN-Validation-Failed*`. | Capture voicemail into an isolated unverified caller row; never bypass screening, never attribute to a verified owner/DID, never touch private Spaces. |
| `carrier_attested` | STIR/SHAKEN `A` attestation (`TN-Validation-Passed-A`) paired with a known/fresh phone binding. | Screening allowlist ring-through bypass and honest voicemail attribution; **not** sufficient for private Spaces or authoritative DID identity. |
| `sms_verified` | Active SMS OTP (`auth-otp`) or post-call `/c/[token]` / `YES` confirmation (subject to freshness decay). | Web responder replies, confirming unverified voicemails (never `failed` STIR), future phone-addressed private prompts; **not** sufficient for DID-addressed private prompts. |
| `did_authenticated` | Cryptographic AT Protocol OAuth (or future service-auth proof). | DID-addressed private prompts, creator dashboard, authoritative DID identity (`requireAdmin` also requires `audience === 'creator'`). |

## Job 2 module boundary & XRPC graduation path

- Shared contract: `packages/shared/types/off-protocol-identity.ts` (Zod schemas including `GetVoicemailRoutingInputSchema` / `GetVoicemailRoutingOutputSchema`, decay constants, pure helpers `parseStirVerstat`, `meetsConfidence`, `isPhoneBindingStale`, `callerProvenanceLabel`).
- Shared NSIDs: `packages/shared/nsid.ts` defines `VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity` (`audio.voxpop.identity.resolveOffProtocol`) and `VOXPOP_XRPC_NSID.GetVoicemailRouting` (`audio.voxpop.voicemail.getRouting`).
- Domain module: `apps/vox-pop-api/src/lib/off-protocol-identity.ts` (`resolveOffProtocolIdentity`, `evaluateCallScreening`, `sessionConfidence`, `canAccessDidPrivatePrompt`, `unbindPhoneIdentity`) and shared voicemail target resolver `apps/vox-pop-api/src/lib/voicemail-routing-targets.ts`.
- Internal HTTP boundary (legacy, kept for compatibility): `apps/vox-pop-api/src/adapters/inbound/rest/system-identity.ts` (`POST /api/v1/system/identity/resolve`) and `apps/vox-pop-api/src/adapters/inbound/rest/system-voicemail.ts` (`GET|POST /api/v1/system/voicemail/routing`), formerly called by the retired `apps/telephony` over system-auth.
- `POST /api/v1/system/users/by-phone` delegates to `resolveOffProtocolIdentity` while remaining backward compatible.
- **Stage 1 XRPC boundary (live):** `apps/vox-pop-api/src/adapters/inbound/xrpc/index.ts` mounts a plain `Hono` router at `/xrpc` (excluded from OpenAPI) secured with `@phonicfactory/atproto-cf-auth/service-auth` (`apps/vox-pop-api/src/middleware/xrpc-service-auth.ts`, `seen_tokens` replay guard in migration `0039_xrpc_service_auth_replay.sql`):
  - `POST /xrpc/audio.voxpop.identity.resolveOffProtocol` — defaults `createUnverified` to `false` (unlike the internal telephony route) so external callers cannot accidentally create orphan unverified user rows; `createUnverified: true` is rejected with `403` unless the caller holds the `provision` role in `XRPC_SERVICE_AUTH_CALLERS`.
  - `POST /xrpc/audio.voxpop.voicemail.getRouting` — accepts `{ did }` or `{ uid }` (XOR) plus optional `{ callerPhone, stirVerstat, forwarded }` and returns `{ default, options, screening? }` directly.
  - All data stays in `apps/vox-pop-api`'s existing Neon Postgres. **Phase 2 Step 3** retired `apps/telephony` and cut telephony over to the standalone Switchboard service (`https://switchboard.bbthorson.workers.dev`), with recording/verification/SMS-confirm callbacks arriving at `/xrpc/audio.voxpop.telephony.*`.

## Call screening & voicemail policy

Evaluated by `evaluateCallScreening` inside `POST /api/v1/system/voicemail/routing`
(keeping caller phone PII out of URL query strings):

| Incoming signal | Allowlist (`allow`) rule | Screen (`screen`) rule | Voicemail capture | Post-call confirmation SMS |
|---|---|---|---|---|
| `TN-Validation-Passed-A` + fresh binding | `allow_bypass` (`allowlist_attested`) | `screen` | Attributed to verified binding (`carrier_attested`) | Not sent |
| `TN-Validation-Passed-A` + stale binding (>90d carrier / >180d SMS) | `voicemail_only` (`allowlist_binding_stale`) | `screen` | Attributed (`carrier_attested`, logged stale) | Not sent |
| `TN-Validation-Passed-B` or `C` | `voicemail_only` (`allowlist_requires_stir_a`) | `screen` | Isolated unverified caller row (`unverified`) | Sent (with `replyPostId`) |
| Absent `StirVerstat` (`none`), e.g. forwarded call | `voicemail_only` (`allowlist_forwarded_stripped` when forwarded, else `allowlist_requires_stir_a`) | `screen` | Isolated unverified caller row (`unverified`) — **never breaks real forwarded voicemails** | Sent (with `replyPostId`) |
| `TN-Validation-Failed*` | `voicemail_only` (`allowlist_stir_failed`) | `screen` | Isolated unverified caller row (`unverified`, `stirAttestation: 'failed'`) | **Suppressed** |

When a caller confirms via SMS `YES` or `/c/[token]`, `apps/vox-pop-api/src/adapters/outbound/postgres/caller-verification-store.ts`
calls `upgradeReplyProvenanceToSmsVerified` (`apps/vox-pop-api/src/adapters/outbound/postgres/reply-app-enrichment.ts`),
which upgrades `reply_enrichments.caller_confidence` from `'unverified'` to `'sms_verified'` **only** when
`caller_stir_attestation IS DISTINCT FROM 'failed'`.

## Freshness, decay, and Twilio Verify

- `users.phone_verified_at` and `users.phone_verification_method` (migration `apps/vox-pop-api/migrations/0038_off_protocol_identity.sql`) track binding freshness.
- **SMS-verified bindings** (`sms_otp`, `sms_confirmation`, `legacy_backfill`) decay after **180 days** (`SMS_PHONE_BINDING_TTL_DAYS`).
- **Carrier-only bindings** (`carrier_stir_a`) decay after **90 days** (`CARRIER_PHONE_BINDING_TTL_DAYS`).
- Carrier `passed_a` calls never downgrade an existing SMS-verified row's method or timestamp.
- Re-verifying via SMS OTP or confirmation refreshes `phone_verified_at`; unbinding clears both `phone_verified_at` and `phone_verification_method`.

**Note on Twilio Verify:** Twilio Verify is a strong *pluggable provider* behind
the `sms_verified` tier (already used by `apps/vox-pop-api/src/adapters/inbound/rest/auth-otp.ts`
for fraud guard, SMS-pumping protection, and future silent network auth), and
Twilio Lookup v2 (SIM-swap / reassigned-number checks) is a useful future
freshness signal. Verify still only proves point-in-time possession — it does
not replace the 180-day decay window or inbound `YES` confirmation matching in
`caller_verifications`.

## Private prompts boundary

PR #13 noted that a 12-hour SMS responder session could open DID-addressed
private prompts for an account that also had a linked DID. Bridge 3 closes this:

- `AccessTokenClaims` / `SessionJwtClaims` carry a signed `confidence` claim (`apps/vox-pop-api/src/lib/auth/session-jwt.ts`).
- `apps/vox-pop-api/src/adapters/inbound/rest/auth-atproto-responder.ts` reads the stored `bluesky_did` from Postgres (never request body) and stamps `{ did, confidence: 'did_authenticated' }`.
- `apps/vox-pop-api/src/adapters/inbound/rest/auth-otp.ts` stamps `{ confidence: 'sms_verified' }` and never sets `did`.
- `apps/vox-pop-api/src/middleware/admin-auth.ts` additionally enforces `session.audience === 'creator'` so an ATProto responder JWT carrying `did` can never reach `/admin/*`.
- `apps/vox-pop-api/src/lib/private-prompt-access.ts` delegates to `canAccessDidPrivatePrompt`, requiring `did_authenticated` confidence, live linked DID equality, and JWT `did` claim equality (if present). Every refusal still returns `404`.
- In-flight legacy JWTs without `confidence` fall back safely: `creator` with `did` → `did_authenticated`, `responder` → `sms_verified`.

**Future phone-addressed private prompts** will plug into Job 2 directly by
requiring `meetsConfidence(sessionConfidence(session), 'sms_verified')` plus a
fresh (`!stale`) phone binding on the target number — never `unverified` or
`carrier_attested` alone.

## Follow-up (frontend)

Reply provenance is persisted in `reply_enrichments` (`caller_channel`,
`caller_confidence`, `caller_stir_attestation`, `caller_forwarded`,
`caller_verified_at`), exposed to the prompt owner on `ComposedReplyView`
(`apps/vox-pop-api/src/lib/composed-reply-view.ts`) and `ReplyView`
(`packages/shared/types/views.ts`), and stripped from `ReplyViewPublicSchema`
/ `toReplyViewPublic`.

**UI implementation:** rendered via `CallerProvenanceBadge`
(`apps/web/src/components/features/dashboard/CallerProvenanceBadge.tsx`) on
`apps/web` inbox items (`ReplyListItem` and `ReplyDetailPanel`), mapping
each confidence tier to a short trust badge (*"Bluesky Verified"*,
*"SMS Verified"*, *"STIR A"*, *"Unverified"*, or *"Verification Failed"*)
paired with the honest `callerProvenanceLabel` description from
`packages/shared/types/off-protocol-identity.ts` (*"Verified by Bluesky"*,
*"Verified by text"*, *"Verified by carrier"*, *"Unverified caller ID"*, or
*"Unverified caller ID (attestation failed)"*).
