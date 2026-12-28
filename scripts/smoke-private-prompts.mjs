#!/usr/bin/env node
/**
 * One-time live privacy smoke check for private prompts against api.antiphony.dev.
 *
 * Verifies that for a post created in an `audio.voxpop.space.private` space:
 *   1. Anonymous `dev.antiphony.audio.getPost` returns 404.
 *   2. The signed `embed.url` returned to an authorized reader returns 200.
 *   3. The same audio URL with `sig` and `exp` stripped returns 404.
 *
 * Modes (secrets are never printed):
 *   1. BFF session mode:
 *      VOXPOP_SESSION_TOKEN=... RECIPIENT=did:plc:... node scripts/smoke-private-prompts.mjs
 *      Optional: VOXPOP_API_BASE_URL (default https://api.voxpop.audio)
 *                ANTIPHONY_API_BASE_URL (default https://api.antiphony.dev)
 *
 *   2. Direct Antiphony app-DID key mode:
 *      APP_DID_SIGNING_KEY='{"kty":"EC",...}' node scripts/smoke-private-prompts.mjs
 *      Optional: ANTIPHONY_API_BASE_URL (default https://api.antiphony.dev)
 *                ANTIPHONY_SERVICE_DID (default derived did:web:<host>)
 *                APP_DID (default did:web:did.voxpop.audio)
 *
 * Always deletes the ephemeral test prompt (and space in direct mode) in `finally`.
 */

import { createPrivateKey, randomBytes, sign as cryptoSign } from 'node:crypto';

const PRIVATE_SPACE_TYPE = 'audio.voxpop.space.private';
const KEY_FRAGMENT = '#atproto';
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;

const antiphonyBase = (process.env.ANTIPHONY_API_BASE_URL || 'https://api.antiphony.dev').replace(/\/+$/, '');
const voxpopBase = (process.env.VOXPOP_API_BASE_URL || 'https://api.voxpop.audio').replace(/\/+$/, '');
const appDid = process.env.APP_DID?.trim() || 'did:web:did.voxpop.audio';

function antiphonyServiceDid() {
    const explicit = process.env.ANTIPHONY_SERVICE_DID?.trim();
    if (explicit) return explicit;
    const { hostname, port } = new URL(antiphonyBase);
    return `did:web:${port ? `${hostname}%3A${port}` : hostname}`;
}

/** Tiny valid 16 kHz mono 16-bit PCM WAV (0.2s of silence) with a random tail so CIDs never collide. */
function makeUniqueSilentWav() {
    const sampleRate = 16_000;
    const samples = 3_200;
    const dataBytes = samples * 2;
    const buf = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buf);
    const ascii = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
    };
    ascii(0, 'RIFF');
    view.setUint32(4, 36 + dataBytes, true);
    ascii(8, 'WAVE');
    ascii(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    ascii(36, 'data');
    view.setUint32(40, dataBytes, true);
    // Embed 16 random bytes in the least-significant bits so Antiphony stores a fresh blob.
    const nonce = randomBytes(16);
    for (let i = 0; i < nonce.length; i++) {
        view.setInt16(44 + i * 2, nonce[i] & 1, true);
    }
    return new Uint8Array(buf);
}

function b64url(input) {
    return Buffer.from(input).toString('base64url');
}

function loadSigningKey(raw) {
    const parsed = JSON.parse(raw);
    const jwk = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!jwk || typeof jwk !== 'object' || typeof jwk.d !== 'string' || jwk.crv !== 'P-256') {
        throw new Error('APP_DID_SIGNING_KEY must be a private P-256 JWK (or non-empty array of them).');
    }
    return {
        kid: jwk.kid || KEY_FRAGMENT,
        privateKey: createPrivateKey({ key: jwk, format: 'jwk' }),
    };
}

