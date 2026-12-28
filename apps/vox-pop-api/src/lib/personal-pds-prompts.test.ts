import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Context } from 'hono';
import { makeAntiphonyPost } from '../testing/factories.js';
import type { PersonalPdsPromptRecord } from './ports/bindings.js';

vi.mock('./antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('./antiphony-client.js')>()),
    listAntiphonyPosts: vi.fn(),
    getAntiphonyPosts: vi.fn(),
    fetchAntiphonyAudio: vi.fn(),
}));

vi.mock('./antiphony-remote-posts.js', async (orig) => ({
    ...(await orig<typeof import('./antiphony-remote-posts.js')>()),
    getRemotePosts: vi.fn(),
}));

vi.mock('./ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('./ports/bindings.js')>()),
    listPersonalPdsPromptsByAuthor: vi.fn(),
    getPersonalPdsPrompts: vi.fn(),
    deletePersonalPdsPrompts: vi.fn(async () => undefined),
}));

const {
    parsePdsPromptUri,
    listAuthorPrompts,
    getPromptTitlesByIds,
    normalizeAudioToMp3,
} = await import('./personal-pds-prompts.js');
const { listAntiphonyPosts, getAntiphonyPosts, fetchAntiphonyAudio } = await import('./antiphony-client.js');
const { getRemotePosts } = await import('./antiphony-remote-posts.js');
const {
    listPersonalPdsPromptsByAuthor,
    getPersonalPdsPrompts,
    deletePersonalPdsPrompts,
} = await import('./ports/bindings.js');

const fakeContext = {
    get: () => 'req-1',
} as unknown as Context;

const pdsRow = (postId: string, iso: string, authorDid = 'did:plc:alice'): PersonalPdsPromptRecord => ({
    postId,
    authorUid: 'u-alice',
    authorDid,
    remoteUri: `at://${authorDid}/dev.antiphony.audio.post/${postId}`,
    remoteCid: `bafy-${postId}`,
    createdAt: new Date(iso),
});

const remoteView = (postId: string, iso: string, title?: string, text = `body ${postId}`, authorDid = 'did:plc:alice') => ({
    uri: `at://${authorDid}/dev.antiphony.audio.post/${postId}`,
    cid: `bafy-${postId}`,
    kind: 'prompt' as const,
    authorDid,
    verified: 'fetched' as const,
    deletionCheck: 'sweep' as const,
    available: true,
    registeredAt: iso,
    record: {
        ...(title ? { title } : {}),
        text,
        createdAt: new Date(iso),
    },
    embed: {
        $type: 'dev.antiphony.embed.audio#view' as const,
        url: `https://media.example.com/${postId}.mp3`,
        durationMs: 1200,
    },
});

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(deletePersonalPdsPrompts).mockResolvedValue(undefined);
});

describe('parsePdsPromptUri', () => {
    it('parses a flat dev.antiphony.audio.post URI', () => {
        expect(parsePdsPromptUri('at://did:plc:abc123/dev.antiphony.audio.post/3l7abc')).toEqual({
            did: 'did:plc:abc123',
            rkey: '3l7abc',
        });
        expect(parsePdsPromptUri('at://did:web:example.com/dev.antiphony.audio.post/r_1-2')).toEqual({
            did: 'did:web:example.com',
            rkey: 'r_1-2',
        });
    });

    it('rejects space URIs, wrong collections, invalid DIDs, and bad rkeys', () => {
        expect(parsePdsPromptUri('at:space/did:plc:abc/audio.voxpop.space.replies/r1')).toBeNull();
        expect(parsePdsPromptUri('at://did:plc:abc/app.bsky.feed.post/r1')).toBeNull();
        expect(parsePdsPromptUri('at://not-a-did/dev.antiphony.audio.post/r1')).toBeNull();
        expect(parsePdsPromptUri('at://did:plc:abc/dev.antiphony.audio.post/..')).toBeNull();
        expect(parsePdsPromptUri('at://did:plc:abc/dev.antiphony.audio.post/a/b')).toBeNull();
    });
});

