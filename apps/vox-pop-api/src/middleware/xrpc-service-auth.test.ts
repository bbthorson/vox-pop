import { generateKeyPairSync, sign as nodeSign, type KeyObject } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import {
    MemoryReplayGuard,
    resetDidKeyCache,
    signServiceAuth,
} from '@phonicfactory/atproto-cf-auth/service-auth';
import {
    DEFAULT_XRPC_SERVICE_DID,
    parseXrpcCallers,
    requireXrpcServiceAuth,
    type XrpcServiceAuthOptions,
} from './xrpc-service-auth.js';

const CALLER_DID = 'did:web:dialer.example';
const OTHER_DID = 'did:web:other.example';
const LXM_RESOLVE = 'audio.voxpop.identity.resolveOffProtocol';
const LXM_ROUTING = 'audio.voxpop.voicemail.getRouting';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58btcEncode(bytes: Uint8Array): string {
    let num = 0n;
    for (const byte of bytes) {
        num = (num << 8n) + BigInt(byte);
    }
    let out = '';
    while (num > 0n) {
        const rem = Number(num % 58n);
        num /= 58n;
        out = BASE58_ALPHABET[rem]! + out;
    }
    for (const byte of bytes) {
        if (byte === 0) out = '1' + out;
        else break;
    }
    return out;
}

/**
 * Format an uncompressed EC public key (0x04 || x || y) as a compressed
 * secp256k1 `did:key:z...` string (multicodec prefix `0xe7 0x01`).
 */
function secp256k1DidKey(uncompressed: Buffer): string {
    const x = uncompressed.subarray(1, 33);
    const y = uncompressed.subarray(33, 65);
    const prefix = y[31]! % 2 === 0 ? 0x02 : 0x03;
    const compressed = new Uint8Array(35);
    compressed[0] = 0xe7;
    compressed[1] = 0x01;
    compressed[2] = prefix;
    compressed.set(x, 3);
    return `did:key:z${base58btcEncode(compressed)}`;
}

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const SECP256K1_HALF_N = SECP256K1_N >> 1n;

function toLowSSecp256k1(sig: Uint8Array): Uint8Array {
    let s = 0n;
    for (let i = 32; i < 64; i++) {
        s = (s << 8n) | BigInt(sig[i]!);
    }
    if (s <= SECP256K1_HALF_N) return sig;
    const out = new Uint8Array(sig);
    let lowS = SECP256K1_N - s;
    for (let i = 63; i >= 32; i--) {
        out[i] = Number(lowS & 0xffn);
        lowS >>= 8n;
    }
    return out;
}

function p256DidKey(jwk: JsonWebKey): string {
    const x = Buffer.from(jwk.x!, 'base64url');
    const y = Buffer.from(jwk.y!, 'base64url');
    const prefix = y[31]! % 2 === 0 ? 0x02 : 0x03;
    const compressed = new Uint8Array(35);
    compressed[0] = 0x80;
    compressed[1] = 0x24;
    compressed[2] = prefix;
    compressed.set(x, 3);
    return `did:key:z${base58btcEncode(compressed)}`;
}

function signEs256K(opts: {
    iss: string;
    aud: string;
    lxm: string;
    jti?: string;
    expOffsetSec?: number;
    privateKey: KeyObject;
}): string {
    const now = Math.floor(Date.now() / 1000);
    const header = { typ: 'JWT', alg: 'ES256K', kid: 'atproto' };
    const payload: Record<string, unknown> = {
        iss: opts.iss,
        aud: opts.aud,
        iat: now,
        exp: now + (opts.expOffsetSec ?? 60),
        lxm: opts.lxm,
        ...(opts.jti !== undefined ? { jti: opts.jti } : {}),
    };
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const signingInput = `${b64(header)}.${b64(payload)}`;
    const rawSig = nodeSign('sha256', Buffer.from(signingInput), {
        key: opts.privateKey,
        dsaEncoding: 'ieee-p1363',
    });
    const lowS = toLowSSecp256k1(new Uint8Array(rawSig));
    return `${signingInput}.${Buffer.from(lowS).toString('base64url')}`;
}

