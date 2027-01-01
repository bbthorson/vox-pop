import type { Context } from 'hono';
import type { PromptFromAccount } from 'shared/types/views';
import { z } from 'zod';
import { fetchAntiphonyAudio, getAntiphonyPosts, listAntiphonyPosts, type AntiphonyResult } from './antiphony-client.js';
import { postIdFromUri, type AntiphonyPostView } from './antiphony-post-view.js';
import { getRemotePosts, remotePostViewToAntiphonyPostView } from './antiphony-remote-posts.js';
import { MAX_AUDIO_SIZE } from './audio-validation.js';
import { errorEnvelope } from './error-envelope.js';
import { logger } from './logger.js';
import {
    deletePersonalPdsPrompts,
    getPersonalPdsPrompts,
    listPersonalPdsPromptsByAuthor,
    type PersonalPdsPromptRecord,
} from './ports/bindings.js';

/**
 * Shared helpers for personal public prompts stored in the author's AT Protocol
 * PDS and registered with Antiphony audio-service mode
 * (`docs/decisions/pds-prompts.md`).
 */

const AUDIO_POST_COLLECTION = 'dev.antiphony.audio.post';
const DID_RE = /^did:[a-z]+:[a-zA-Z0-9._:%-]+$/;
const RKEY_RE = /^[a-zA-Z0-9._:~-]{1,512}$/;

/**
 * Strictly parse a flat public repo URI `at://{did}/dev.antiphony.audio.post/{rkey}`.
 * Rejects `at:space/` URIs, wrong collections, invalid DIDs, and malformed rkeys.
 */
export function parsePdsPromptUri(uri: string): { did: string; rkey: string } | null {
    if (!uri.startsWith('at://')) return null;
    const parts = uri.slice('at://'.length).split('/');
    if (parts.length !== 3) return null;
    const [did, collection, rkey] = parts;
    if (!did || !collection || !rkey) return null;
    if (collection !== AUDIO_POST_COLLECTION) return null;
    if (!DID_RE.test(did)) return null;
    if (!RKEY_RE.test(rkey) || rkey === '.' || rkey === '..') return null;
    return { did, rkey };
}

// ---------------------------------------------------------------------------
// Merged cursor (`v2:<base64url-json>`)
// ---------------------------------------------------------------------------

const MERGED_CURSOR_PREFIX = 'v2:';

const MergedCursorSchema = z.object({
    /** Hosted `listAntiphonyPosts` cursor; `null` = exhausted, absent = start. */
    h: z.string().nullable().optional(),
    /** PDS cursor formatted as `<iso>|<postId>`; `null` = exhausted, absent = start. */
    p: z.string().nullable().optional(),
});

type MergedCursor = z.infer<typeof MergedCursorSchema>;

function encodeMergedCursor(cursor: MergedCursor): string {
    const json = JSON.stringify(cursor);
    return `${MERGED_CURSOR_PREFIX}${Buffer.from(json, 'utf8').toString('base64url')}`;
}

function decodeMergedCursor(raw: string): MergedCursor | null {
    if (!raw.startsWith(MERGED_CURSOR_PREFIX)) return null;
    try {
        const decoded = Buffer.from(raw.slice(MERGED_CURSOR_PREFIX.length), 'base64url').toString('utf8');
        const parsed = MergedCursorSchema.safeParse(JSON.parse(decoded));
        if (!parsed.success) return null;
        if (parsed.data.p && !parsePdsCursor(parsed.data.p)) return null;
        return parsed.data;
    } catch {
        return null;
    }
}

function encodePdsCursor(row: Pick<PersonalPdsPromptRecord, 'createdAt' | 'postId'>): string {
    return `${row.createdAt.toISOString()}|${row.postId}`;
}

function parsePdsCursor(raw: string): { createdAt: Date; postId: string } | null {
    const sep = raw.indexOf('|');
    if (sep <= 0 || sep === raw.length - 1) return null;
    const createdAt = new Date(raw.slice(0, sep));
    const postId = raw.slice(sep + 1);
    if (Number.isNaN(createdAt.getTime()) || !postId) return null;
    return { createdAt, postId };
}

function createdAtMs(item: AntiphonyPostView): number {
    const v = item.record.createdAt;
    const ms = v instanceof Date ? v.getTime() : new Date(v).getTime();
    return Number.isNaN(ms) ? 0 : ms;
}

function badCursorResult<T>(c: Context | null, message: string): AntiphonyResult<T> {
    return {
        ok: false,
        status: 400,
        errorBody: c ? errorEnvelope(c, message) : { success: false, error: { message }, requestId: '' },
    };
}

