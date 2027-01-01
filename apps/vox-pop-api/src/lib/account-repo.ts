import { RemoteAudioPostRecordSchema } from 'shared/types/remote-posts';
import { isOverPromptLimit } from 'shared/types/audio-limits';
import type { AccountPrompt } from 'shared/types/channels';
import { z } from 'zod';
import { logger } from './logger.js';
import { parsePdsPromptUri } from './personal-pds-prompts.js';
import { publicHttpsUrl } from './public-host.js';
import { isMintedTid } from './tid.js';

/**
 * Reads the public audio posts in someone's AT Protocol account
 * (`specs/future/account-channel.md` § 5.3). The records are public, so nothing
 * here signs in.
 *
 * The host's address comes from a DID document its owner controls. So every
 * request is HTTPS to a public name, sends no credentials, follows no redirect,
 * and is limited in time and size. Antiphony's `publicRepo` is the model, but
 * it isn't published as a package.
 *
 * Every failure is `unreachable`, a missing repo included: the only thing a
 * caller may conclude is that it couldn't look.
 */

const COLLECTION = 'dev.antiphony.audio.post';
const PAGE_SIZE = 50;
const TIMEOUT_MS = 10_000;
const AUDIO_TIMEOUT_MS = 30_000;
const MAX_JSON_BYTES = 2 * 1024 * 1024;

export type AccountRepoResult<T> = { ok: true; value: T } | { ok: false; reason: string };

/** A record that another app wrote, if it is one Vox Pop can offer. */
export type AccountRecord = { kind: 'prompt'; prompt: AccountPrompt } | { kind: 'other' } | { kind: 'invalid' };

const DidDocumentSchema = z.object({
    id: z.string(),
    service: z.array(z.object({ id: z.string(), type: z.string(), serviceEndpoint: z.unknown() }).loose()).default([]),
});
const RecordSchema = z.object({ uri: z.string(), cid: z.string().min(1).max(256), value: z.unknown() });
const ListRecordsSchema = z.object({ records: z.array(z.unknown()), cursor: z.string().optional() });

const unreachable = (reason: string) => ({ ok: false as const, reason });

async function get(url: URL, timeoutMs: number, accept: string): Promise<AccountRepoResult<Response>> {
    try {
        const res = await fetch(url, {
            redirect: 'manual',
            headers: { accept },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) return { ok: true, value: res };
        await res.body?.cancel().catch(() => undefined);
        return unreachable(`${url.hostname} answered ${res.status}`);
    } catch (err) {
        return unreachable(`${url.hostname}: ${err instanceof Error ? err.name : 'request failed'}`);
    }
}

/** Errors the stream once more than `maxBytes` have passed. */
function capBytes(body: ReadableStream<Uint8Array>, maxBytes: number): ReadableStream<Uint8Array> {
    let total = 0;
    return body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                total += chunk.byteLength;
                if (total > maxBytes) controller.error(new Error('Response too large'));
                else controller.enqueue(chunk);
            },
        }),
    );
}

async function getJson<S extends z.ZodType>(url: URL, schema: S): Promise<AccountRepoResult<z.infer<S>>> {
    const res = await get(url, TIMEOUT_MS, 'application/json');
    if (!res.ok) return res;
    if (!res.value.body) return unreachable(`${url.hostname} sent no body`);
    try {
        const json: unknown = await new Response(capBytes(res.value.body, MAX_JSON_BYTES)).json();
        const parsed = schema.safeParse(json);
        return parsed.success ? { ok: true, value: parsed.data } : unreachable(`${url.hostname} sent an unexpected answer`);
    } catch {
        return unreachable(`${url.hostname} sent an unreadable answer`);
    }
}

function didDocumentUrl(did: string): URL | null {
    if (/^did:plc:[a-z2-7]{24}$/.test(did)) return new URL(`https://plc.directory/${did}`);
    // atproto allows only host-level did:web, with no path.
    const web = /^did:web:([a-zA-Z0-9.-]+)$/.exec(did);
    return web ? publicHttpsUrl(`https://${web[1]}/.well-known/did.json`) : null;
}

/** The host that keeps the account's public records. */
async function resolveHost(did: string): Promise<AccountRepoResult<URL>> {
    const docUrl = didDocumentUrl(did);
    if (!docUrl) return unreachable('unsupported DID');
    const doc = await getJson(docUrl, DidDocumentSchema);
    if (!doc.ok) return doc;
    if (doc.value.id !== did) return unreachable('the DID document is for another account');
    const service = doc.value.service.find(
        (s) => (s.id === '#atproto_pds' || s.id === `${did}#atproto_pds`) && s.type === 'AtprotoPersonalDataServer',
    );
    const host = typeof service?.serviceEndpoint === 'string' ? publicHttpsUrl(service.serviceEndpoint) : null;
    return host ? { ok: true, value: host } : unreachable('the DID document names no usable host');
}

