import { z } from 'zod';

/**
 * Job 2 — Off-Protocol Identity Verification & Binding contract.
 *
 * Phone numbers and email addresses are spoofable, recycled, and SIM-swappable,
 * so resolving an off-protocol identifier to a Vox Pop uid / AT Protocol DID
 * must NEVER collapse to a boolean. Every resolution carries an explicit
 * confidence tier, optional carrier/forwarding evidence, and freshness metadata.
 *
 * See `docs/decisions/off-protocol-identity.md`.
 */

const IsoTimestampSchema = z.iso.datetime({ offset: true });

export const IdentityConfidenceSchema = z.enum([
    'unverified',
    'carrier_attested',
    'sms_verified',
    'did_authenticated',
]);
export type IdentityConfidence = z.infer<typeof IdentityConfidenceSchema>;

export const IDENTITY_CONFIDENCE_RANK: Record<IdentityConfidence, number> = {
    unverified: 0,
    carrier_attested: 1,
    sms_verified: 2,
    did_authenticated: 3,
};

export const StirAttestationSchema = z.enum([
    'passed_a',
    'passed_b',
    'passed_c',
    'failed',
    'none',
]);
export type StirAttestation = z.infer<typeof StirAttestationSchema>;

export const PhoneVerificationMethodSchema = z.enum([
    'sms_otp',
    'sms_confirmation',
    'carrier_stir_a',
    'legacy_backfill',
]);
export type PhoneVerificationMethod = z.infer<typeof PhoneVerificationMethodSchema>;

export const OffProtocolChannelSchema = z.enum(['phone', 'email']);
export type OffProtocolChannel = z.infer<typeof OffProtocolChannelSchema>;

export const OffProtocolEvidenceSchema = z.object({
    stirVerstat: z.string().optional(),
    forwarded: z.boolean().optional(),
    smsVerifiedAt: IsoTimestampSchema.optional(),
});
export type OffProtocolEvidence = z.infer<typeof OffProtocolEvidenceSchema>;

export const ResolveOffProtocolIdentityInputSchema = z.object({
    channel: OffProtocolChannelSchema,
    identifier: z.string().min(1),
    evidence: OffProtocolEvidenceSchema.optional(),
    createUnverified: z.boolean().optional(),
});
export type ResolveOffProtocolIdentityInput = z.infer<typeof ResolveOffProtocolIdentityInputSchema>;

export const OffProtocolIdentityResolutionSchema = z.object({
    uid: z.string().optional(),
    did: z.string().optional(),
    confidence: IdentityConfidenceSchema,
    stirAttestation: StirAttestationSchema.optional(),
    forwarded: z.boolean().optional(),
    verifiedAt: IsoTimestampSchema.optional(),
    verificationMethod: PhoneVerificationMethodSchema.optional(),
    stale: z.boolean(),
    created: z.boolean().optional(),
});
export type OffProtocolIdentityResolution = z.infer<typeof OffProtocolIdentityResolutionSchema>;

export const ReplyCallerProvenanceSchema = z.object({
    channel: OffProtocolChannelSchema,
    confidence: IdentityConfidenceSchema,
    stirAttestation: StirAttestationSchema.optional(),
    forwarded: z.boolean().optional(),
    verifiedAt: IsoTimestampSchema.optional(),
});
export type ReplyCallerProvenance = z.infer<typeof ReplyCallerProvenanceSchema>;

export const ScreeningDecisionReasonSchema = z.enum([
    'no_matching_rule',
    'allowlist_attested',
    'allowlist_requires_stir_a',
    'allowlist_forwarded_stripped',
    'allowlist_stir_failed',
    'allowlist_binding_stale',
    'blocklist_matched',
    'blocklist_stir_failed',
]);
export type ScreeningDecisionReason = z.infer<typeof ScreeningDecisionReasonSchema>;

export const ScreeningDecisionActionSchema = z.enum([
    'allow_bypass',
    'screen',
    'voicemail_only',
    'block',
    'none',
]);
export type ScreeningDecisionAction = z.infer<typeof ScreeningDecisionActionSchema>;

export const ScreeningDecisionSchema = z.object({
    action: ScreeningDecisionActionSchema,
    matchedRuleId: z.string().optional(),
    reason: ScreeningDecisionReasonSchema,
});
export type ScreeningDecision = z.infer<typeof ScreeningDecisionSchema>;

