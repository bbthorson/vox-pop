import { describe, it, expect, vi, beforeEach } from 'vitest';
import { systemAuth } from '../../../testing/requests.js';

vi.mock('../../../lib/personal-pds-prompts.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/personal-pds-prompts.js')>()),
    normalizeAudioToMp3: vi.fn(),
}));

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { normalizeAudioToMp3 } = await import('../../../lib/personal-pds-prompts.js');

let sys: Record<string, string>;

const post = (body: unknown, headers: Record<string, string> = sys) =>
    app().request('/api/v1/system/audio/normalize-mp3', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
    });

beforeEach(() => {
    vi.resetAllMocks();
    sys = systemAuth();
});

describe('POST /api/v1/system/audio/normalize-mp3', () => {
    it('401s without system auth', async () => {
        const res = await post({ cid: 'bafy1', mimeType: 'audio/webm', actingActor: 'u-1' }, {});
        expect(res.status).toBe(401);
        expect(normalizeAudioToMp3).not.toHaveBeenCalled();
    });

    it('401s non-web system callers', async () => {
        vi.stubEnv('SYSTEM_AUTH_TOKEN_TELEPHONY', 'test-telephony-token-1234567890ab');
        const res = await post(
            { cid: 'bafy1', mimeType: 'audio/webm', actingActor: 'u-1' },
            { authorization: 'Bearer test-telephony-token-1234567890ab' },
        );
        expect(res.status).toBe(401);
        expect(normalizeAudioToMp3).not.toHaveBeenCalled();
    });

    it('400s invalid request body', async () => {
        const res = await post({ cid: '', mimeType: 'audio/webm' });
        expect(res.status).toBe(400);
        expect(normalizeAudioToMp3).not.toHaveBeenCalled();
    });

    it('streams audio/mpeg with Content-Length when present', async () => {
        const payload = new Uint8Array([0x49, 0x44, 0x33]);
        vi.mocked(normalizeAudioToMp3).mockResolvedValue({
            ok: true,
            body: new ReadableStream({
                start(ctl) {
                    ctl.enqueue(payload);
                    ctl.close();
                },
            }),
            contentType: 'audio/mpeg',
            contentLength: payload.byteLength,
        });

        const res = await post({ cid: 'bafy1', mimeType: 'audio/webm', actingActor: 'u-1' });
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('audio/mpeg');
        expect(res.headers.get('content-length')).toBe('3');
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(payload);
    });

    it('passes through 404 and 502 errors', async () => {
        vi.mocked(normalizeAudioToMp3).mockResolvedValueOnce({
            ok: false,
            status: 404,
            code: 'AUDIO_NOT_FOUND',
            message: 'Missing blob',
        });
        expect((await post({ cid: 'bafy1', mimeType: 'audio/webm', actingActor: 'u-1' })).status).toBe(404);

        vi.mocked(normalizeAudioToMp3).mockResolvedValueOnce({
            ok: false,
            status: 502,
            code: 'UPSTREAM_ERROR',
            message: 'Transcode failed',
        });
        expect((await post({ cid: 'bafy1', mimeType: 'audio/webm', actingActor: 'u-1' })).status).toBe(502);
    });
});