describe('listAuthorPrompts', () => {
    it('takes the hosted fast-path when the author has no PDS prompts', async () => {
        vi.mocked(listPersonalPdsPromptsByAuthor).mockResolvedValue({ items: [], hasMore: false });
        const hosted = makeAntiphonyPost({ id: 'h1', kind: 'prompt', authorId: 'u-alice' });
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { items: [hosted], nextCursor: 'h1' },
        });

        const res = await listAuthorPrompts(fakeContext, 'u-alice', { limit: 10 });

        expect(res.ok).toBe(true);
        expect(res.data).toEqual({ items: [hosted], nextCursor: 'h1' });
        expect(getRemotePosts).not.toHaveBeenCalled();
    });

    it('delegates legacy (non-v2) cursors directly to listAntiphonyPosts', async () => {
        vi.mocked(listAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { items: [], nextCursor: null },
        });

        await listAuthorPrompts(fakeContext, 'u-alice', { limit: 10, cursor: 'legacy-rkey' });

        expect(listPersonalPdsPromptsByAuthor).not.toHaveBeenCalled();
        expect(listAntiphonyPosts).toHaveBeenCalledWith(
            fakeContext,
            { kind: 'prompt', limit: 10, cursor: 'legacy-rkey' },
            { actingActor: 'u-alice' },
        );
    });

    it('rejects malformed v2 cursors with 400', async () => {
        const res = await listAuthorPrompts(fakeContext, 'u-alice', { limit: 10, cursor: 'v2:not-base64!!!' });
        expect(res.ok).toBe(false);
        expect(res.status).toBe(400);
    });

    it('merges hosted and PDS prompts newest-first, dedupes preferring PDS, and paginates with v2 cursor', async () => {
        const p1 = pdsRow('p1', '2026-10-03T00:00:00.000Z');
        const p2 = pdsRow('p2', '2026-10-01T00:00:00.000Z');
        const hNew = makeAntiphonyPost({
            id: 'h1',
            kind: 'prompt',
            authorId: 'u-alice',
            record: { text: 'hosted new', createdAt: '2026-10-02T00:00:00.000Z' },
        });
        const hDup = makeAntiphonyPost({
            id: 'p1',
            kind: 'prompt',
            authorId: 'u-alice',
            record: { text: 'hosted dup', createdAt: '2026-10-03T00:00:00.000Z' },
        });

        vi.mocked(listPersonalPdsPromptsByAuthor)
            .mockResolvedValueOnce({ items: [p1, p2], hasMore: false })
            .mockResolvedValueOnce({ items: [p2], hasMore: false });
        vi.mocked(listAntiphonyPosts)
            .mockResolvedValueOnce({ ok: true, status: 200, data: { items: [hDup, hNew], nextCursor: null } })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { items: [], nextCursor: null } });
        vi.mocked(getRemotePosts)
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                data: {
                    posts: [
                        remoteView('p1', '2026-10-03T00:00:00.000Z', 'PDS 1'),
                        remoteView('p2', '2026-10-01T00:00:00.000Z', 'PDS 2'),
                    ],
                },
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                data: {
                    posts: [remoteView('p2', '2026-10-01T00:00:00.000Z', 'PDS 2')],
                },
            });

        const first = await listAuthorPrompts(fakeContext, 'u-alice', { limit: 2 });
        expect(first.ok).toBe(true);
        expect(first.data?.items.map((i) => i.uri)).toEqual([
            'at://did:plc:alice/dev.antiphony.audio.post/p1',
            hNew.uri,
        ]);
        expect(first.data?.nextCursor).toMatch(/^v2:/);

        const second = await listAuthorPrompts(fakeContext, 'u-alice', {
            limit: 2,
            cursor: first.data?.nextCursor ?? undefined,
        });
        expect(second.ok).toBe(true);
        expect(second.data?.items.map((i) => i.uri)).toEqual([
            'at://did:plc:alice/dev.antiphony.audio.post/p2',
        ]);
        expect(second.data?.nextCursor).toBeNull();
    });

    it('prunes stale PDS rows missing from Antiphony getRemotePosts', async () => {
        const pGone = pdsRow('p-gone', '2026-10-03T00:00:00.000Z');
        const pLive = pdsRow('p-live', '2026-10-02T00:00:00.000Z');
        vi.mocked(listPersonalPdsPromptsByAuthor).mockResolvedValue({ items: [pGone, pLive], hasMore: false });
        vi.mocked(listAntiphonyPosts).mockResolvedValue({ ok: true, status: 200, data: { items: [], nextCursor: null } });
        vi.mocked(getRemotePosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { posts: [remoteView('p-live', '2026-10-02T00:00:00.000Z')] },
        });

        const res = await listAuthorPrompts(fakeContext, 'u-alice', { limit: 10 });
        expect(res.ok).toBe(true);
        expect(res.data?.items.map((i) => i.uri)).toEqual(['at://did:plc:alice/dev.antiphony.audio.post/p-live']);
        expect(deletePersonalPdsPrompts).toHaveBeenCalledWith(['p-gone']);
    });

    it('keeps unconsumed PDS leg alive when newer hosted prompts fill page 1', async () => {
        const pOld = pdsRow('p-old', '2026-10-01T00:00:00.000Z');
        const h1 = makeAntiphonyPost({
            id: 'h1',
            kind: 'prompt',
            authorId: 'u-alice',
            record: { text: 'h1', createdAt: '2026-10-03T00:00:00.000Z' },
        });
        const h2 = makeAntiphonyPost({
            id: 'h2',
            kind: 'prompt',
            authorId: 'u-alice',
            record: { text: 'h2', createdAt: '2026-10-02T00:00:00.000Z' },
        });

        vi.mocked(listPersonalPdsPromptsByAuthor)
            .mockResolvedValueOnce({ items: [pOld], hasMore: false })
            .mockResolvedValueOnce({ items: [pOld], hasMore: false });
        vi.mocked(listAntiphonyPosts).mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: { items: [h1, h2], nextCursor: null },
        });
        vi.mocked(getRemotePosts)
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                data: { posts: [remoteView('p-old', '2026-10-01T00:00:00.000Z')] },
            })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                data: { posts: [remoteView('p-old', '2026-10-01T00:00:00.000Z')] },
            });

        const first = await listAuthorPrompts(fakeContext, 'u-alice', { limit: 2 });
        expect(first.ok).toBe(true);
        expect(first.data?.items.map((i) => i.uri)).toEqual([h1.uri, h2.uri]);
        expect(first.data?.nextCursor).toMatch(/^v2:/);

        const second = await listAuthorPrompts(fakeContext, 'u-alice', {
            limit: 2,
            cursor: first.data?.nextCursor ?? undefined,
        });
        expect(second.ok).toBe(true);
        expect(second.data?.items.map((i) => i.uri)).toEqual([pOld.remoteUri]);
        expect(second.data?.nextCursor).toBeNull();
    });

    it('keeps unconsumed hosted leg alive when newer PDS prompts fill page 1', async () => {
        const p1 = pdsRow('p1', '2026-10-03T00:00:00.000Z');
        const p2 = pdsRow('p2', '2026-10-02T00:00:00.000Z');
        const hOld = makeAntiphonyPost({
            id: 'h-old',
            kind: 'prompt',
            authorId: 'u-alice',
            record: { text: 'old', createdAt: '2026-10-01T00:00:00.000Z' },
        });

        vi.mocked(listPersonalPdsPromptsByAuthor).mockResolvedValueOnce({ items: [p1, p2], hasMore: false });
        vi.mocked(listAntiphonyPosts)
            .mockResolvedValueOnce({ ok: true, status: 200, data: { items: [hOld], nextCursor: null } })
            .mockResolvedValueOnce({ ok: true, status: 200, data: { items: [hOld], nextCursor: null } });
        vi.mocked(getRemotePosts).mockResolvedValueOnce({
            ok: true,
            status: 200,
            data: {
                posts: [
                    remoteView('p1', '2026-10-03T00:00:00.000Z'),
                    remoteView('p2', '2026-10-02T00:00:00.000Z'),
                ],
            },
        });

        const first = await listAuthorPrompts(fakeContext, 'u-alice', { limit: 2 });
        expect(first.ok).toBe(true);
        expect(first.data?.items.map((i) => i.uri)).toEqual([p1.remoteUri, p2.remoteUri]);
        expect(first.data?.nextCursor).toMatch(/^v2:/);

        const second = await listAuthorPrompts(fakeContext, 'u-alice', {
            limit: 2,
            cursor: first.data?.nextCursor ?? undefined,
        });
        expect(second.ok).toBe(true);
        expect(second.data?.items.map((i) => i.uri)).toEqual([hOld.uri]);
        expect(second.data?.nextCursor).toBeNull();
    });
});