function remoteFailureToAntiphonyResult<T>(
    c: Context | null,
    res: { kind: string; status: number; message?: string },
): AntiphonyResult<T> {
    const status = res.kind === 'invalid' ? 502 : res.status || 502;
    const message = res.kind === 'xrpc' && res.message ? res.message : 'Antiphony upstream error';
    return {
        ok: false,
        status,
        errorBody: c ? errorEnvelope(c, message) : { success: false, error: { message }, requestId: '' },
    };
}

/** What a prompt's author sees about having collected it, or undefined if they recorded it here. */
export function fromAccountView(row: PersonalPdsPromptRecord | null | undefined): PromptFromAccount | undefined {
    if (!row?.fromAccount) return undefined;
    const { changedAt, stoppedBecause } = row.fromAccount;
    return { changed: changedAt !== null, ...(stoppedBecause ? { stoppedBecause } : {}) };
}

/**
 * List a user's personal prompts (hosted + PDS-backed), newest first.
 * `excludeFromAccount` leaves out the ones collected from other apps.
 *
 * Fast-path: when no `v2:` cursor is passed and either a legacy hosted cursor
 * is passed or the author has no rows in `personal_pds_prompts`, delegates
 * straight to `listAntiphonyPosts` verbatim so existing callers and cursors
 * behave identically.
 */
export async function listAuthorPrompts(
    c: Context | null,
    authorUid: string,
    opts: { limit: number; cursor?: string; excludeFromAccount?: boolean },
): Promise<AntiphonyResult<{ items: AntiphonyPostView[]; nextCursor: string | null }>> {
    const { limit, cursor, excludeFromAccount } = opts;

    const isMergedCursor = cursor?.startsWith(MERGED_CURSOR_PREFIX) === true;
    if (cursor !== undefined && !isMergedCursor) {
        return listAntiphonyPosts(c, { kind: 'prompt', limit, cursor }, { actingActor: authorUid });
    }

    let decoded: MergedCursor | undefined;
    if (isMergedCursor && cursor !== undefined) {
        const parsed = decodeMergedCursor(cursor);
        if (!parsed) return badCursorResult(c, 'Invalid pagination cursor');
        decoded = parsed;
    }

    const hostedCursor = decoded?.h;
    const pdsCursorRaw = decoded?.p;
    const pdsCursor = typeof pdsCursorRaw === 'string' ? parsePdsCursor(pdsCursorRaw) : undefined;
    if (typeof pdsCursorRaw === 'string' && !pdsCursor) {
        return badCursorResult(c, 'Invalid pagination cursor');
    }

    // On a fresh (cursor-less) read, peek Postgres first so accounts with no
    // PDS prompts take the single-hop hosted fast-path.
    if (!decoded) {
        const pdsPeek = await listPersonalPdsPromptsByAuthor(authorUid, { limit, excludeFromAccount });
        if (pdsPeek.items.length === 0) {
            return listAntiphonyPosts(c, { kind: 'prompt', limit }, { actingActor: authorUid });
        }
        return mergePromptPages(c, authorUid, limit, undefined, undefined, pdsPeek, excludeFromAccount);
    }

    return mergePromptPages(c, authorUid, limit, hostedCursor, pdsCursorRaw, undefined, excludeFromAccount);
}

