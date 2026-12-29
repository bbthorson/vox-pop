import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreeningRuleRecord } from 'shared/types/records';
import { createPgHarness } from '../adapters/outbound/postgres/testing/harness.js';

const harness = await createPgHarness();
vi.mock('./neon.js', () => harness.neonModule());

const {
    bindPhoneToAuthUser,
    findOrCreateAuthUserByPhone,
    findPhoneBindingsByPhone,
    unbindPhoneFromAuthUser,
} = await import('../adapters/outbound/postgres/user-auth.js');
const {
    canAccessDidPrivatePrompt,
    evaluateCallScreening,
    resolveOffProtocolIdentity,
    sessionConfidence,
} = await import('./off-protocol-identity.js');

const DAY_MS = 24 * 60 * 60 * 1000;
const PHONE = '+15551234567';
const DID = 'did:plc:alice1234567890';

beforeEach(async () => {
    vi.stubEnv('PII_BLIND_INDEX_KEY', Buffer.alloc(32, 7).toString('base64'));
    vi.stubEnv('PII_ENCRYPTION_KEY', Buffer.alloc(32, 9).toString('base64'));
    await harness.reset();
});

afterAll(() => harness.close());

async function seedDidUser(uid: string, did: string) {
    await harness.seedUsers(uid);
    await harness.db.query('UPDATE users SET bluesky_did = $2, bluesky_handle = $3 WHERE uid = $1', [
        uid,
        did,
        'alice.bsky.social',
    ]);
}