describe('getPromptTitlesByIds', () => {
    it('batches hosted and PDS prompt title lookups', async () => {
        vi.mocked(getPersonalPdsPrompts).mockResolvedValue(new Map([['p1', pdsRow('p1', '2026-10-01T00:00:00.000Z')]]));
        vi.mocked(getAntiphonyPosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: {
                posts: [makeAntiphonyPost({ id: 'h1', kind: 'prompt', authorId: 'u-alice', record: { title: 'Hosted Title', text: 'body', createdAt: '2026-10-01T00:00:00.000Z' } })],
                missing: [],
            },
        });
        vi.mocked(getRemotePosts).mockResolvedValue({
            ok: true,
            status: 200,
            data: { posts: [remoteView('p1', '2026-10-01T00:00:00.000Z', 'PDS Title')] },
        });

        const titles = await getPromptTitlesByIds(fakeContext, ['p1', 'h1', 'p1'], { actingActor: 'u-alice' });
        expect(titles.get('p1')).toBe('PDS Title');
        expect(titles.get('h1')).toBe('Hosted Title');
    });
});

describe('normalizeAudioToMp3', () => {
    const stream = () => new ReadableStream<Uint8Array>({ start: (ctl) => ctl.close() });

    it('streams already-MP3 blobs directly without requesting format=mp3', async () => {
        vi.mocked(fetchAntiphonyAudio).mockResolvedValue({
            ok: true,
            body: stream(),
            contentType: 'audio/mpeg',
            contentLength: 100,
        });

        const res = await normalizeAudioToMp3(fakeContext, {
            cid: 'bafycid',
            mimeType: 'audio/mpeg; charset=binary',
            actingActor: 'u-alice',
        });

        expect(res.ok).toBe(true);
        expect(fetchAntiphonyAudio).toHaveBeenCalledTimes(1);
        expect(vi.mocked(fetchAntiphonyAudio).mock.calls[0][2]).not.toHaveProperty('format');
    });

    it('requests format=mp3 for non-MP3 audio and retries once on 404 AUDIO_NOT_FOUND', async () => {
        vi.mocked(fetchAntiphonyAudio)
            .mockResolvedValueOnce({ ok: false, status: 404, code: 'AUDIO_NOT_FOUND', message: 'not ready' })
            .mockResolvedValueOnce({ ok: true, body: stream(), contentType: 'audio/mpeg', contentLength: 200 });

        const res = await normalizeAudioToMp3(fakeContext, {
            cid: 'bafywebm',
            mimeType: 'audio/webm;codecs=opus',
            actingActor: 'u-alice',
            retryDelayMs: 0,
        });

        expect(res.ok).toBe(true);
        expect(fetchAntiphonyAudio).toHaveBeenCalledTimes(2);
        expect(vi.mocked(fetchAntiphonyAudio).mock.calls[0][2]).toMatchObject({ format: 'mp3' });
        expect(vi.mocked(fetchAntiphonyAudio).mock.calls[1][2]).toMatchObject({ format: 'mp3' });
    });

    it('does not retry on non-404 errors', async () => {
        vi.mocked(fetchAntiphonyAudio).mockResolvedValue({
            ok: false,
            status: 502,
            code: 'UPSTREAM_ERROR',
            message: 'transcode failed',
        });

        const res = await normalizeAudioToMp3(fakeContext, {
            cid: 'bafywebm',
            mimeType: 'audio/webm',
            actingActor: 'u-alice',
            retryDelayMs: 0,
        });

        expect(res.ok).toBe(false);
        expect(fetchAntiphonyAudio).toHaveBeenCalledTimes(1);
    });
});
