import { describe, it, expect, vi, beforeEach } from 'vitest';
import { asUser } from '../../../testing/requests.js';
import type { PersonalPdsPromptRecord } from '../../../lib/ports/bindings.js';

vi.mock('../../../lib/antiphony-remote-posts.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-remote-posts.js')>()),
    registerRemotePost: vi.fn(),
    unregisterRemotePost: vi.fn(),
}));

vi.mock('../../../lib/reply-space.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/reply-space.js')>()),
    ensureReplySpace: vi.fn(async () => ({ type: 'audio.voxpop.space.replies', skey: 'r1' })),
    deleteReplySpace: vi.fn(async () => ({ ok: true as const, outcome: 'deleted' as const })),
}));

vi.mock('../../../lib/denoise-class.js', () => ({
    denoiseClassForUser: vi.fn(async () => 'standard'),
    denoiseClassForOrg: vi.fn(async () => 'standard'),
}));

vi.mock('../../../lib/idempotency.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/idempotency.js')>()),
    checkIdempotency: vi.fn(async () => null),
    saveIdempotencyResult: vi.fn(async () => undefined),
    failIdempotency: vi.fn(async () => undefined),
}));

// `prompts-pds-registration.test.ts` covers the check.
vi.mock('../../../lib/post-id-check.js', () => ({ checkPostId: vi.fn() }));

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    getLinkedDid: vi.fn(),
    getPersonalPdsPrompt: vi.fn(),
    recordPersonalPdsPrompt: vi.fn(async () => undefined),
    deletePersonalPdsPrompts: vi.fn(async () => undefined),
    deletePostAppState: vi.fn(async () => undefined),
    setDefaultPrompt: vi.fn(async () => undefined),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { registerRemotePost, unregisterRemotePost } = await import('../../../lib/antiphony-remote-posts.js');
const { ensureReplySpace, deleteReplySpace } = await import('../../../lib/reply-space.js');
const {
    getLinkedDid,
    getPersonalPdsPrompt,
    recordPersonalPdsPrompt,
    deletePersonalPdsPrompts,
    deletePostAppState,
    setDefaultPrompt,
} = await import('../../../lib/ports/bindings.js');
const { checkPostId } = await import('../../../lib/post-id-check.js');
const { checkIdempotency } = await import('../../../lib/idempotency.js');

const ALICE_DID = 'did:plc:alice123';
const VALID_URI = `at://${ALICE_DID}/dev.antiphony.audio.post/3l7rkey`;

const registeredView = () => ({
    uri: VALID_URI,
    cid: 'bafycid1',
    kind: 'prompt' as const,
    authorDid: ALICE_DID,
    verified: 'fetched' as const,
    deletionCheck: 'sweep' as const,
    available: true,
    registeredAt: '2026-10-05T12:00:01.000Z',
    record: {
        title: 'Hello',
        text: 'Prompt body',
        createdAt: new Date('2026-10-05T12:00:00.000Z'),
    },
});

const existingRow = (over: Partial<PersonalPdsPromptRecord> = {}): PersonalPdsPromptRecord => ({
    postId: '3l7rkey',
    authorUid: 'u-alice',
    authorDid: ALICE_DID,
    remoteUri: VALID_URI,
    remoteCid: 'bafycid1',
    createdAt: new Date('2026-10-05T12:00:00.000Z'),
    ...over,
});

const registerReq = (body: unknown, uid = 'u-alice') =>
    app().request('/api/v1/prompts/register-pds', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...asUser(uid) },
        body: JSON.stringify(body),
    });

const deleteReq = (postId = '3l7rkey', uid = 'u-alice') =>
    app().request(`/api/v1/prompts/${postId}/pds`, {
        method: 'DELETE',
        headers: asUser(uid),
    });

beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(checkIdempotency).mockResolvedValue(null);
    vi.mocked(checkPostId).mockResolvedValue({ ok: true });
    vi.mocked(ensureReplySpace).mockResolvedValue({ type: 'audio.voxpop.space.replies', skey: '3l7rkey' });
    vi.mocked(deleteReplySpace).mockResolvedValue({ ok: true, outcome: 'deleted' });
    vi.mocked(recordPersonalPdsPrompt).mockResolvedValue(undefined);
    vi.mocked(deletePersonalPdsPrompts).mockResolvedValue(undefined);
    vi.mocked(deletePostAppState).mockResolvedValue(undefined);
    vi.mocked(setDefaultPrompt).mockResolvedValue(undefined);
});

