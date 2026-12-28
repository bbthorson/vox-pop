# Personal public prompts on the user's PDS — decision record

**Status:** Bridge 2 (2026-12-28). Implemented across three stacked PRs:
PR 1 (BFF schema, index, MP3 normalization, registration routes, unified reads,
visibility guard, archive/delete/erasure, `remote.gone` cleanup), PR 2 (narrow
opt-in OAuth scope with coexistence and `apps/web` PDS write/delete routes),
and PR 3 (Account settings connection row, composer routing with fallback,
voicemail greeting checkbox, unlist guard, feature catalog entry, and smoke
script).

## Decision

Creators with a linked AT Protocol account can **opt in** to publishing their
personal **public** prompts (and opted-in public voicemail greetings) directly
to their own PDS repository as `at://{userDid}/dev.antiphony.audio.post/{rkey}`,
registered with Antiphony's Phase A audio-service mode (`bytesFrom: 'fetch'`).
This unlocks cross-app discovery (Kinship, Bardcast, and future Dialer clients)
directly from a creator's DID without a central Vox Pop directory.

| Prompt kind | Written to user's PDS? | Why |
|---|---|---|
| Personal public prompt (opted in) | **Yes** | Public by intent; discoverable via `listRecords` and firehose |
| Personal public voicemail greeting (opted in) | **Yes** | Same record shape, pinned as default via voicemail routing |
| Unlisted prompt (`docs/decisions/unlisted-prompts.md`) | **No** | Flat repo records are publicly enumerable via `listRecords` |
| Private 1:1 prompt (`docs/decisions/private-prompts.md`) | **No** | Must stay inside `audio.voxpop.space.private` |
| Org prompt (`specs/organizations.md`) | **No** | Owned by the org DID, not a personal account |
| Phone-only or unconnected creator | **No** | Falls back seamlessly to Vox Pop's hosted app-DID path |

## URL & ID mapping

- **Canonical `postId` = the PDS record's 13-character TID `rkey`.**
- Public URL stays `/@handle/{rkey}`, embed stays `/p/{rkey}`, and voicemail
  routing and `prompt_app_state` stay keyed by `post_id = rkey`.
- `personal_pds_prompts` (`apps/vox-pop-api/migrations/0037_personal_pds_prompts.sql`)
  stores `(post_id PRIMARY KEY, author_uid, author_did, remote_uri UNIQUE, remote_cid, created_at)`
  with an index on `(author_uid, created_at DESC, post_id DESC)`.
- **Future promote-to-PDS compatibility:** because `postId` is a TID `rkey` and
  `com.atproto.repo.createRecord` accepts an explicit `rkey`, a prompt saved on
  the hosted fallback path can later be pushed to the creator's PDS under the
  same `rkey`, keeping `/@handle/{rkey}` and `prompt_app_state` intact.

## MP3 normalization (`audio/mpeg`) before PDS `uploadBlob`

Browser `MediaRecorder` WebM recordings are sniffed by Bluesky's PDS
(`mimeTypeFromStream`) as `video/webm` (and generic MP4 as `video/mp4`). That
breaks both `blob:audio/*` OAuth scopes and Antiphony's
`dev.antiphony.embed.audio` (`accept: ["audio/*"]`), and causes Safari/iOS
seek and playback bugs.

Before uploading to the user's PDS:

1. `apps/web` calls the BFF system endpoint
   `POST /api/v1/system/audio/normalize-mp3`
   (`apps/vox-pop-api/src/adapters/inbound/rest/system-audio-normalize.ts`).
2. If the uploaded blob is already `audio/mpeg`, the BFF streams those bytes
   straight back from Antiphony.
3. Otherwise, the BFF reads `dev.antiphony.audio.getAudio` with `format: 'mp3'`
   (`apps/vox-pop-api/src/lib/personal-pds-prompts.ts`). Antiphony's first
   on-demand ffmpeg pass can return `404` past its 8s cold-render timeout while
   still finishing in R2 (`apps/vox-pop-api/src/lib/audio-rendition.ts`), so the
   helper retries once after a short backoff on `404`.
4. `apps/web` uploads the normalized MP3 bytes to the creator's PDS via
   `com.atproto.repo.uploadBlob` (`Content-Type: audio/mpeg`), uses the
   returned PDS `BlobRef` (`mp3Cid`) when writing `dev.antiphony.audio.post`,
   and passes `{ uri, cid }` to `POST /api/v1/prompts/register-pds`
   (`apps/vox-pop-api/src/adapters/inbound/rest/prompts-pds.ts`).
5. **Why `bytesFrom: 'fetch'`:** Antiphony fetches and verifies the record and
   MP3 blob directly from the user's PDS (`com.atproto.repo.getRecord` +
   `com.atproto.sync.getBlob`). That avoids a redundant MP3 re-upload to
   Antiphony and immediately proves public PDS readability for cross-app
   discovery.

## OAuth scope & coexistence (PR 2)

Sign-in stays bare `atproto` (identity only) and never re-prompts existing
creators. PDS prompt publishing uses a separate, narrow, opt-in scope on the
existing `apps/web` OAuth client (`apps/web/src/lib/atproto/auth.ts`):

- `repo:dev.antiphony.audio.post?action=create&action=delete blob:audio/*`
- Kept strictly separate from `ATMOSPHERE_POST_SCOPE`
  (`apps/web/src/lib/atproto/posting-scope.ts`).
