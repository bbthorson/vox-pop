// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mockRequireViewerWithDid = vi.fn();
const mockHasKeptPdsPromptSession = vi.fn();
const mockCallPdsXrpc = vi.fn();
const mockRestore = vi.fn();
const mockFetch = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('@vox-pop/bff-client/security', () => ({ verifyOrigin: () => null }));
vi.mock('@vox-pop/bff-client/rate-limit', () => ({
    RATE_LIMITS: { write: {} },
    rateLimit: async () => null,
}));
vi.mock('@vox-pop/bff-client/logger', () => ({
    default: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('@/lib/atproto/auth', () => ({
    canonicalRequest: (req: Request) => req,
    getAtprotoAuth: () => ({ restore: (...args: unknown[]) => mockRestore(...args) }),
}));
vi.mock('@/lib/atproto/posting-server', () => ({
    apiBase: () => 'https://api.test',
    requireViewerWithDid: (...args: unknown[]) => mockRequireViewerWithDid(...args),
    hasKeptPdsPromptSession: (...args: unknown[]) => mockHasKeptPdsPromptSession(...args),
    callPdsXrpc: (...args: unknown[]) => mockCallPdsXrpc(...args),
}));

import { POST } from './route';
import { PDS_PROMPT_SCOPE } from '@/lib/atproto/pds-prompt-scope';

const VIEWER = {
    uid: 'u-alice',
    did: 'did:plc:alice',
    handle: 'alice.bsky.social',
    accessToken: 'jwt-alice',
};

const VALID_BODY = {
    title: 'Hello world',
    text: 'Ask me anything',
    embed: {
        $type: 'dev.antiphony.embed.audio',
        audio: {
            $type: 'blob',
            ref: { $link: 'bafy-orig-webm' },
            mimeType: 'audio/webm',
            size: 1234,
        },
        durationMs: 2500,
    },
    processing: { denoise: true },
    setAsGreeting: true,
};

const PDS_MP3_BLOB = {
    $type: 'blob',
    ref: { $link: 'bafy-pds-mp3' },
    mimeType: 'audio/mpeg',
    size: 2048,
};

function makeReq(body: unknown) {
    return new NextRequest('https://voxpop.app/api/v1/atproto/pds-prompts', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://voxpop.app' },
        body: JSON.stringify(body),
    });
}

const makeSession = (scope = `atproto ${PDS_PROMPT_SCOPE}`) => ({
    did: 'did:plc:alice',
    getTokenInfo: vi.fn(async () => ({ scope })),
});

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('SYSTEM_AUTH_TOKEN_WEB', 'test-web-system-token-1234567890');
    vi.stubGlobal('fetch', mockFetch);
    mockRequireViewerWithDid.mockResolvedValue(VIEWER);
    mockHasKeptPdsPromptSession.mockResolvedValue(true);
    mockRestore.mockResolvedValue(makeSession());
});

