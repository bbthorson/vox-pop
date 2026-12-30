import { describe, expect, it } from 'vitest';
import {
    CARRIER_PHONE_BINDING_TTL_DAYS,
    GetVoicemailRoutingInputSchema,
    SMS_PHONE_BINDING_TTL_DAYS,
    callerProvenanceLabel,
    isPhoneBindingStale,
    meetsConfidence,
    parseStirVerstat,
} from './off-protocol-identity';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('parseStirVerstat', () => {
    it('maps passed A/B/C headers accurately', () => {
        expect(parseStirVerstat('TN-Validation-Passed-A')).toBe('passed_a');
        expect(parseStirVerstat('TN-Validation-Passed-B')).toBe('passed_b');
        expect(parseStirVerstat('TN-Validation-Passed-C')).toBe('passed_c');
        expect(parseStirVerstat(' TN-Validation-Passed-A ')).toBe('passed_a');
    });

    it('maps any TN-Validation-Failed* header to failed', () => {
        expect(parseStirVerstat('TN-Validation-Failed')).toBe('failed');
        expect(parseStirVerstat('TN-Validation-Failed-No-Signature')).toBe('failed');
    });

    it('maps absent, empty, and unknown headers to none', () => {
        expect(parseStirVerstat(undefined)).toBe('none');
        expect(parseStirVerstat('')).toBe('none');
        expect(parseStirVerstat('No-TN-Validation')).toBe('none');
        expect(parseStirVerstat('Something-Unexpected')).toBe('none');
    });
});

describe('meetsConfidence', () => {
    it('enforces strict ordering unverified < carrier_attested < sms_verified < did_authenticated', () => {
        expect(meetsConfidence('unverified', 'unverified')).toBe(true);
        expect(meetsConfidence('unverified', 'carrier_attested')).toBe(false);
        expect(meetsConfidence('carrier_attested', 'carrier_attested')).toBe(true);
        expect(meetsConfidence('carrier_attested', 'sms_verified')).toBe(false);
        expect(meetsConfidence('sms_verified', 'carrier_attested')).toBe(true);
        expect(meetsConfidence('sms_verified', 'did_authenticated')).toBe(false);
        expect(meetsConfidence('did_authenticated', 'did_authenticated')).toBe(true);
        expect(meetsConfidence('did_authenticated', 'sms_verified')).toBe(true);
    });
});

describe('isPhoneBindingStale', () => {
    const now = new Date('2026-12-29T12:00:00.000Z');

    it('treats missing or invalid timestamps as stale', () => {
        expect(isPhoneBindingStale(null, 'sms_otp', now)).toBe(true);
        expect(isPhoneBindingStale(undefined, 'carrier_stir_a', now)).toBe(true);
        expect(isPhoneBindingStale('not-a-date', 'sms_otp', now)).toBe(true);
    });

    it('decays carrier_stir_a bindings after 90 days', () => {
        const fresh = new Date(now.getTime() - (CARRIER_PHONE_BINDING_TTL_DAYS - 1) * DAY_MS);
        const stale = new Date(now.getTime() - (CARRIER_PHONE_BINDING_TTL_DAYS + 1) * DAY_MS);
        expect(isPhoneBindingStale(fresh, 'carrier_stir_a', now)).toBe(false);
        expect(isPhoneBindingStale(stale, 'carrier_stir_a', now)).toBe(true);
    });

    it('decays SMS-verified and legacy backfill bindings after 180 days', () => {
        const fresh = new Date(now.getTime() - (SMS_PHONE_BINDING_TTL_DAYS - 1) * DAY_MS);
        const stale = new Date(now.getTime() - (SMS_PHONE_BINDING_TTL_DAYS + 1) * DAY_MS);
        expect(isPhoneBindingStale(fresh.toISOString(), 'sms_otp', now)).toBe(false);
        expect(isPhoneBindingStale(stale.toISOString(), 'sms_otp', now)).toBe(true);
        expect(isPhoneBindingStale(fresh, 'sms_confirmation', now)).toBe(false);
        expect(isPhoneBindingStale(stale, 'sms_confirmation', now)).toBe(true);
        expect(isPhoneBindingStale(fresh, 'legacy_backfill', now)).toBe(false);
        expect(isPhoneBindingStale(stale, 'legacy_backfill', now)).toBe(true);
    });
});

describe('callerProvenanceLabel', () => {
    it('returns honest labels for every confidence tier and failed attestation', () => {
        expect(callerProvenanceLabel({ channel: 'phone', confidence: 'did_authenticated' })).toBe('Verified by Bluesky');
        expect(callerProvenanceLabel({ channel: 'phone', confidence: 'sms_verified' })).toBe('Verified by text');
        expect(callerProvenanceLabel({ channel: 'phone', confidence: 'carrier_attested' })).toBe('Verified by carrier');
        expect(callerProvenanceLabel({ channel: 'phone', confidence: 'unverified', stirAttestation: 'none' })).toBe('Unverified caller ID');
        expect(callerProvenanceLabel({ channel: 'phone', confidence: 'unverified', stirAttestation: 'failed' })).toBe(
            'Unverified caller ID (attestation failed)',
        );
    });
});

describe('GetVoicemailRoutingInputSchema', () => {
    it('accepts did-only or uid-only input with optional screening fields', () => {
        expect(
            GetVoicemailRoutingInputSchema.safeParse({ did: 'did:plc:abc123' }).success,
        ).toBe(true);
        expect(
            GetVoicemailRoutingInputSchema.safeParse({
                uid: 'u-123',
                callerPhone: '+15551234567',
                stirVerstat: 'TN-Validation-Passed-A',
                forwarded: false,
            }).success,
        ).toBe(true);
    });

    it('rejects missing both did and uid, or supplying both', () => {
        expect(GetVoicemailRoutingInputSchema.safeParse({}).success).toBe(false);
        expect(
            GetVoicemailRoutingInputSchema.safeParse({
                callerPhone: '+15551234567',
            }).success,
        ).toBe(false);
        expect(
            GetVoicemailRoutingInputSchema.safeParse({
                did: 'did:plc:abc123',
                uid: 'u-123',
            }).success,
        ).toBe(false);
    });
});