- Because `@bbthorson/atproto-cf-auth` keeps one session per DID
  (`oauth:${did}`), the granted scope string is persisted beside it under
  `oauth-scope:${did}` (cleared by `deleteOAuthSessionForDid` in
  `apps/vox-pop-api/src/adapters/outbound/postgres/atproto-oauth-store.ts`).
  Authorizing a second capability requests the union of already-granted and
  newly requested scopes so neither connection clobbers the other.

## Reply-space linkage & Antiphony `0.12.11` prerequisite

Replies from web, embed, and voicemail continue to land privately in Vox Pop's
hosted reply space `at:space/did:web:did.voxpop.audio/audio.voxpop.space.replies/{rkey}`,
pointing at `{ uri: "at://{userDid}/dev.antiphony.audio.post/{rkey}", cid }`.

Today `bbthorson/antiphony`'s `AudioPostService.resolveReplyBranch` checks only
the hosted `posts` table, so a hosted reply whose parent is a `remote_posts` URI
fails with `404 Parent post not found`. The small additive change needed
upstream in `bbthorson/antiphony` (`0.12.11`) is:

1. **`createPost` / `resolveReplyBranch`:** when `reply.parent.uri` is not in
   hosted `posts`, look up `remote_posts` for the same `originAppId` (require
   flat public `space === null`, `kind === 'prompt'`, matching `cid`, and
   `reply.root === reply.parent`), and accept optional tenant-asserted
   `rootAuthorId` so `posts.root_author_id` is populated (keeping
   `listPosts?rootAuthor=` inbox, search, and exports working unchanged).
2. **`getThread`:** accept an optional `parentUri` parameter for hosted replies
   whose `reply_parent_uri` is a remote prompt URI (`queryReplies` already
   indexes and queries `reply_parent_uri`).

Until `0.12.11` ships, `apps/vox-pop-api/src/adapters/inbound/rest/prompts-replies.ts`
confirms the PDS prompt exists via `getRemotePost` and returns an empty page
instead of `404` when `getThread` answers `404` for a personal PDS prompt.

## Failure, retry, visibility, archive, deletion & erasure

- **Expired or unconnected PDS session:** publishing automatically falls back
  to the hosted `POST /api/v1/prompts` path with a warning toast so a recorded
  take is never lost; the prompt can be pushed to the user's PDS later under
  the same TID `rkey`.
- **Registration failure rollback:** if `POST /api/v1/prompts/register-pds`
  fails after `com.atproto.repo.createRecord`, `apps/web` deletes the PDS
  record (`com.atproto.repo.deleteRecord`) so no unregistered public record is
  left dangling.
- **Unlisting (`PATCH /api/v1/prompts/{postId}/visibility`):** returning
  `unlisted` is refused with `400` on PDS-backed prompts because a public PDS
  repo is enumerable via `listRecords`. Moving an existing hosted unlisted
  prompt to `public` stays hosted (preserving its URI and replies).
- **Archiving (`PATCH /api/v1/prompts/{postId}/status`):** pure app state in
  `prompt_app_state` (404s on Vox Pop public/voicemail reads and refuses new
  replies); leaves the PDS record untouched.
- **External PDS deletion:** Antiphony's deletion sweep emits `remote.gone`;
  `apps/vox-pop-api/src/adapters/inbound/rest/antiphony-webhook.ts` deletes the
  `personal_pds_prompts` row and calls `deletePostAppState([postId])`.
- **Explicit deletion:** `DELETE /api/v1/prompts/{postId}/pds` unregisters the
  post from Antiphony, removes the `personal_pds_prompts` row, clears app state,
  and deletes the empty reply space.
- **Account erasure (`apps/vox-pop-api/src/lib/account-erasure.ts`):**
  unregisters every `personal_pds_prompts` URI from Antiphony, cleans up reply
  spaces, app state, and `oauth-scope:${did}`, and leaves the user's own PDS
  repo intact.

## Live mainnet Bluesky PDS smoke-test checklist

Run the automated end-to-end check with `VOXPOP_SESSION_TOKEN=... node scripts/smoke-pds-prompts.mjs` (pass `--keep` to inspect the record afterwards), then verify the remaining browser and cross-app items:

1. Connect PDS prompts from an opted-in Bluesky mainnet account.
2. Inspect `/api/v1/atproto/client-metadata.json` and verify the PDS consent
   screen lists only `repo:dev.antiphony.audio.post?action=create&action=delete`
   and `blob:audio/*` (not Bluesky feed posting).
3. Record a browser WebM prompt with "Show on my profile" ticked (and test one
   with "Use as my voicemail greeting" ticked).
4. Call `com.atproto.repo.getRecord` on the user's PDS and confirm the record
   exists at `at://{did}/dev.antiphony.audio.post/{rkey}` with
   `embed.audio.mimeType === 'audio/mpeg'` (never `video/webm`).
5. Call `com.atproto.sync.getBlob` on the PDS and verify `200` with MP3 bytes.
6. Verify Antiphony `getRemotePost` shows the registered post, transcript,
   waveform, and playback URL.
7. Verify the prompt appears in `GET /api/v1/prompts`,
   `GET /api/v1/prompts/by-author/{uid}`, `/@handle`, `/@handle/{rkey}`, embed,
   and voicemail routing.
8. Create an unlisted prompt and verify it does **not** appear in the user's
   PDS `com.atproto.repo.listRecords`.
9. Verify `PATCH /api/v1/prompts/{rkey}/visibility` with `{ visibility: 'unlisted' }`
   returns `400`.
10. Delete the prompt (and test deleting a second record directly on the PDS)
    and confirm `remote.gone` / `DELETE /{rkey}/pds` clears `personal_pds_prompts`
    and `prompt_app_state`.