async function makeP256Keypair() {
    const pair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );
    const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    return { privateKey: pair.privateKey, didKey: p256DidKey(pubJwk) };
}

function makeSecp256k1Keypair() {
    const pair = generateKeyPairSync('ec', { namedCurve: 'secp256k1' });
    const pubDer = pair.publicKey.export({ type: 'spki', format: 'der' });
    // Uncompressed EC point is the trailing 65 bytes of secp256k1 SPKI DER.
    const uncompressed = pubDer.subarray(pubDer.length - 65);
    return { privateKey: pair.privateKey, didKey: secp256k1DidKey(uncompressed) };
}

function makeTestApp(authOpts: XrpcServiceAuthOptions) {
    const a = new Hono();
    a.use('/xrpc/*', requireXrpcServiceAuth(authOpts));
    a.post(`/xrpc/${LXM_RESOLVE}`, (c) => c.json({ ok: true, caller: c.get('xrpcCaller') }, 200));
    a.post(`/xrpc/${LXM_ROUTING}`, (c) => c.json({ ok: true, caller: c.get('xrpcCaller') }, 200));
    return a;
}

beforeEach(() => {
    resetDidKeyCache();
    vi.unstubAllEnvs();
});

describe('parseXrpcCallers', () => {
    it('returns an empty map when unset, blank, or invalid JSON', () => {
        expect(parseXrpcCallers(undefined).size).toBe(0);
        expect(parseXrpcCallers('   ').size).toBe(0);
        expect(parseXrpcCallers('{bad-json').size).toBe(0);
        expect(parseXrpcCallers('{"did:web:a.example":"superadmin"}').size).toBe(0);
    });

    it('parses comma-separated DIDs as read role', () => {
        const parsed = parseXrpcCallers(` ${CALLER_DID}, , ${OTHER_DID} `);
        expect(parsed.get(CALLER_DID)).toEqual({ role: 'read' });
        expect(parsed.get(OTHER_DID)).toEqual({ role: 'read' });
    });

    it('parses JSON map with roles and optional lxms', () => {
        const parsed = parseXrpcCallers(
            JSON.stringify({
                [CALLER_DID]: { role: 'provision', lxms: [LXM_RESOLVE] },
                [OTHER_DID]: 'read',
            }),
        );
        expect(parsed.get(CALLER_DID)).toEqual({ role: 'provision', lxms: [LXM_RESOLVE] });
        expect(parsed.get(OTHER_DID)).toEqual({ role: 'read' });
    });
});