async function mergePromptPages(
    c: Context | null,
    authorUid: string,
    limit: number,
    hostedCursor: string | null | undefined,
    pdsCursorRaw: string | null | undefined,
    prefetchedPds: { items: PersonalPdsPromptRecord[]; hasMore: boolean } | undefined,
    excludeFromAccount: boolean | undefined,
): Promise<AntiphonyResult<{ items: AntiphonyPostView[]; nextCursor: string | null }>> {
    const pdsCursor = typeof pdsCursorRaw === 'string' ? parsePdsCursor(pdsCursorRaw) ?? undefined : undefined;

    const [hostedResult, pdsPage] = await Promise.all([
        hostedCursor === null
            ? Promise.resolve<AntiphonyResult<{ items: AntiphonyPostView[]; nextCursor: string | null }>>({
                  ok: true,
                  status: 200,
                  data: { items: [], nextCursor: null },
              })
            : listAntiphonyPosts(
                  c,
                  { kind: 'prompt', limit, cursor: hostedCursor ?? undefined },
                  { actingActor: authorUid },
              ),
        pdsCursorRaw === null
            ? Promise.resolve({ items: [] as PersonalPdsPromptRecord[], hasMore: false })
            : prefetchedPds
              ? Promise.resolve(prefetchedPds)
              : listPersonalPdsPromptsByAuthor(authorUid, { limit, cursor: pdsCursor, excludeFromAccount }),
    ]);

    if (!hostedResult.ok || !hostedResult.data) {
        return hostedResult;
    }

    const pdsHydrated: { row: PersonalPdsPromptRecord; view: AntiphonyPostView }[] = [];
    if (pdsPage.items.length > 0) {
        const remoteRes = await getRemotePosts(
            c,
            pdsPage.items.map((r) => r.remoteUri),
        );
        if (!remoteRes.ok) {
            return remoteFailureToAntiphonyResult(c, remoteRes);
        }

        const remoteByUri = new Map(remoteRes.data.posts.map((p) => [p.uri, p]));
        const missingIds: string[] = [];
        for (const row of pdsPage.items) {
            const view = remoteByUri.get(row.remoteUri);
            if (!view) {
                missingIds.push(row.postId);
                continue;
            }
            pdsHydrated.push({
                row,
                view: remotePostViewToAntiphonyPostView(view, {
                    authorId: row.authorUid,
                    authorDid: row.authorDid,
                    viewerUid: authorUid,
                }),
            });
        }
        if (missingIds.length > 0) {
            await deletePersonalPdsPrompts(missingIds).catch((err: unknown) =>
                logger.warn(
                    { requestId: c?.get('requestId'), authorUid, missingIds, err },
                    '[personal-pds-prompts] prune missing rows failed',
                ),
            );
        }
    }

    type Candidate =
        | { source: 'pds'; postId: string; ts: number; row: PersonalPdsPromptRecord; view: AntiphonyPostView }
        | { source: 'hosted'; postId: string; ts: number; view: AntiphonyPostView };

    const candidates: Candidate[] = [];
    for (const entry of pdsHydrated) {
        candidates.push({
            source: 'pds',
            postId: entry.row.postId,
            ts: createdAtMs(entry.view),
            row: entry.row,
            view: entry.view,
        });
    }
    for (const view of hostedResult.data.items) {
        candidates.push({
            source: 'hosted',
            postId: postIdFromUri(view.uri),
            ts: createdAtMs(view),
            view,
        });
    }

    candidates.sort((a, b) => {
        if (b.ts !== a.ts) return b.ts - a.ts;
        if (b.postId > a.postId) return 1;
        if (b.postId < a.postId) return -1;
        // Prefer PDS over hosted when both share the same rkey & timestamp.
        return a.source === 'pds' ? -1 : b.source === 'pds' ? 1 : 0;
    });

    const seen = new Set<string>();
    const emitted: Candidate[] = [];
    let emittedHostedCount = 0;
    let emittedPdsCount = 0;
    let lastEmittedHosted: Candidate | null = null;
    let lastEmittedPds: Extract<Candidate, { source: 'pds' }> | null = null;

    // Track duplicate hosted entries shadowed by a PDS copy so we don't think
    // hosted items remain unconsumed.
    const pdsPostIds = new Set(pdsHydrated.map((e) => e.row.postId));
    let shadowedHostedCount = 0;

    for (const item of candidates) {
        if (seen.has(item.postId)) {
            if (item.source === 'hosted' && pdsPostIds.has(item.postId)) {
                shadowedHostedCount++;
            }
            continue;
        }
        if (emitted.length >= limit) break;
        seen.add(item.postId);
        emitted.push(item);
        if (item.source === 'hosted') {
            emittedHostedCount++;
            lastEmittedHosted = item;
        } else {
            emittedPdsCount++;
            lastEmittedPds = item;
        }
    }

    const totalHostedFetched = hostedResult.data.items.length;
    const totalPdsHydrated = pdsHydrated.length;

    let nextH: string | null | undefined;
    if (hostedCursor === null) {
        nextH = null;
    } else if (emittedHostedCount + shadowedHostedCount >= totalHostedFetched && hostedResult.data.nextCursor === null) {
        nextH = null;
    } else if (lastEmittedHosted) {
        nextH = lastEmittedHosted.postId;
    } else if (shadowedHostedCount >= totalHostedFetched && hostedResult.data.nextCursor !== null) {
        nextH = hostedResult.data.nextCursor;
    } else {
        nextH = hostedCursor;
    }

    let nextP: string | null | undefined;
    if (pdsCursorRaw === null) {
        nextP = null;
    } else if (emittedPdsCount >= totalPdsHydrated && !pdsPage.hasMore) {
        nextP = null;
    } else if (lastEmittedPds) {
        nextP = encodePdsCursor(lastEmittedPds.row);
    } else if (totalPdsHydrated === 0 && pdsPage.hasMore) {
        const lastFetched = pdsPage.items[pdsPage.items.length - 1];
        nextP = lastFetched ? encodePdsCursor(lastFetched) : pdsCursorRaw;
    } else {
        nextP = pdsCursorRaw;
    }

    const nextCursor =
        nextH === null && nextP === null
            ? null
            : encodeMergedCursor({
                  ...(nextH !== undefined ? { h: nextH } : {}),
                  ...(nextP !== undefined ? { p: nextP } : {}),
              });
    return {
        ok: true,
        status: 200,
        data: {
            items: emitted.map((e) => e.view),
            nextCursor,
        },
    };
}