async function xrpcUrl(did: string, method: string, params: Record<string, string>): Promise<AccountRepoResult<URL>> {
    const host = await resolveHost(did);
    if (!host.ok) return host;
    const url = new URL(`/xrpc/${method}`, host.value);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
    return { ok: true, value: url };
}

/** What a record is to Vox Pop (§ 3.4). `uri` must be in `did`'s own account. */
function classify(did: string, raw: unknown): AccountRecord {
    const entry = RecordSchema.safeParse(raw);
    if (!entry.success) return { kind: 'invalid' };
    const at = parsePdsPromptUri(entry.data.uri);
    if (!at || at.did !== did) return { kind: 'invalid' };
    const record = RemoteAudioPostRecordSchema.safeParse(entry.data.value);
    if (!record.success) return { kind: 'invalid' };
    if (record.data.reply || !isMintedTid(at.rkey)) return { kind: 'other' };

    const { durationMs, audio } = record.data.embed;
    return {
        kind: 'prompt',
        prompt: {
            uri: entry.data.uri,
            cid: entry.data.cid,
            title: (record.data.title ?? record.data.text).trim(),
            createdAt: new Date(record.data.createdAt).toISOString(),
            audioCid: audio.ref.$link,
            ...(durationMs !== undefined ? { durationMs } : {}),
            ...(durationMs !== undefined && isOverPromptLimit(durationMs) ? { blocked: 'too-long' as const } : {}),
        },
    };
}

/** One page of the prompts in the account, newest first. */
export async function listAccountPrompts(
    did: string,
    cursor?: string,
): Promise<AccountRepoResult<{ items: AccountPrompt[]; nextCursor: string | null }>> {
    const url = await xrpcUrl(did, 'com.atproto.repo.listRecords', {
        repo: did,
        collection: COLLECTION,
        limit: String(PAGE_SIZE),
        ...(cursor ? { cursor } : {}),
    });
    if (!url.ok) return url;
    const page = await getJson(url.value, ListRecordsSchema);
    if (!page.ok) return page;

    // A host may ignore `limit`; the size cap bounds it, and so does this.
    const records = page.value.records.slice(0, PAGE_SIZE).map((raw) => classify(did, raw));
    const skipped = records.filter((r) => r.kind === 'invalid').length;
    if (skipped > 0) logger.info({ did, skipped }, '[account-repo] skipped records that are not valid audio posts');
    const next = page.value.cursor;
    return {
        ok: true,
        value: {
            items: records.flatMap((r) => (r.kind === 'prompt' ? [r.prompt] : [])),
            // Many hosts send a cursor with the last page too. A cursor that
            // doesn't move, or that we'd refuse to take back, ends the list.
            nextCursor:
                records.length > 0 && next && next !== cursor && next.length <= MAX_CURSOR_LENGTH ? next : null,
        },
    };
}

export const MAX_CURSOR_LENGTH = 512;

/** One record, read again from the account. */
export async function getAccountRecord(uri: string): Promise<AccountRepoResult<AccountRecord>> {
    const at = parsePdsPromptUri(uri);
    if (!at) return unreachable('not a public audio post');
    const url = await xrpcUrl(at.did, 'com.atproto.repo.getRecord', {
        repo: at.did,
        collection: COLLECTION,
        rkey: at.rkey,
    });
    if (!url.ok) return url;
    const record = await getJson(url.value, RecordSchema);
    if (!record.ok) return record;
    if (record.value.uri !== uri) return unreachable('the host answered with another record');
    return { ok: true, value: classify(at.did, record.value) };
}

/** A blob from the account, cut off past `maxBytes`. */
export async function getAccountAudio(
    did: string,
    cid: string,
    maxBytes: number,
): Promise<AccountRepoResult<{ body: ReadableStream<Uint8Array>; contentType: string | null }>> {
    const url = await xrpcUrl(did, 'com.atproto.sync.getBlob', { did, cid });
    if (!url.ok) return url;
    const res = await get(url.value, AUDIO_TIMEOUT_MS, '*/*');
    if (!res.ok) return res;
    return res.value.body
        ? {
              ok: true,
              value: { body: capBytes(res.value.body, maxBytes), contentType: res.value.headers.get('content-type') },
          }
        : unreachable(`${url.value.hostname} sent no body`);
}
