import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    resetDidKeyCache,
    seedDidKeyCache,
    signServiceAuth,
} from '@phonicfactory/atproto-cf-auth/service-auth';
import { VOXPOP_XRPC_NSID } from 'shared/nsid';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';
import { antiphonyOk, makeAntiphonyPost } from '../../../testing/factories.js';

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());
vi.mock('../../../lib/antiphony-client.js', () => ({
    getAntiphonyPost: vi.fn(),
    listAntiphonyPosts: vi.fn(),
}));
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { DEFAULT_XRPC_SERVICE_DID } = await import('../../../middleware/xrpc-service-auth.js');
const { getAntiphonyPost } = await import('../../../lib/antiphony-client.js');
const { bindPhoneToAuthUser, setBlueskyIdentity } = await import('../../../lib/ports/bindings.js');

const READ_CALLER = 'did:web:dialer-read.example';
const PROVISION_CALLER = 'did:web:dialer-provision.example';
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

async function generateCallerKey() {
    const pair = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['sign', 'verify'],
    );
    const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    return { privateKey: pair.privateKey, didKey: p256DidKey(pubJwk) };
}

const readKey = await generateCallerKey();
const provisionKey = await generateCallerKey();

async function xrpcPost(
    lxm: string,
    body: unknown,
    opts?: { iss?: string; privateKey?: CryptoKey; jti?: string },
) {
    const iss = opts?.iss ?? READ_CALLER;
    const privateKey = opts?.privateKey ?? (iss === PROVISION_CALLER ? provisionKey.privateKey : readKey.privateKey);
    const token = await signServiceAuth({
        iss,
        aud: DEFAULT_XRPC_SERVICE_DID,
        lxm,
        jti: opts?.jti,
        privateKey,
    });
    return app().request(`/xrpc/${lxm}`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
        },
        body: JSON.stringify(body),
    });
}

async function countUsers(): Promise<number> {
    const { rows } = await harness.db.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM users');
    return Number(rows[0]?.count ?? 0);
}

beforeEach(async () => {
    vi.resetAllMocks();
    vi.stubEnv('PII_BLIND_INDEX_KEY', Buffer.alloc(32, 3).toString('base64'));
    vi.stubEnv('PII_ENCRYPTION_KEY', Buffer.alloc(32, 5).toString('base64'));
    vi.stubEnv(
        'XRPC_SERVICE_AUTH_CALLERS',
        JSON.stringify({
            [READ_CALLER]: 'read',
            [PROVISION_CALLER]: 'provision',
        }),
    );
    resetDidKeyCache();
    seedDidKeyCache(READ_CALLER, readKey.didKey);
    seedDidKeyCache(PROVISION_CALLER, provisionKey.didKey);
    await harness.reset();
});

afterAll(async () => {
    resetDidKeyCache();
    await harness.close();
});

