import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_SWITCHBOARD_BASE_URL,
    DEFAULT_SWITCHBOARD_SERVICE_DID,
    DEFAULT_VOXPOP_SERVICE_DID,
    getSwitchboardClient,
    resetSwitchboardClientForTests,
    switchboardBaseUrl,
    switchboardHealth,
    switchboardServiceDid,
    voxpopAppDid,
} from './switchboard-client.js';

function decodeJwtPayload(jwt: string): Record<string, unknown> {
    const [, payload] = jwt.split('.');
    return JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')) as Record<string, unknown>;
}

describe('switchboard-client', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        resetSwitchboardClientForTests();
    });

    it('uses live Switchboard defaults when env vars are unset', () => {
        vi.stubEnv('SWITCHBOARD_BASE_URL', undefined);
        vi.stubEnv('SWITCHBOARD_SERVICE_DID', undefined);
        vi.stubEnv('VOXPOP_SERVICE_DID', undefined);
        vi.stubEnv('APP_DID_SIGNING_KEY', undefined);

        expect(switchboardBaseUrl()).toBe(DEFAULT_SWITCHBOARD_BASE_URL);
        expect(switchboardServiceDid()).toBe(DEFAULT_SWITCHBOARD_SERVICE_DID);
        expect(voxpopAppDid()).toBe(DEFAULT_VOXPOP_SERVICE_DID);
        expect(getSwitchboardClient()).toBeNull();
        expect(switchboardHealth()).toEqual({
            configured: false,
            baseUrl: DEFAULT_SWITCHBOARD_BASE_URL,
            serviceDid: DEFAULT_SWITCHBOARD_SERVICE_DID,
        });
    });

    it('signs XRPC POST requests with ES256 service-auth JWT including jti', async () => {
        const pair = await crypto.subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['sign', 'verify'],
        );
        const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
        vi.stubEnv('APP_DID_SIGNING_KEY', JSON.stringify(privateJwk));

        let capturedUrl = '';
        let capturedMethod = '';
        let capturedAuth = '';
        let capturedBody = '';
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
            capturedUrl = String(input);
            capturedMethod = init?.method ?? 'GET';
            capturedAuth = new Headers(init?.headers).get('authorization') ?? '';
            capturedBody = typeof init?.body === 'string' ? init.body : '';
            return new Response(JSON.stringify({ cleared: true }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        });

        const client = getSwitchboardClient();
        expect(client).not.toBeNull();
        expect(switchboardHealth().configured).toBe(true);

        const result = await client!.unbindPhone({ uid: 'user123' });
        expect(result).toEqual({ cleared: true });
        expect(capturedMethod).toBe('POST');
        expect(capturedUrl).toBe(
            `${DEFAULT_SWITCHBOARD_BASE_URL}/xrpc/org.phonicfactory.switchboard.unbindPhone`,
        );
        expect(JSON.parse(capturedBody)).toEqual({ uid: 'user123' });
        expect(capturedAuth.startsWith('Bearer ')).toBe(true);

        const claims = decodeJwtPayload(capturedAuth.slice(7));
        expect(claims.iss).toBe(DEFAULT_VOXPOP_SERVICE_DID);
        expect(claims.aud).toBe(DEFAULT_SWITCHBOARD_SERVICE_DID);
        expect(claims.lxm).toBe('org.phonicfactory.switchboard.unbindPhone');
        expect(typeof claims.jti).toBe('string');
        expect((claims.jti as string).length).toBeGreaterThan(0);
    });
});