function signServiceJwt(key, lxm) {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'ES256', kid: key.kid }));
    const payload = b64url(
        JSON.stringify({
            iss: appDid,
            aud: antiphonyServiceDid(),
            lxm,
            iat: now,
            exp: now + 60,
        }),
    );
    const signingInput = `${header}.${payload}`;
    const rawSig = cryptoSign('sha256', Buffer.from(signingInput), {
        key: key.privateKey,
        dsaEncoding: 'ieee-p1363',
    });
    const r = rawSig.subarray(0, 32);
    const s = BigInt(`0x${rawSig.subarray(32).toString('hex')}`);
    const lowS = s <= P256_HALF_N ? rawSig.subarray(32) : Buffer.from((P256_N - s).toString(16).padStart(64, '0'), 'hex');
    return `${signingInput}.${Buffer.concat([r, lowS]).toString('base64url')}`;
}

function stripSignature(audioUrl) {
    const url = new URL(audioUrl);
    url.searchParams.delete('sig');
    url.searchParams.delete('exp');
    return url.toString();
}

function postIdFromUri(uri) {
    return uri.slice(uri.lastIndexOf('/') + 1);
}

async function expectStatus(label, url, expected, init = {}) {
    const res = await fetch(url, { redirect: 'manual', ...init });
    await res.arrayBuffer().catch(() => {});
    const ok = res.status === expected;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}: expected ${expected}, got ${res.status}`);
    return ok;
}

async function verifyPrivacy(postId, signedAudioUrl) {
    const anonGetPostUrl = `${antiphonyBase}/xrpc/dev.antiphony.audio.getPost?id=${encodeURIComponent(postId)}`;
    const unsignedAudioUrl = stripSignature(signedAudioUrl);

    const results = [
        await expectStatus('anonymous getPost', anonGetPostUrl, 404),
        await expectStatus('signed audio URL (positive control)', signedAudioUrl, 200),
        await expectStatus('unsigned audio URL', unsignedAudioUrl, 404),
    ];
    return results.every(Boolean);
}

async function runBffMode(sessionToken, recipient) {
    console.log(`Mode: BFF session (${voxpopBase} / ${antiphonyBase})`);
    const headers = { Authorization: `Bearer ${sessionToken}` };
    const form = new FormData();
    form.set('file', new File([makeUniqueSilentWav()], 'smoke.wav', { type: 'audio/wav' }));
    form.set('recipient', recipient);
    form.set('text', 'smoke check');
    form.set('transcribe', 'false');

    let postId = null;
    try {
        const createRes = await fetch(`${voxpopBase}/api/v1/private-prompts`, {
            method: 'POST',
            headers: { ...headers, 'Idempotency-Key': `smoke-${randomBytes(8).toString('hex')}` },
            body: form,
            redirect: 'manual',
        });
        if (!createRes.ok) {
            throw new Error(`POST /api/v1/private-prompts failed with ${createRes.status}`);
        }
        const created = await createRes.json();
        postId = created?.data?.id;
        if (!postId) throw new Error('Create response missing data.id');

        const getRes = await fetch(`${voxpopBase}/api/v1/private-prompts/${encodeURIComponent(postId)}`, {
            headers,
            redirect: 'manual',
        });
        if (!getRes.ok) {
            throw new Error(`GET /api/v1/private-prompts/${postId} failed with ${getRes.status}`);
        }
        const fetched = await getRes.json();
        const signedAudioUrl = fetched?.data?.recording?.audioUrl;
        if (!signedAudioUrl) throw new Error('Prompt view missing data.recording.audioUrl');

        return await verifyPrivacy(postId, signedAudioUrl);
    } finally {
        if (postId) {
            const delRes = await fetch(`${voxpopBase}/api/v1/private-prompts/${encodeURIComponent(postId)}`, {
                method: 'DELETE',
                headers,
                redirect: 'manual',
            });
            console.log(`Cleanup DELETE private-prompts/${postId}: ${delRes.status}`);
        }
    }
}

async function runDirectMode(rawKey) {
    console.log(`Mode: direct Antiphony app-DID key (${antiphonyBase})`);
    const key = loadSigningKey(rawKey);
    const skey = `smoke-${randomBytes(12).toString('hex')}`;
    const actor = `smoke-${randomBytes(6).toString('hex')}`;

    const xrpc = async (method, nsid, { query, json, rawBytes, contentType } = {}) => {
        const qs = query ? `?${new URLSearchParams(query).toString()}` : '';
        const headers = {
            Authorization: `Bearer ${signServiceJwt(key, nsid)}`,
            'X-Antiphony-Acting-Actor': actor,
        };
        let body;
        if (rawBytes) {
            headers['Content-Type'] = contentType;
            body = rawBytes;
        } else if (json !== undefined) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(json);
        }
        return fetch(`${antiphonyBase}/xrpc/${nsid}${qs}`, {
            method,
            headers,
            ...(body !== undefined ? { body } : {}),
            redirect: 'manual',
        });
    };

    let spaceCreated = false;
    let postId = null;
    try {
        const spaceRes = await xrpc('POST', 'dev.antiphony.space.putSpace', {
            json: {
                type: PRIVATE_SPACE_TYPE,
                skey,
                readPolicy: 'managing-app',
                writePolicy: 'managing-app',
            },
        });
        if (!spaceRes.ok) throw new Error(`putSpace failed with ${spaceRes.status}`);
        spaceCreated = true;

        const uploadRes = await xrpc('POST', 'dev.antiphony.audio.uploadAudio', {
            query: { spaceType: PRIVATE_SPACE_TYPE, skey },
            rawBytes: makeUniqueSilentWav(),
            contentType: 'audio/wav',
        });
        if (!uploadRes.ok) throw new Error(`uploadAudio failed with ${uploadRes.status}`);
        const uploaded = await uploadRes.json();
        if (!uploaded?.blob) throw new Error('uploadAudio response missing blob');

        const createRes = await xrpc('POST', 'dev.antiphony.audio.createPost', {
            json: {
                text: 'smoke check',
                embed: { $type: 'dev.antiphony.embed.audio', audio: uploaded.blob },
                space: { type: PRIVATE_SPACE_TYPE, skey },
            },
        });
        if (!createRes.ok) throw new Error(`createPost failed with ${createRes.status}`);
        const created = await createRes.json();
        if (!created?.uri) throw new Error('createPost response missing uri');
        postId = postIdFromUri(created.uri);

        const getRes = await xrpc('GET', 'dev.antiphony.audio.getPost', { query: { id: postId } });
        if (!getRes.ok) throw new Error(`authenticated getPost failed with ${getRes.status}`);
        const post = await getRes.json();
        const signedAudioUrl = post?.embed?.url;
        if (!signedAudioUrl) throw new Error('getPost response missing embed.url');

        return await verifyPrivacy(postId, signedAudioUrl);
    } finally {
        if (postId) {
            const delPost = await xrpc('POST', 'dev.antiphony.audio.deletePost', {
                json: { id: postId, replies: 'delete' },
            });
            console.log(`Cleanup deletePost ${postId}: ${delPost.status}`);
        }
        if (spaceCreated) {
            const delSpace = await xrpc('POST', 'dev.antiphony.space.deleteSpace', {
                json: { type: PRIVATE_SPACE_TYPE, skey },
            });
            console.log(`Cleanup deleteSpace ${skey}: ${delSpace.status}`);
        }
    }
}

async function main() {
    const sessionToken = process.env.VOXPOP_SESSION_TOKEN?.trim();
    const recipient = process.env.RECIPIENT?.trim();
    const signingKey = process.env.APP_DID_SIGNING_KEY?.trim();

    if (sessionToken) {
        if (!recipient) {
            console.error('VOXPOP_SESSION_TOKEN mode requires RECIPIENT (ATProto handle or DID).');
            process.exit(1);
        }
        const ok = await runBffMode(sessionToken, recipient);
        process.exit(ok ? 0 : 1);
    }

    if (signingKey) {
        const ok = await runDirectMode(signingKey);
        process.exit(ok ? 0 : 1);
    }

    console.error(
        [
            'No credentials configured. Run in one of two modes:',
            '  1. BFF session mode:',
            '     VOXPOP_SESSION_TOKEN=... RECIPIENT=did:plc:... node scripts/smoke-private-prompts.mjs',
            '  2. Direct Antiphony app-DID key mode:',
            "     APP_DID_SIGNING_KEY='{\"kty\":\"EC\",...}' node scripts/smoke-private-prompts.mjs",
        ].join('\n'),
    );
    process.exit(1);
}

main().catch((err) => {
    console.error(`ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
});