describe('POST /api/v1/atproto/pds-prompts', () => {
    it('rejects unlisted, org, and reply payloads with 400 before touching PDS', async () => {
        expect((await POST(makeReq({ ...VALID_BODY, visibility: 'unlisted' }))).status).toBe(400);
        expect((await POST(makeReq({ ...VALID_BODY, orgId: 'org-1' }))).status).toBe(400);
        expect((await POST(makeReq({ ...VALID_BODY, reply: { root: {}, parent: {} } }))).status).toBe(400);
        expect(mockCallPdsXrpc).not.toHaveBeenCalled();
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('returns 401 PDS_PROMPTS_NOT_CONNECTED when scope is missing or session cannot restore', async () => {
        mockHasKeptPdsPromptSession.mockResolvedValueOnce(false);
        const res = await POST(makeReq(VALID_BODY));
        expect(res.status).toBe(401);
        expect((await res.json()).error.code).toBe('PDS_PROMPTS_NOT_CONNECTED');

        mockHasKeptPdsPromptSession.mockResolvedValueOnce(true);
        mockRestore.mockResolvedValueOnce(makeSession('atproto'));
        const res2 = await POST(makeReq(VALID_BODY));
        expect(res2.status).toBe(401);
        expect((await res2.json()).error.code).toBe('PDS_PROMPTS_NOT_CONNECTED');
    });

    it('normalizes to MP3, uploads audio/mpeg to PDS, creates record with PDS BlobRef, and registers with BFF', async () => {
        const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04]);
        mockFetch
            .mockResolvedValueOnce(new Response(mp3, { status: 200, headers: { 'content-type': 'audio/mpeg' } }))
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        success: true,
                        data: {
                            postId: '3l7rkey',
                            uri: 'at://did:plc:alice/dev.antiphony.audio.post/3l7rkey',
                            visibility: 'public',
                            storage: 'pds',
                        },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
            );
        mockCallPdsXrpc
            .mockResolvedValueOnce({ blob: PDS_MP3_BLOB })
            .mockResolvedValueOnce({
                uri: 'at://did:plc:alice/dev.antiphony.audio.post/3l7rkey',
                cid: 'bafy-rec-1',
            });

        const res = await POST(makeReq(VALID_BODY));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: {
                postId: '3l7rkey',
                uri: 'at://did:plc:alice/dev.antiphony.audio.post/3l7rkey',
                visibility: 'public',
                storage: 'pds',
            },
        });

        expect(mockCallPdsXrpc.mock.calls[0][1]).toBe('com.atproto.repo.uploadBlob');
        expect(mockCallPdsXrpc.mock.calls[0][2]).toMatchObject({ contentType: 'audio/mpeg' });
        expect(mockCallPdsXrpc.mock.calls[1][1]).toBe('com.atproto.repo.createRecord');
        expect(mockCallPdsXrpc.mock.calls[1][2].json.record.embed.audio).toEqual(PDS_MP3_BLOB);
        expect(mockFetch.mock.calls[1][0]).toBe('https://api.test/api/v1/prompts/register-pds');
    });

    it('fails with 502 if the PDS sniffs a non-audio MIME type', async () => {
        mockFetch.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
        mockCallPdsXrpc.mockResolvedValueOnce({
            blob: { ...PDS_MP3_BLOB, mimeType: 'video/webm' },
        });

        const res = await POST(makeReq(VALID_BODY));
        expect(res.status).toBe(502);
        expect(mockCallPdsXrpc).toHaveBeenCalledTimes(1);
    });

    it('rolls back the PDS record if BFF registration fails', async () => {
        mockFetch
            .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }))
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ success: false, error: { message: 'Registration rejected' } }), {
                    status: 502,
                }),
            );
        mockCallPdsXrpc
            .mockResolvedValueOnce({ blob: PDS_MP3_BLOB })
            .mockResolvedValueOnce({
                uri: 'at://did:plc:alice/dev.antiphony.audio.post/3l7rb',
                cid: 'bafy-rec-rb',
            })
            .mockResolvedValueOnce({});

        const res = await POST(makeReq(VALID_BODY));
        expect(res.status).toBe(502);
        expect(mockCallPdsXrpc).toHaveBeenCalledTimes(3);
        expect(mockCallPdsXrpc.mock.calls[2][1]).toBe('com.atproto.repo.deleteRecord');
        expect(mockCallPdsXrpc.mock.calls[2][2].json).toEqual({
            repo: 'did:plc:alice',
            collection: 'dev.antiphony.audio.post',
            rkey: '3l7rb',
        });
    });

    it('returns 401 PDS_PROMPTS_NOT_CONNECTED when PDS rejects expired token on write', async () => {
        mockFetch.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
        const authErr = Object.assign(new Error('ExpiredToken'), { status: 400, data: { error: 'ExpiredToken' } });
        mockCallPdsXrpc.mockRejectedValueOnce(authErr);

        const res = await POST(makeReq(VALID_BODY));
        expect(res.status).toBe(401);
        expect((await res.json()).error.code).toBe('PDS_PROMPTS_NOT_CONNECTED');
    });
});
