import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    MemoryReplayGuard,
    resetDidKeyCache,
    verifyServiceAuth,
} from '@phonicfactory/atproto-cf-auth/service-auth';
import { app } from '../app.js';
import {
    DEFAULT_TELEPHONY_DID,
    DEFAULT_VOXPOP_SERVICE_DID,
    isXrpcServiceAuthConfigured,
    resetTelephonyDidKeyForTests,
    signTelephonyXrpcAuth,
    telephonyDidKeyHealth,
} from './xrpc-service-auth.js';

async function generateP256PrivateJwk(): Promise<JsonWebKey> {
    const pair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );
    return crypto.subtle.exportKey('jwk', pair.privateKey);
}

beforeEach(() => {
    resetDidKeyCache();
    resetTelephonyDidKeyForTests();
    vi.unstubAllEnvs();
});

describe('telephony xrpc-service-auth', () => {
    it('reports unconfigured and 404s /.well-known/did.json when key is unset', async () => {
        vi.stubEnv('TELEPHONY_DID_SIGNING_KEY', undefined);
        expect(isXrpcServiceAuthConfigured()).toBe(false);
        expect(telephonyDidKeyHealth()).toEqual({ configured: false, valid: false });

        const res = await app().request('/.well-known/did.json');
        expect(res.status).toBe(404);
    });

    it('fails safely without throwing on malformed JWK and exposes no secret in /health', async () => {
        vi.stubEnv('TELEPHONY_DID_SIGNING_KEY', '{"crv":"P-256"}');
        expect(isXrpcServiceAuthConfigured()).toBe(false);
        const health = telephonyDidKeyHealth();
        expect(health.configured).toBe(true);
        expect(health.valid).toBe(false);
        expect(health.error).toMatch(/missing "d"/i);

        const res = await app().request('/.well-known/did.json');
        expect(res.status).toBe(404);
    });

    it('serves /.well-known/did.json that verifies tokens minted by signTelephonyXrpcAuth', async () => {
        const privateJwk = await generateP256PrivateJwk();
        vi.stubEnv('TELEPHONY_DID_SIGNING_KEY', JSON.stringify(privateJwk));
        expect(isXrpcServiceAuthConfigured()).toBe(true);

        const testApp = app();
        const healthRes = await testApp.request('/health');
        expect(healthRes.status).toBe(200);
        const healthBody = await healthRes.json();
        expect(healthBody.didKey).toMatchObject({
            configured: true,
            valid: true,
            publicKeyMultibase: expect.stringMatching(/^zDn/),
        });
        expect(JSON.stringify(healthBody)).not.toContain(privateJwk.d!);

        const didRes = await testApp.request('/.well-known/did.json');
        expect(didRes.status).toBe(200);
        expect(didRes.headers.get('cache-control')).toContain('public');
        const didDoc = await didRes.json();
        expect(didDoc.id).toBe(DEFAULT_TELEPHONY_DID);
        expect(didDoc.verificationMethod[0].publicKeyMultibase).toBe(
            healthBody.didKey.publicKeyMultibase,
        );

        const lxm = 'audio.voxpop.voicemail.getRouting';
        const token = await signTelephonyXrpcAuth(lxm);
        const verified = await verifyServiceAuth(token, {
            expectedAudience: DEFAULT_VOXPOP_SERVICE_DID,
            expectedLxm: lxm,
            requireJti: true,
            replayGuard: new MemoryReplayGuard(),
            fetchImpl: async (input) => {
                const url = String(input);
                if (url === 'https://telephony.voxpop.audio/.well-known/did.json') {
                    return new Response(JSON.stringify(didDoc), {
                        status: 200,
                        headers: { 'content-type': 'application/json' },
                    });
                }
                return new Response('not found', { status: 404 });
            },
        });
        expect(verified.ok).toBe(true);
        if (verified.ok) {
            expect(verified.iss).toBe(DEFAULT_TELEPHONY_DID);
            expect(verified.claims.aud).toBe(DEFAULT_VOXPOP_SERVICE_DID);
            expect(verified.claims.lxm).toBe(lxm);
            expect(verified.claims.jti).toEqual(expect.any(String));
        }
    });
});
