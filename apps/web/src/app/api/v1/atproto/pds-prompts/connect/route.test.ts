// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { PDS_PROMPT_SCOPE } from '@/lib/atproto/pds-prompt-scope';
import { ATMOSPHERE_POST_SCOPE } from '@/lib/atproto/posting-scope';

const mockRequireViewerWithDid = vi.fn();
const mockExtraScopeWithExisting = vi.fn();
const mockHasKeptPostingSession = vi.fn();
const mockHasKeptPdsPromptSession = vi.fn();
const mockAuthorize = vi.fn();
const mockRestore = vi.fn();
const mockStoreDelete = vi.fn(async () => undefined);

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
    bffAuthStore: () => ({ delete: mockStoreDelete }),
    getAtprotoAuth: () => ({
        authorize: (...args: unknown[]) => mockAuthorize(...args),
        restore: (...args: unknown[]) => mockRestore(...args),
    }),
}));
vi.mock('@/lib/atproto/posting-server', () => ({
    requireViewerWithDid: (...args: unknown[]) => mockRequireViewerWithDid(...args),
    extraScopeWithExisting: (...args: unknown[]) => mockExtraScopeWithExisting(...args),
    hasKeptPostingSession: (...args: unknown[]) => mockHasKeptPostingSession(...args),
    hasKeptPdsPromptSession: (...args: unknown[]) => mockHasKeptPdsPromptSession(...args),
}));

import { GET as statusGET } from '../status/route';
import { POST as connectPOST } from './route';
import { POST as disconnectPOST } from '../disconnect/route';

const VIEWER = { uid: 'u-alice', did: 'did:plc:alice', handle: 'alice.bsky.social', accessToken: 'jwt' };

beforeEach(() => {
    vi.resetAllMocks();
    mockRequireViewerWithDid.mockResolvedValue(VIEWER);
    mockStoreDelete.mockResolvedValue(undefined);
});

describe('pds-prompts status/connect/disconnect routes', () => {
    it('returns connection status without refreshing tokens', async () => {
        mockHasKeptPdsPromptSession.mockResolvedValueOnce(true);
        const res = await statusGET(new NextRequest('https://voxpop.app/api/v1/atproto/pds-prompts/status'));
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: { connected: true, did: 'did:plc:alice', handle: 'alice.bsky.social' },
        });
    });

    it('requests unioned extraScope on connect so Atmosphere posting stays connected', async () => {
        mockExtraScopeWithExisting.mockResolvedValueOnce(`${PDS_PROMPT_SCOPE} ${ATMOSPHERE_POST_SCOPE}`);
        mockAuthorize.mockResolvedValueOnce({ ok: true, url: 'https://bsky.social/oauth', cookies: ['n=1'] });

        const req = new NextRequest('https://voxpop.app/api/v1/atproto/pds-prompts/connect', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'https://voxpop.app' },
            body: JSON.stringify({ returnTo: '/settings/account' }),
        });
        const res = await connectPOST(req);
        expect(res.status).toBe(200);
        expect(mockExtraScopeWithExisting).toHaveBeenCalledWith('did:plc:alice', PDS_PROMPT_SCOPE);
        expect(mockAuthorize).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({
                extraScope: `${PDS_PROMPT_SCOPE} ${ATMOSPHERE_POST_SCOPE}`,
                context: { mode: 'connect-pds-prompts', did: 'did:plc:alice', returnTo: '/settings/account' },
            }),
        );
    });

    it('reports alsoDisconnected when disconnecting a session shared with Atmosphere posting', async () => {
        mockHasKeptPostingSession.mockResolvedValueOnce(true);
        mockRestore.mockResolvedValueOnce({ signOut: vi.fn(async () => undefined) });

        const req = new NextRequest('https://voxpop.app/api/v1/atproto/pds-prompts/disconnect', {
            method: 'POST',
            headers: { origin: 'https://voxpop.app' },
        });
        const res = await disconnectPOST(req);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({
            success: true,
            data: { connected: false, alsoDisconnected: 'atmosphere_posting' },
        });
        expect(mockStoreDelete).toHaveBeenCalledWith('oauth:did:plc:alice');
        expect(mockStoreDelete).toHaveBeenCalledWith('oauth-scope:did:plc:alice');
    });
});