describe('POST /xrpc/audio.voxpop.identity.resolveOffProtocol', () => {
    it('returns carrier_attested resolution directly for passed_a with fresh verified binding', async () => {
        await harness.seedUsers('u-alice');
        await bindPhoneToAuthUser('u-alice', '+15551112222', { method: 'sms_otp' });
        await setBlueskyIdentity('u-alice', { handle: 'alice.bsky.social', did: 'did:plc:alice123456789012345' });

        const res = await xrpcPost(VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity, {
            channel: 'phone',
            identifier: '+15551112222',
            evidence: { stirVerstat: 'TN-Validation-Passed-A', forwarded: false },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const body = await res.json();
        expect(body.success).toBeUndefined();
        expect(body).toMatchObject({
            uid: 'u-alice',
            did: 'did:plc:alice123456789012345',
            confidence: 'carrier_attested',
            stirAttestation: 'passed_a',
            forwarded: false,
            stale: false,
            created: false,
        });
    });

    it('marks stale binding when phone_verified_at exceeds TTL', async () => {
        await harness.seedUsers('u-stale');
        await bindPhoneToAuthUser('u-stale', '+15552223333', { method: 'carrier_stir_a' });
        await harness.db.query(
            `UPDATE users SET phone_verified_at = now() - interval '120 days' WHERE uid = $1`,
            ['u-stale'],
        );

        const res = await xrpcPost(VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity, {
            channel: 'phone',
            identifier: '+15552223333',
            evidence: { stirVerstat: 'TN-Validation-Passed-A' },
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.uid).toBe('u-stale');
        expect(body.confidence).toBe('carrier_attested');
        expect(body.stale).toBe(true);
    });

    it('defaults createUnverified to false and creates no user rows', async () => {
        const res = await xrpcPost(VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity, {
            channel: 'phone',
            identifier: '+15559990000',
            evidence: { stirVerstat: 'TN-Validation-Passed-A' },
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.confidence).toBe('carrier_attested');
        expect(body.uid).toBeUndefined();
        expect(await countUsers()).toBe(0);
    });

    it('returns unverified for failed and none STIR/SHAKEN without creating rows', async () => {
        const failedRes = await xrpcPost(VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity, {
            channel: 'phone',
            identifier: '+15553334444',
            evidence: { stirVerstat: 'TN-Validation-Failed' },
        });
        expect(failedRes.status).toBe(200);
        expect(await failedRes.json()).toEqual({
            confidence: 'unverified',
            stirAttestation: 'failed',
            stale: false,
        });

        const noneRes = await xrpcPost(VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity, {
            channel: 'phone',
            identifier: '+15553334444',
            evidence: { forwarded: true },
        });
        expect(noneRes.status).toBe(200);
        expect(await noneRes.json()).toEqual({
            confidence: 'unverified',
            stirAttestation: 'none',
            forwarded: true,
            stale: false,
        });
        expect(await countUsers()).toBe(0);
    });

    it('rejects createUnverified: true for read callers and allows it for provision callers', async () => {
        const denied = await xrpcPost(VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity, {
            channel: 'phone',
            identifier: '+15554445555',
            createUnverified: true,
        });
        expect(denied.status).toBe(403);
        expect(await countUsers()).toBe(0);

        const allowed = await xrpcPost(
            VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity,
            {
                channel: 'phone',
                identifier: '+15554445555',
                createUnverified: true,
            },
            { iss: PROVISION_CALLER },
        );
        expect(allowed.status).toBe(200);
        const body = await allowed.json();
        expect(body.uid).toEqual(expect.any(String));
        expect(body.created).toBe(true);
        expect(await countUsers()).toBe(1);
    });
});

describe('POST /xrpc/audio.voxpop.voicemail.getRouting', () => {
    async function seedCalleeWithRule(opts?: { staleCaller?: boolean; ruleAction?: 'allow' | 'screen' }) {
        await harness.seedUsers('u-owner', 'u-caller');
        await setBlueskyIdentity('u-owner', { handle: 'owner.bsky.social', did: 'did:plc:owner123456789012345' });
        await harness.db.query(
            `INSERT INTO user_app_state (uid, default_prompt_id) VALUES ($1, $2)`,
            ['u-owner', 'p_default'],
        );
        await bindPhoneToAuthUser('u-caller', '+15557778888', { method: 'sms_otp' });
        if (opts?.staleCaller) {
            await harness.db.query(
                `UPDATE users SET phone_verified_at = now() - interval '200 days' WHERE uid = $1`,
                ['u-caller'],
            );
        }
        await harness.db.query(
            `INSERT INTO screening_rules (id, owner_id, e164, label, action, source, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, now())`,
            ['rule-1', 'u-owner', '+15557778888', 'Friend', opts?.ruleAction ?? 'allow', 'manual'],
        );
        vi.mocked(getAntiphonyPost).mockResolvedValue(
            antiphonyOk(
                makeAntiphonyPost({
                    id: 'p_default',
                    record: { text: 'Leave a note', title: 'Main line', createdAt: '2026-06-01T00:00:00.000Z' },
                    embed: { $type: 'dev.antiphony.embed.audio#view', url: 'https://signed/main.mp3' },
                }),
            ),
        );
    }

    it('resolves routing by did and omits screening when callerPhone is absent', async () => {
        await seedCalleeWithRule();
        const res = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {
            did: 'did:plc:owner123456789012345',
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBeUndefined();
        expect(body).toEqual({
            default: {
                postId: 'p_default',
                title: 'Main line',
                audioUrl: 'https://signed/main.mp3',
            },
            options: [],
        });
    });

    it('resolves routing by uid', async () => {
        await seedCalleeWithRule();
        const res = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, { uid: 'u-owner' });
        expect(res.status).toBe(200);
        expect((await res.json()).default.postId).toBe('p_default');
    });

    it('returns 404 for unknown did', async () => {
        const res = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {
            did: 'did:plc:nobody123456789012345',
        });
        expect(res.status).toBe(404);
        expect((await res.json()).error).toBe('NotFound');
    });

    it('returns 400 when both did and uid or neither are supplied', async () => {
        const neither = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {});
        const both = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {
            did: 'did:plc:owner123456789012345',
            uid: 'u-owner',
        });
        expect(neither.status).toBe(400);
        expect(both.status).toBe(400);
    });

    it('evaluates STIR/SHAKEN screening matrix accurately', async () => {
        await seedCalleeWithRule({ ruleAction: 'allow' });

        const allowRes = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {
            did: 'did:plc:owner123456789012345',
            callerPhone: '+15557778888',
            stirVerstat: 'TN-Validation-Passed-A',
        });
        expect((await allowRes.json()).screening).toEqual({
            action: 'allow_bypass',
            matchedRuleId: 'rule-1',
            reason: 'allowlist_attested',
        });

        const failedRes = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {
            uid: 'u-owner',
            callerPhone: '+15557778888',
            stirVerstat: 'TN-Validation-Failed',
        });
        expect((await failedRes.json()).screening).toEqual({
            action: 'voicemail_only',
            matchedRuleId: 'rule-1',
            reason: 'allowlist_stir_failed',
        });

        const forwardedRes = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {
            uid: 'u-owner',
            callerPhone: '+15557778888',
            forwarded: true,
        });
        expect((await forwardedRes.json()).screening).toEqual({
            action: 'voicemail_only',
            matchedRuleId: 'rule-1',
            reason: 'allowlist_forwarded_stripped',
        });
    });

    it('returns voicemail_only for stale bindings and screen for screen rules', async () => {
        await seedCalleeWithRule({ staleCaller: true, ruleAction: 'allow' });
        const staleRes = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {
            uid: 'u-owner',
            callerPhone: '+15557778888',
            stirVerstat: 'TN-Validation-Passed-A',
        });
        expect((await staleRes.json()).screening).toEqual({
            action: 'voicemail_only',
            matchedRuleId: 'rule-1',
            reason: 'allowlist_binding_stale',
        });

        await harness.db.query(`UPDATE screening_rules SET action = 'screen' WHERE id = 'rule-1'`);
        const screenRes = await xrpcPost(VOXPOP_XRPC_NSID.GetVoicemailRouting, {
            uid: 'u-owner',
            callerPhone: '+15557778888',
            stirVerstat: 'TN-Validation-Passed-A',
        });
        expect((await screenRes.json()).screening).toEqual({
            action: 'screen',
            matchedRuleId: 'rule-1',
            reason: 'allowlist_requires_stir_a',
        });
    });

    it('enforces jti replay protection end-to-end against Postgres seen_tokens', async () => {
        await seedCalleeWithRule();
        const first = await xrpcPost(
            VOXPOP_XRPC_NSID.GetVoicemailRouting,
            { uid: 'u-owner' },
            { jti: 'pg-replay-jti-1' },
        );
        const second = await xrpcPost(
            VOXPOP_XRPC_NSID.GetVoicemailRouting,
            { uid: 'u-owner' },
            { jti: 'pg-replay-jti-1' },
        );
        expect(first.status).toBe(200);
        expect(second.status).toBe(401);
        expect((await second.json()).error).toBe('TokenReplayed');
    });
});