describe('resolveOffProtocolIdentity', () => {
    it('returns unverified for email channel', async () => {
        const res = await resolveOffProtocolIdentity({
            channel: 'email',
            identifier: 'alice@example.com',
        });
        expect(res).toEqual({ confidence: 'unverified', stale: false });
    });

    it('isolates failed STIR/SHAKEN callers away from the verified owner and DID', async () => {
        const owner = await findOrCreateAuthUserByPhone(PHONE, { method: 'sms_otp' });
        await harness.db.query('UPDATE users SET bluesky_did = $2 WHERE uid = $1', [owner.uid, DID]);

        const res = await resolveOffProtocolIdentity({
            channel: 'phone',
            identifier: PHONE,
            evidence: { stirVerstat: 'TN-Validation-Failed' },
        });
        expect(res.confidence).toBe('unverified');
        expect(res.stirAttestation).toBe('failed');
        expect(res.uid).toBeDefined();
        expect(res.uid).not.toBe(owner.uid);
        expect(res.did).toBeUndefined();
        expect(res.stale).toBe(false);
    });

    it('resolves STIR/SHAKEN A to verified owner as carrier_attested with freshness tracking', async () => {
        const owner = await findOrCreateAuthUserByPhone(PHONE, { method: 'sms_otp' });
        await harness.db.query('UPDATE users SET bluesky_did = $2 WHERE uid = $1', [owner.uid, DID]);

        const now = new Date();
        const fresh = await resolveOffProtocolIdentity(
            {
                channel: 'phone',
                identifier: PHONE,
                evidence: { stirVerstat: 'TN-Validation-Passed-A' },
            },
            { now },
        );
        expect(fresh.uid).toBe(owner.uid);
        expect(fresh.did).toBe(DID);
        expect(fresh.confidence).toBe('carrier_attested');
        expect(fresh.stirAttestation).toBe('passed_a');
        expect(fresh.verificationMethod).toBe('sms_otp');
        expect(fresh.stale).toBe(false);

        // >180 days later, SMS-verified binding becomes stale.
        const staleSms = await resolveOffProtocolIdentity(
            {
                channel: 'phone',
                identifier: PHONE,
                evidence: { stirVerstat: 'TN-Validation-Passed-A' },
            },
            { now: new Date(now.getTime() + 181 * DAY_MS) },
        );
        expect(staleSms.stale).toBe(true);
        expect(staleSms.confidence).toBe('carrier_attested');
    });

    it('decays carrier_stir_a-only bindings after 90 days and never downgrades sms_otp', async () => {
        const now = new Date('2026-06-01T00:00:00.000Z');
        const created = await resolveOffProtocolIdentity(
            {
                channel: 'phone',
                identifier: PHONE,
                evidence: { stirVerstat: 'TN-Validation-Passed-A' },
            },
            { now },
        );
        expect(created.confidence).toBe('carrier_attested');
        expect(created.verificationMethod).toBe('carrier_stir_a');
        expect(created.uid).toBeDefined();

        // Set phone_verified_at to 91 days before `now`.
        const oldDate = new Date(now.getTime() - 91 * DAY_MS).toISOString();
        await harness.db.query('UPDATE users SET phone_verified_at = $2 WHERE uid = $1', [
            created.uid,
            oldDate,
        ]);
        const staleCarrier = await resolveOffProtocolIdentity(
            {
                channel: 'phone',
                identifier: PHONE,
                evidence: { stirVerstat: 'TN-Validation-Passed-A' },
            },
            { now },
        );
        expect(staleCarrier.stale).toBe(true);

        // Re-verifying via SMS OTP refreshes timestamp and method.
        await findOrCreateAuthUserByPhone(PHONE, { method: 'sms_otp' });
        // Subsequent carrier_stir_a call does NOT downgrade method back to carrier_stir_a.
        await findOrCreateAuthUserByPhone(PHONE, { method: 'carrier_stir_a' });
        const after = await findPhoneBindingsByPhone(PHONE);
        expect(after.verified?.phoneVerificationMethod).toBe('sms_otp');
    });

    it('isolates forwarded calls with stripped StirVerstat and passed_b/c into unverified rows', async () => {
        const owner = await findOrCreateAuthUserByPhone(PHONE, { method: 'sms_otp' });

        const forwarded = await resolveOffProtocolIdentity({
            channel: 'phone',
            identifier: PHONE,
            evidence: { forwarded: true },
        });
        expect(forwarded.confidence).toBe('unverified');
        expect(forwarded.stirAttestation).toBe('none');
        expect(forwarded.forwarded).toBe(true);
        expect(forwarded.uid).not.toBe(owner.uid);

        const passedB = await resolveOffProtocolIdentity({
            channel: 'phone',
            identifier: PHONE,
            evidence: { stirVerstat: 'TN-Validation-Passed-B' },
        });
        expect(passedB.confidence).toBe('unverified');
        expect(passedB.stirAttestation).toBe('passed_b');
        expect(passedB.uid).not.toBe(owner.uid);
    });

    it('clears phone_verified_at and phone_verification_method on unbind', async () => {
        await seedDidUser('u-unbind', DID);
        await bindPhoneToAuthUser('u-unbind', PHONE, { method: 'sms_otp' });
        const before = await findPhoneBindingsByPhone(PHONE);
        expect(before.verified?.phoneVerifiedAt).toBeInstanceOf(Date);
        expect(before.verified?.phoneVerificationMethod).toBe('sms_otp');

        const result = await unbindPhoneFromAuthUser('u-unbind');
        expect(result.cleared).toBe(true);
        const { rows } = await harness.db.query(
            'SELECT phone_hash, phone_verified_at, phone_verification_method FROM users WHERE uid = $1',
            ['u-unbind'],
        );
        expect(rows[0]).toEqual({
            phone_hash: null,
            phone_verified_at: null,
            phone_verification_method: null,
        });
    });

    it('supports explicit fresh smsVerifiedAt evidence', async () => {
        const owner = await findOrCreateAuthUserByPhone(PHONE, { method: 'sms_otp' });
        const now = new Date('2026-12-29T12:00:00.000Z');

        const fresh = await resolveOffProtocolIdentity(
            {
                channel: 'phone',
                identifier: PHONE,
                evidence: { smsVerifiedAt: new Date(now.getTime() - 10 * DAY_MS).toISOString() },
            },
            { now },
        );
        expect(fresh.uid).toBe(owner.uid);
        expect(fresh.confidence).toBe('sms_verified');
        expect(fresh.stale).toBe(false);

        const expired = await resolveOffProtocolIdentity(
            {
                channel: 'phone',
                identifier: PHONE,
                evidence: { smsVerifiedAt: new Date(now.getTime() - 181 * DAY_MS).toISOString() },
            },
            { now },
        );
        expect(expired.uid).toBe(owner.uid);
        expect(expired.confidence).toBe('unverified');
        expect(expired.stale).toBe(true);
    });
});