/**
 * Batch-fetch posts by id across both personal PDS prompts and hosted posts.
 * Returns a map keyed by `postId`. A failed Antiphony batch leaves that side
 * out (used by best-effort callers such as bulk export title lookups).
 */
export async function getPromptTitlesByIds(
    c: Context | null,
    postIds: string[],
    opts?: { actingActor?: string },
): Promise<Map<string, string>> {
    const titles = new Map<string, string>();
    const uniqueIds = [...new Set(postIds.filter((id) => id.length > 0))];
    if (uniqueIds.length === 0) return titles;

    const pdsMap = await getPersonalPdsPrompts(uniqueIds);
    const pdsRows = [...pdsMap.values()];
    const hostedIds = uniqueIds.filter((id) => !pdsMap.has(id));

    const [hostedRes, remoteRes] = await Promise.all([
        hostedIds.length > 0 ? getAntiphonyPosts(c, hostedIds, opts) : Promise.resolve(null),
        pdsRows.length > 0 ? getRemotePosts(c, pdsRows.map((r) => r.remoteUri)) : Promise.resolve(null),
    ]);

    if (hostedRes?.ok && hostedRes.data) {
        for (const post of hostedRes.data.posts) {
            const title = post.record.title ?? post.record.text;
            if (title) titles.set(postIdFromUri(post.uri), title);
        }
    }

    if (remoteRes?.ok) {
        for (const post of remoteRes.data.posts) {
            const title = post.record.title ?? post.record.text;
            if (title) titles.set(postIdFromUri(post.uri), title);
        }
    }

    return titles;
}

// ---------------------------------------------------------------------------
// MP3 normalization via Antiphony's rendition service
// ---------------------------------------------------------------------------

const NORMALIZE_RETRY_DELAY_MS = 1_500;
const NORMALIZE_TIMEOUT_MS = 25_000;

export type NormalizeMp3Result =
    | {
          ok: true;
          body: ReadableStream<Uint8Array>;
          contentType: string;
          contentLength: number | null;
      }
    | {
          ok: false;
          status: 404 | 502 | 503;
          code: string;
          message: string;
      };

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Fetch audio bytes normalized to MP3 (`audio/mpeg`) for uploading to a user's
 * PDS (`docs/decisions/pds-prompts.md` § MP3 normalization).
 *
 * - If the source is already `audio/mpeg`, reads the raw blob directly.
 * - Otherwise asks Antiphony for `format: 'mp3'` and retries once after a short
 *   backoff on `404` (`AUDIO_NOT_FOUND`), covering the 8s cold-render timeout
 *   documented in `lib/audio-rendition.ts`.
 */
export async function normalizeAudioToMp3(
    c: Context,
    input: { cid: string; mimeType: string; actingActor: string; retryDelayMs?: number },
): Promise<NormalizeMp3Result> {
    const bareMime = input.mimeType.split(';', 1)[0].trim().toLowerCase();
    const source = { blobPath: input.cid, cid: input.cid };

    if (bareMime === 'audio/mpeg') {
        const direct = await fetchAntiphonyAudio(c, source, {
            actingActor: input.actingActor,
            maxBytes: MAX_AUDIO_SIZE,
            timeoutMs: NORMALIZE_TIMEOUT_MS,
        });
        if (!direct.ok) return direct;
        return { ...direct, contentType: 'audio/mpeg' };
    }

    const first = await fetchAntiphonyAudio(c, source, {
        actingActor: input.actingActor,
        format: 'mp3',
        maxBytes: MAX_AUDIO_SIZE,
        timeoutMs: NORMALIZE_TIMEOUT_MS,
    });
    if (first.ok) {
        return { ...first, contentType: 'audio/mpeg' };
    }
    if (first.status !== 404 || first.code !== 'AUDIO_NOT_FOUND') {
        return first;
    }

    const delay = input.retryDelayMs ?? NORMALIZE_RETRY_DELAY_MS;
    if (delay > 0) await sleepMs(delay);

    const retry = await fetchAntiphonyAudio(c, source, {
        actingActor: input.actingActor,
        format: 'mp3',
        maxBytes: MAX_AUDIO_SIZE,
        timeoutMs: NORMALIZE_TIMEOUT_MS,
    });
    if (!retry.ok) return retry;
    return { ...retry, contentType: 'audio/mpeg' };
}
