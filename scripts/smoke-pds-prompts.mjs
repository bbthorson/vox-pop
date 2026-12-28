#!/usr/bin/env node
/**
 * Live smoke check for personal public PDS prompt publishing (Bridge 2).
 *
 * Verifies end-to-end against a real Bluesky/ATProto PDS account:
 *   1. `GET /api/v1/atproto/pds-prompts/status` confirms `connected: true`.
 *   2. Uploads a tiny unique silent WAV via `POST /api/v1/audio/upload`.
 *   3. Publishes via `POST /api/v1/atproto/pds-prompts` (MP3 normalize → PDS
 *      `uploadBlob` → `createRecord` → BFF `register-pds`).
 *   4. Reads `GET /api/v1/prompts/{postId}` and confirms matching AT-URI and
 *      playable `embed.url` (`200`).
 *   5. Confirms `PATCH /api/v1/prompts/{postId}/visibility` `{ visibility: "unlisted" }`
 *      returns `400`.
 *   6. Resolves the creator's PDS and confirms `com.atproto.repo.getRecord`
 *      returns the record with `embed.audio.mimeType === "audio/mpeg"`.
 *   7. Unless `--keep` is passed, deletes via `DELETE /api/v1/atproto/pds-prompts/{postId}`
 *      in `finally` and confirms `GET /api/v1/prompts/{postId}` returns `404`.
 *
 * Usage:
 *   VOXPOP_SESSION_TOKEN=... node scripts/smoke-pds-prompts.mjs [--keep]
 *
 * Optional env:
 *   VOXPOP_WEB_BASE_URL (default https://voxpop.app)
 *   VOXPOP_API_BASE_URL (default https://api.voxpop.audio)
 */

import { randomBytes } from 'node:crypto';

const webBase = (process.env.VOXPOP_WEB_BASE_URL || 'https://voxpop.app').replace(/\/+$/, '');
const apiBase = (process.env.VOXPOP_API_BASE_URL || 'https://api.voxpop.audio').replace(/\/+$/, '');
const sessionToken = process.env.VOXPOP_SESSION_TOKEN?.trim();
const keep = process.argv.includes('--keep');

if (!sessionToken) {
    console.error('VOXPOP_SESSION_TOKEN is required.');
    process.exit(1);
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
    const nonce = randomBytes(16);
    for (let i = 0; i < nonce.length; i++) {
        view.setInt16(44 + i * 2, nonce[i] & 1, true);
    }
    return new Uint8Array(buf);
}

function assert(cond, message) {
    if (!cond) {
        console.error(`FAIL ${message}`);
        throw new Error(message);
    }
    console.log(`PASS ${message}`);
}

function parseAtUri(uri) {
    if (!uri?.startsWith('at://')) return null;
    const parts = uri.slice('at://'.length).split('/');
    if (parts.length !== 3) return null;
    const [repo, collection, rkey] = parts;
    return repo && collection && rkey ? { repo, collection, rkey } : null;
}

async function resolvePdsEndpoint(did) {
    let docUrl;
    if (did.startsWith('did:plc:')) {
        docUrl = `https://plc.directory/${encodeURIComponent(did)}`;
    } else if (did.startsWith('did:web:')) {
        const host = decodeURIComponent(did.slice('did:web:'.length));
        docUrl = `https://${host}/.well-known/did.json`;
    } else {
        throw new Error(`Unsupported DID method: ${did}`);
    }
    const res = await fetch(docUrl, { redirect: 'manual' });
    if (!res.ok) throw new Error(`Could not resolve DID doc (${res.status}) for ${did}`);
    const doc = await res.json();
    const svc = (doc.service ?? []).find((s) => s.id === '#atproto_pds' || s.type === 'AtprotoPersonalDataServer');
    if (!svc?.serviceEndpoint) throw new Error(`No #atproto_pds endpoint found for ${did}`);
    return svc.serviceEndpoint.replace(/\/+$/, '');
}