describe('evaluateCallScreening', () => {
    const allowRule: ScreeningRuleRecord = {
        id: 'rule-allow-1',
        ownerId: 'owner-1',
        e164: PHONE,
        label: 'Mom',
        action: 'allow',
        source: 'manual',
        expiresAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    const screenRule: ScreeningRuleRecord = {
        ...allowRule,
        id: 'rule-screen-1',
        action: 'screen',
    };

    it('allows bypass for allowlisted caller with STIR/SHAKEN A and fresh binding', async () => {
        await findOrCreateAuthUserByPhone(PHONE, { method: 'sms_otp' });
        const decision = await evaluateCallScreening({
            callerPhoneNumber: PHONE,
            stirVerstat: 'TN-Validation-Passed-A',
            activeRules: [allowRule],
        });
        expect(decision).toEqual({
            action: 'allow_bypass',
            matchedRuleId: 'rule-allow-1',
            reason: 'allowlist_attested',
        });
    });

    it('sends allowlisted caller to voicemail_only on failed STIR', async () => {
        const decision = await evaluateCallScreening({
            callerPhoneNumber: PHONE,
            stirVerstat: 'TN-Validation-Failed-No-Signature',
            activeRules: [allowRule],
        });
        expect(decision).toEqual({
            action: 'voicemail_only',
            matchedRuleId: 'rule-allow-1',
            reason: 'allowlist_stir_failed',
        });
    });

    it('sends forwarded allowlisted caller with stripped STIR to voicemail_only', async () => {
        const decision = await evaluateCallScreening({
            callerPhoneNumber: PHONE,
            forwarded: true,
            activeRules: [allowRule],
        });
        expect(decision).toEqual({
            action: 'voicemail_only',
            matchedRuleId: 'rule-allow-1',
            reason: 'allowlist_forwarded_stripped',
        });
    });

    it('sends allowlisted caller with stale binding to voicemail_only', async () => {
        const owner = await findOrCreateAuthUserByPhone(PHONE, { method: 'carrier_stir_a' });
        const now = new Date('2026-12-29T00:00:00.000Z');
        await harness.db.query('UPDATE users SET phone_verified_at = $2 WHERE uid = $1', [
            owner.uid,
            new Date(now.getTime() - 95 * DAY_MS).toISOString(),
        ]);

        const decision = await evaluateCallScreening({
            callerPhoneNumber: PHONE,
            stirVerstat: 'TN-Validation-Passed-A',
            activeRules: [allowRule],
            now,
        });
        expect(decision).toEqual({
            action: 'voicemail_only',
            matchedRuleId: 'rule-allow-1',
            reason: 'allowlist_binding_stale',
        });
    });

    it('returns screen decision for screen rules', async () => {
        const decision = await evaluateCallScreening({
            callerPhoneNumber: PHONE,
            stirVerstat: 'TN-Validation-Passed-A',
            activeRules: [screenRule],
        });
        expect(decision).toEqual({
            action: 'screen',
            matchedRuleId: 'rule-screen-1',
            reason: 'allowlist_requires_stir_a',
        });
    });
});

describe('sessionConfidence & canAccessDidPrivatePrompt', () => {
    it('derives safe fallback confidence for legacy JWTs without confidence claim', () => {
        expect(sessionConfidence({ uid: 'u1', audience: 'creator', did: DID })).toBe('did_authenticated');
        expect(sessionConfidence({ uid: 'u1', audience: 'creator' })).toBe('unverified');
        expect(sessionConfidence({ uid: 'u1', audience: 'responder' })).toBe('sms_verified');
        expect(sessionConfidence({ uid: 'u1', audience: 'api' })).toBe('unverified');
    });

    it('allows did_authenticated matching live DID and denies sms_verified or mismatched DID', () => {
        expect(
            canAccessDidPrivatePrompt(
                { uid: 'u1', audience: 'responder', did: DID, confidence: 'did_authenticated' },
                DID,
                DID,
            ),
        ).toBe(true);
        expect(
            canAccessDidPrivatePrompt(
                { uid: 'u1', audience: 'responder', confidence: 'sms_verified' },
                DID,
                DID,
            ),
        ).toBe(false);
        expect(
            canAccessDidPrivatePrompt(
                { uid: 'u1', audience: 'creator', did: 'did:plc:other', confidence: 'did_authenticated' },
                DID,
                DID,
            ),
        ).toBe(false);
        expect(
            canAccessDidPrivatePrompt(
                { uid: 'u1', audience: 'creator', did: DID, confidence: 'did_authenticated' },
                DID,
                null,
            ),
        ).toBe(false);
    });
});