describe('requireXrpcServiceAuth', () => {
    it('accepts valid ES256 token and sets caller context', async () => {
        const kp = await makeP256Keypair();
        const replayGuard = new MemoryReplayGuard();
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({
            replayGuard,
            resolveDidKey: async (iss) => (iss === CALLER_DID ? kp.didKey : null),
        });

        const token = await signServiceAuth({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_RESOLVE,
            privateKey: kp.privateKey,
        });

        const res = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.ok).toBe(true);
        expect(body.caller.iss).toBe(CALLER_DID);
        expect(body.caller.role).toBe('read');
    });

    it('accepts valid ES256K token', async () => {
        const kp = makeSecp256k1Keypair();
        const replayGuard = new MemoryReplayGuard();
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({
            replayGuard,
            resolveDidKey: async (iss) => (iss === CALLER_DID ? kp.didKey : null),
        });

        const token = signEs256K({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_ROUTING,
            jti: 'es256k-jti-1',
            privateKey: kp.privateKey,
        });

        const res = await testApp.request(`/xrpc/${LXM_ROUTING}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.caller.iss).toBe(CALLER_DID);
    });

    it('rejects missing Authorization header with 401', async () => {
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({ replayGuard: new MemoryReplayGuard() });
        const res = await testApp.request(`/xrpc/${LXM_RESOLVE}`, { method: 'POST' });
        expect(res.status).toBe(401);
        expect((await res.json()).error).toBe('AuthRequired');
    });

    it('fails closed with 403 when XRPC_SERVICE_AUTH_CALLERS is unset or empty', async () => {
        const kp = await makeP256Keypair();
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', '');
        const testApp = makeTestApp({
            replayGuard: new MemoryReplayGuard(),
            resolveDidKey: async () => kp.didKey,
        });
        const token = await signServiceAuth({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_RESOLVE,
            privateKey: kp.privateKey,
        });

        const res = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(403);
        expect((await res.json()).error).toBe('Forbidden');
    });

    it('rejects replayed jti with 401', async () => {
        const kp = await makeP256Keypair();
        const replayGuard = new MemoryReplayGuard();
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({
            replayGuard,
            resolveDidKey: async () => kp.didKey,
        });
        const token = await signServiceAuth({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_RESOLVE,
            jti: 'replay-me',
            privateKey: kp.privateKey,
        });

        const first = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        const second = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(first.status).toBe(200);
        expect(second.status).toBe(401);
        expect((await second.json()).error).toBe('TokenReplayed');
    });

    it('rejects missing jti with 401', async () => {
        const kp = await makeP256Keypair();
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({
            replayGuard: new MemoryReplayGuard(),
            resolveDidKey: async () => kp.didKey,
        });
        const token = await signServiceAuth({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_RESOLVE,
            jti: false,
            privateKey: kp.privateKey,
        });

        const res = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(401);
    });

    it('rejects wrong aud with 401', async () => {
        const kp = await makeP256Keypair();
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({
            replayGuard: new MemoryReplayGuard(),
            resolveDidKey: async () => kp.didKey,
        });
        const token = await signServiceAuth({
            iss: CALLER_DID,
            aud: 'did:web:wrong.example',
            lxm: LXM_RESOLVE,
            privateKey: kp.privateKey,
        });

        const res = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(401);
    });

    it('rejects wrong lxm with 403', async () => {
        const kp = await makeP256Keypair();
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({
            replayGuard: new MemoryReplayGuard(),
            resolveDidKey: async () => kp.didKey,
        });
        const token = await signServiceAuth({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_ROUTING,
            privateKey: kp.privateKey,
        });

        const res = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(403);
        expect((await res.json()).error).toBe('Forbidden');
    });

    it('rejects expired token with 401', async () => {
        const kp = await makeP256Keypair();
        const now = Math.floor(Date.now() / 1000);
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({
            replayGuard: new MemoryReplayGuard(),
            resolveDidKey: async () => kp.didKey,
        });
        const token = await signServiceAuth({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_RESOLVE,
            nowSec: now - 300,
            lifetimeSec: 60,
            privateKey: kp.privateKey,
        });

        const res = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(401);
        expect((await res.json()).error).toBe('ExpiredToken');
    });

    it('rejects unknown iss with 403', async () => {
        const kp = await makeP256Keypair();
        vi.stubEnv('XRPC_SERVICE_AUTH_CALLERS', CALLER_DID);
        const testApp = makeTestApp({
            replayGuard: new MemoryReplayGuard(),
            resolveDidKey: async () => kp.didKey,
        });
        const token = await signServiceAuth({
            iss: OTHER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_RESOLVE,
            privateKey: kp.privateKey,
        });

        const res = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
        });
        expect(res.status).toBe(403);
        expect((await res.json()).error).toBe('Forbidden');
    });

    it('enforces per-caller lxms allowlist', async () => {
        const kp = await makeP256Keypair();
        vi.stubEnv(
            'XRPC_SERVICE_AUTH_CALLERS',
            JSON.stringify({
                [CALLER_DID]: { role: 'read', lxms: [LXM_RESOLVE] },
            }),
        );
        const testApp = makeTestApp({
            replayGuard: new MemoryReplayGuard(),
            resolveDidKey: async () => kp.didKey,
        });

        const allowedToken = await signServiceAuth({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_RESOLVE,
            privateKey: kp.privateKey,
        });
        const deniedToken = await signServiceAuth({
            iss: CALLER_DID,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: LXM_ROUTING,
            privateKey: kp.privateKey,
        });

        const okRes = await testApp.request(`/xrpc/${LXM_RESOLVE}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${allowedToken}` },
        });
        const deniedRes = await testApp.request(`/xrpc/${LXM_ROUTING}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${deniedToken}` },
        });
        expect(okRes.status).toBe(200);
        expect(deniedRes.status).toBe(403);
    });
});