describe('Switchboard inbound callback XRPC procedures', () => {
    it('handleForwardingVerification marks connector config verified and enabled', async () => {
        await harness.seedUsers('u-owner');
        await setBlueskyIdentity('u-owner', { handle: 'owner.bsky.social', did: 'did:plc:owner123456789012345' });
        await harness.db.query(
            `INSERT INTO connector_configs (owner_id, connector_type, enabled, settings, status, created_at, updated_at)
             VALUES ($1, 'telephony', false, '{"phoneNumber":"+15551234567"}'::jsonb, '{"state":"pending"}'::jsonb, now(), now())`,
            ['u-owner'],
        );

        const res = await xrpcPost(VOXPOP_XRPC_NSID.HandleForwardingVerification, {
            ownerDid: 'did:plc:owner123456789012345',
            ownerUid: 'u-owner',
            verified: true,
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true });

        const { rows } = await harness.db.query<{ enabled: boolean; state: string; vstatus: string }>(
            `SELECT enabled, status->>'state' AS state, status->'data'->>'verificationStatus' AS vstatus
             FROM connector_configs WHERE owner_id = $1 AND connector_type = 'telephony'`,
            ['u-owner'],
        );
        expect(rows[0]).toEqual({ enabled: true, state: 'active', vstatus: 'verified' });
    });

    it('handleCallerSmsConfirm upgrades reply provenance from unverified to sms_verified', async () => {
        await harness.db.query(
            `INSERT INTO reply_enrichments (post_id, caller_channel, caller_confidence, caller_stir_attestation)
             VALUES ('reply_sms_1', 'phone', 'unverified', 'none')`,
        );

        const res = await xrpcPost(VOXPOP_XRPC_NSID.HandleCallerSmsConfirm, {
            uid: 'u-caller',
            promptPostId: 'p_1',
            replyPostId: 'reply_sms_1',
            verifiedAt: '2026-12-30T12:00:00.000Z',
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true });

        const { rows } = await harness.db.query<{ caller_confidence: string }>(
            `SELECT caller_confidence FROM reply_enrichments WHERE post_id = 'reply_sms_1'`,
        );
        expect(rows[0]?.caller_confidence).toBe('sms_verified');
    });

    it('ingestRecording rejects missing audio file with 400 InvalidRequest', async () => {
        const token = await signServiceAuth({
            iss: READ_CALLER,
            aud: DEFAULT_XRPC_SERVICE_DID,
            lxm: VOXPOP_XRPC_NSID.IngestTelephonyRecording,
            privateKey: readKey.privateKey,
        });
        const form = new FormData();
        form.append(
            'metadata',
            JSON.stringify({
                ownerDid: 'did:plc:owner123456789012345',
                targetId: 'p_default',
                provenance: { channel: 'phone', confidence: 'unverified', stirAttestation: 'none' },
            }),
        );
        const res = await app().request(`/xrpc/${VOXPOP_XRPC_NSID.IngestTelephonyRecording}`, {
            method: 'POST',
            headers: { authorization: `Bearer ${token}` },
            body: form,
        });
        expect(res.status).toBe(400);
        expect((await res.json()).error).toBe('InvalidRequest');
    });
});