async function main() {
    const webHeaders = {
        Cookie: `__session=${sessionToken}`,
        Origin: webBase,
    };
    const apiHeaders = {
        Authorization: `Bearer ${sessionToken}`,
    };

    const statusRes = await fetch(`${webBase}/api/v1/atproto/pds-prompts/status`, {
        headers: webHeaders,
        redirect: 'manual',
    });
    assert(statusRes.status === 200, `status returned 200 (got ${statusRes.status})`);
    const statusBody = await statusRes.json();
    assert(statusBody?.data?.connected === true, 'PDS prompt publishing is connected');
    const did = statusBody.data.did;

    const form = new FormData();
    form.set('file', new File([makeUniqueSilentWav()], 'smoke.wav', { type: 'audio/wav' }));
    const uploadRes = await fetch(`${apiBase}/api/v1/audio/upload`, {
        method: 'POST',
        headers: apiHeaders,
        body: form,
        redirect: 'manual',
    });
    assert(uploadRes.status === 200, `audio upload returned 200 (got ${uploadRes.status})`);
    const uploadBody = await uploadRes.json();
    const blob = uploadBody?.data?.blob;
    assert(blob?.$type === 'blob' && typeof blob?.ref?.$link === 'string', 'audio upload returned blob ref');

    let postId;
    try {
        const pubRes = await fetch(`${webBase}/api/v1/atproto/pds-prompts`, {
            method: 'POST',
            headers: { ...webHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title: 'Bridge 2 smoke check',
                text: 'Ephemeral PDS prompt verification record.',
                embed: {
                    $type: 'dev.antiphony.embed.audio',
                    audio: blob,
                    durationMs: 200,
                },
            }),
            redirect: 'manual',
        });
        assert(pubRes.status === 200, `publish returned 200 (got ${pubRes.status})`);
        const pubBody = await pubRes.json();
        postId = pubBody?.data?.postId;
        const uri = pubBody?.data?.uri;
        assert(typeof postId === 'string' && pubBody?.data?.storage === 'pds', 'publish returned storage=pds');
        assert(typeof uri === 'string' && uri.startsWith(`at://${did}/dev.antiphony.audio.post/`), `URI belongs to ${did}`);

        const getRes = await fetch(`${apiBase}/api/v1/prompts/${encodeURIComponent(postId)}`, {
            redirect: 'manual',
        });
        assert(getRes.status === 200, `public GET /prompts/${postId} returned 200 (got ${getRes.status})`);
        const getBody = await getRes.json();
        assert(getBody?.data?.uri === uri, 'public prompt view carries matching PDS URI');
        const audioUrl = getBody?.data?.embed?.url;
        assert(typeof audioUrl === 'string' && audioUrl.length > 0, 'public prompt view carries embed.url');

        const audioRes = await fetch(audioUrl, { redirect: 'manual' });
        await audioRes.arrayBuffer().catch(() => {});
        assert(audioRes.status === 200, `embed.url returned 200 (got ${audioRes.status})`);

        const unlistRes = await fetch(`${apiBase}/api/v1/prompts/${encodeURIComponent(postId)}/visibility`, {
            method: 'PATCH',
            headers: { ...apiHeaders, 'Content-Type': 'application/json' },
            body: JSON.stringify({ visibility: 'unlisted' }),
            redirect: 'manual',
        });
        assert(unlistRes.status === 400, `unlisting PDS prompt refused with 400 (got ${unlistRes.status})`);

        const parsed = parseAtUri(uri);
        assert(parsed !== null, 'parsed published AT URI');
        const pds = await resolvePdsEndpoint(parsed.repo);
        const recUrl = `${pds}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(parsed.repo)}&collection=${encodeURIComponent(parsed.collection)}&rkey=${encodeURIComponent(parsed.rkey)}`;
        const recRes = await fetch(recUrl, { redirect: 'manual' });
        assert(recRes.status === 200, `PDS getRecord returned 200 (got ${recRes.status})`);
        const recBody = await recRes.json();
        assert(
            recBody?.value?.embed?.audio?.mimeType === 'audio/mpeg',
            `PDS blob mimeType is audio/mpeg (got ${recBody?.value?.embed?.audio?.mimeType})`,
        );

        if (keep) {
            console.log(`KEEP ${uri} (postId=${postId})`);
        }
    } finally {
        if (postId && !keep) {
            const delRes = await fetch(`${webBase}/api/v1/atproto/pds-prompts/${encodeURIComponent(postId)}`, {
                method: 'DELETE',
                headers: webHeaders,
                redirect: 'manual',
            });
            assert(delRes.status === 200, `cleanup DELETE returned 200 (got ${delRes.status})`);
            const afterRes = await fetch(`${apiBase}/api/v1/prompts/${encodeURIComponent(postId)}`, {
                redirect: 'manual',
            });
            assert(afterRes.status === 404, `post-delete GET returned 404 (got ${afterRes.status})`);
        }
    }

    console.log('ALL CHECKS PASSED');
}

main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
