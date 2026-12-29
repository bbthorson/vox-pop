// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PDS_PROMPT_SCOPE } from '@/lib/atproto/pds-prompt-scope';

const mockRequireViewerWithDid = vi.fn();
const mockFetchViewerPrompt = vi.fn();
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
    fetchViewerPrompt: (...args: unknown[]) => mockFetchViewerPrompt(...args),
    hasKeptPdsPromptSession: (...args: unknown[]) => mockHasKeptPdsPromptSession(...args),
    callPdsXrpc: (...args: unknown[]) => mockCallPdsXrpc(...args),
}));

import { DELETE } from './route';

const VIEWER = { uid: 'u-alice', did: 'did:plc:alice', handle: 'alice.bsky.social', accessToken: 'jwt' };

const req = () =>
    new NextRequest('https://voxpop.app/api/v1/atproto/pds-prompts/3l7rkey', {
        method: 'DELETE',
        headers: { origin: 'https://voxpop.app' },
    });

const ctx = { params: Promise.resolve({ postId: '3l7rkey' }) };

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', mockFetch);
    mockRequireViewerWithDid.mockResolvedValue(VIEWER);
    mockHasKeptPdsPromptSession.mockResolvedValue(true);
    mockRestore.mockResolvedValue({
        did: 'did:plc:alice',
        getTokenInfo: vi.fn(async () => ({ scope: `atproto ${PDS_PROMPT_SCOPE}` })),
    });
    mockFetchViewerPrompt.mockResolvedValue({
        ok: true,
        prompt: {
            uri: 'at://did:plc:alice/dev.antiphony.audio.post/3l7rkey',
            authorId: 'u-alice',
            viewer: { isAuthor: true },
        },
    });
});

describe('DELETE /api/v1/atproto/pds-prompts/[postId]', () => {
    it('403s non-authors and org prompts', async () => {
        mockFetchViewerPrompt.mockResolvedValueOnce({
            ok: true,
            prompt: { uri: 'at://did:plc:bob/dev.antiphony.audio.post/3l7rkey', authorId: 'u-bob', viewer: { isAuthor: false } },
        });
        expect((await DELETE(req(), ctx)).status).toBe(403);

        mockFetchViewerPrompt.mockResolvedValueOnce({
            ok: true,
            prompt: {
                uri: 'at://did:plc:alice/dev.antiphony.audio.post/3l7rkey',
                authorId: 'u-alice',
                organization: { id: 'org-1', name: 'Org', slug: 'org' },
                viewer: { isAuthor: true },
            },
        });
        expect((await DELETE(req(), ctx)).status).toBe(403);
        expect(mockCallPdsXrpc).not.toHaveBeenCalled();
    });

    it('deletes record from PDS and unregisters on BFF', async () => {
        mockCallPdsXrpc.mockResolvedValueOnce({});
        mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { deleted: true } }), { status: 200 }));

        const res = await DELETE(req(), ctx);
        expect(res.status).toBe(200);
        expect(mockCallPdsXrpc).toHaveBeenCalledWith(expect.anything(), 'com.atproto.repo.deleteRecord', {
            json: { repo: 'did:plc:alice', collection: 'dev.antiphony.audio.post', rkey: '3l7rkey' },
        });
        expect(mockFetch).toHaveBeenCalledWith('https://api.test/api/v1/prompts/3l7rkey/pds', expect.objectContaining({ method: 'DELETE' }));
    });

    it('tolerates already-deleted 404 from PDS and still unregisters on BFF', async () => {
        mockCallPdsXrpc.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
        mockFetch.mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: { deleted: true } }), { status: 200 }));

        const res = await DELETE(req(), ctx);
        expect(res.status).toBe(200);
        expect(mockFetch).toHaveBeenCalledTimes(1);
    });
});