export const VoicemailRoutingTargetSchema = z.object({
    postId: z.string().min(1),
    title: z.string(),
    audioUrl: z.string().optional(),
    orgName: z.string().optional(),
});
export type VoicemailRoutingTarget = z.infer<typeof VoicemailRoutingTargetSchema>;

export const VoicemailRoutingOptionSchema = VoicemailRoutingTargetSchema.extend({
    extension: z.string().min(1),
});
export type VoicemailRoutingOption = z.infer<typeof VoicemailRoutingOptionSchema>;

export const GetVoicemailRoutingInputSchema = z
    .object({
        did: z.string().min(1).max(256).optional(),
        uid: z.string().min(1).max(128).optional(),
        callerPhone: z.string().min(1).max(64).optional(),
        stirVerstat: z.string().optional(),
        forwarded: z.boolean().optional(),
    })
    .refine((v) => Boolean(v.did) !== Boolean(v.uid), {
        message: 'Exactly one of did or uid must be provided',
    });
export type GetVoicemailRoutingInput = z.infer<typeof GetVoicemailRoutingInputSchema>;

export const GetVoicemailRoutingOutputSchema = z.object({
    default: VoicemailRoutingTargetSchema.nullable(),
    options: z.array(VoicemailRoutingOptionSchema),
    screening: ScreeningDecisionSchema.optional(),
});
export type GetVoicemailRoutingOutput = z.infer<typeof GetVoicemailRoutingOutputSchema>;

/** Decay window (days) for SMS-verified phone bindings (`sms_otp`, `sms_confirmation`, `legacy_backfill`). */
export const SMS_PHONE_BINDING_TTL_DAYS = 180;

/** Decay window (days) for carrier-only phone bindings (`carrier_stir_a`). */
export const CARRIER_PHONE_BINDING_TTL_DAYS = 90;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Normalize Twilio's STIR/SHAKEN `StirVerstat` header into our canonical
 * attestation tier. Forwarded calls and carriers that strip the header yield
 * `'none'` — distinct from explicit `'failed'`.
 */
export function parseStirVerstat(stirVerstat?: string): StirAttestation {
    if (!stirVerstat) return 'none';
    const trimmed = stirVerstat.trim();
    if (trimmed === 'TN-Validation-Passed-A') return 'passed_a';
    if (trimmed === 'TN-Validation-Passed-B') return 'passed_b';
    if (trimmed === 'TN-Validation-Passed-C') return 'passed_c';
    if (trimmed.startsWith('TN-Validation-Failed')) return 'failed';
    return 'none';
}

/** True when `actual` satisfies or exceeds `required` in the confidence ladder. */
export function meetsConfidence(
    actual: IdentityConfidence,
    required: IdentityConfidence,
): boolean {
    return IDENTITY_CONFIDENCE_RANK[actual] >= IDENTITY_CONFIDENCE_RANK[required];
}

/**
 * True when a stored phone binding has exceeded its freshness window (or has no
 * verification timestamp). Carrier-only bindings decay after 90 days;
 * SMS-verified bindings decay after 180 days.
 */
export function isPhoneBindingStale(
    verifiedAt: Date | string | null | undefined,
    method: PhoneVerificationMethod | null | undefined,
    now: Date = new Date(),
): boolean {
    if (verifiedAt === null || verifiedAt === undefined) return true;
    const verifiedDate = verifiedAt instanceof Date ? verifiedAt : new Date(verifiedAt);
    if (Number.isNaN(verifiedDate.getTime())) return true;
    const ttlDays =
        method === 'carrier_stir_a' ? CARRIER_PHONE_BINDING_TTL_DAYS : SMS_PHONE_BINDING_TTL_DAYS;
    return now.getTime() - verifiedDate.getTime() > ttlDays * MS_PER_DAY;
}

/**
 * Honest human-readable label describing how a reply's sender/caller was
 * verified. Never implies cryptographic DID proof from carrier or SMS signals.
 */
export function callerProvenanceLabel(provenance: ReplyCallerProvenance): string {
    switch (provenance.confidence) {
        case 'did_authenticated':
            return 'Verified by Bluesky';
        case 'sms_verified':
            return 'Verified by text';
        case 'carrier_attested':
            return 'Verified by carrier';
        case 'unverified':
            return provenance.stirAttestation === 'failed'
                ? 'Unverified caller ID (attestation failed)'
                : 'Unverified caller ID';
    }
}