describe('POST /api/v1/prompts/register-pds', () => {
    it('400s a malformed or non-flat AT URI', async () => {
        const res = await registerReq({
            uri: `at:space/${ALICE_DID}/audio.voxpop.space.replies/r1`,
            cid: 'bafycid1',
        });
        expect(res.status).toBe(400);
        expect(registerRemotePost).not.toHaveBeenCalled();
    });

    it('403s when the user has no linked DID or URI authority mismatches', async () => {
        vi.mocked(getLinkedDid).mockResolvedValueOnce(null);
        expect((await registerReq({ uri: VALID_URI, cid: 'bafycid1' })).status).toBe(403);

        vi.mocked(getLinkedDid).mockResolvedValueOnce('did:plc:someoneelse');
        expect((await registerReq({ uri: VALID_URI, cid: 'bafycid1' })).status).toBe(403);
        expect(registerRemotePost).not.toHaveBeenCalled();
    });

    it('registers with bytesFrom=fetch, indexes the row, ensures reply space, and pins greeting', async () => {
        vi.mocked(getLinkedDid).mockResolvedValue(ALICE_DID);
        vi.mocked(registerRemotePost).mockResolvedValue({
            ok: true,
            status: 200,
            data: registeredView(),
        });

        const res = await registerReq({
            uri: VALID_URI,
            cid: 'bafycid1',
            processing: { denoise: true },
            setAsGreeting: true,
        });

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: {
                postId: '3l7rkey',
                uri: VALID_URI,
                visibility: 'public',
                storage: 'pds',
            },
        });
        expect(registerRemotePost).toHaveBeenCalledWith(
            expect.anything(),
            {
                uri: VALID_URI,
                cid: 'bafycid1',
                bytesFrom: 'fetch',
                processing: {
                    transcribe: true,
                    trim: true,
                    denoise: true,
                    classes: { denoise: 'standard' },
                },
            },
            expect.anything(),
        );
        expect(recordPersonalPdsPrompt).toHaveBeenCalledWith(
            expect.objectContaining({
                postId: '3l7rkey',
                authorUid: 'u-alice',
                authorDid: ALICE_DID,
                remoteUri: VALID_URI,
                remoteCid: 'bafycid1',
            }),
        );
        expect(ensureReplySpace).toHaveBeenCalledWith(expect.anything(), '3l7rkey');
        expect(setDefaultPrompt).toHaveBeenCalledWith('u-alice', '3l7rkey');
    });

    it('returns cached response on idempotency hit', async () => {
        const cached = {
            success: true as const,
            data: { postId: '3l7rkey', uri: VALID_URI, visibility: 'public' as const, storage: 'pds' as const },
        };
        vi.mocked(checkIdempotency).mockResolvedValue({ cached });

        const res = await registerReq({ uri: VALID_URI, cid: 'bafycid1' });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(cached);
        expect(registerRemotePost).not.toHaveBeenCalled();
    });
});

describe('DELETE /api/v1/prompts/{postId}/pds', () => {
    it('404s when not indexed and 403s when owned by another user', async () => {
        vi.mocked(getPersonalPdsPrompt).mockResolvedValueOnce(null);
        expect((await deleteReq()).status).toBe(404);

        vi.mocked(getPersonalPdsPrompt).mockResolvedValueOnce(existingRow({ authorUid: 'u-other' }));
        expect((await deleteReq()).status).toBe(403);
        expect(unregisterRemotePost).not.toHaveBeenCalled();
    });

    it('unregisters from Antiphony and cleans index, app state, and reply space', async () => {
        vi.mocked(getPersonalPdsPrompt).mockResolvedValue(existingRow());
        vi.mocked(unregisterRemotePost).mockResolvedValue({
            ok: true,
            status: 200,
            data: { uri: VALID_URI, deleted: true },
        });

        const res = await deleteReq();
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true, data: { deleted: true } });
        expect(unregisterRemotePost).toHaveBeenCalledWith(expect.anything(), VALID_URI);
        expect(deletePersonalPdsPrompts).toHaveBeenCalledWith(['3l7rkey']);
        expect(deletePostAppState).toHaveBeenCalledWith(['3l7rkey']);
        expect(deleteReplySpace).toHaveBeenCalledWith(null, '3l7rkey');
    });

    it('treats absent remote post as already unregistered', async () => {
        vi.mocked(getPersonalPdsPrompt).mockResolvedValue(existingRow());
        vi.mocked(unregisterRemotePost).mockResolvedValue({
            ok: false,
            kind: 'xrpc',
            status: 404,
            error: 'NotFound',
            message: 'Post not found',
        });

        const res = await deleteReq();
        expect(res.status).toBe(200);
        expect(deletePersonalPdsPrompts).toHaveBeenCalledWith(['3l7rkey']);
    });
});
