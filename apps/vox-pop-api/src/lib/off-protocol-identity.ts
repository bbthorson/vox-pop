import {
    IdentityConfidenceSchema,
    isPhoneBindingStale,
    meetsConfidence,
    parseStirVerstat,
    type IdentityConfidence,
    type OffProtocolIdentityResolution,
    type ResolveOffProtocolIdentityInput,
    type ScreeningDecision,
} from 'shared/types/off-protocol-identity';
import type { ScreeningRuleRecord } from 'shared/types/records';
import {
    ensureUnverifiedCallerForPhone,
    findOrCreateAuthUserByPhone,
    findPhoneBindingsByPhone,
    unbindPhoneFromAuthUser,
} from './ports/bindings.js';
import type { VerifiedSession } from './identity/ports.js';

/**
 * Job 2 — Off-Protocol Identity Verification & Binding
 * (`docs/decisions/off-protocol-identity.md`).
 *
 * Central domain module resolving off-protocol identifiers (`+1...` phone
 * numbers, future email addresses) to Vox Pop uids and optional AT Protocol DIDs
 * with explicit confidence tiers and freshness tracking.
 *
 * Designed to stay cleanly behind an internal HTTP boundary today
 * (`/api/v1/system/identity/resolve`) so it can later graduate to an XRPC
 * service (`audio.voxpop.identity.resolveOffProtocol`) secured with
 * `@phonicfactory/atproto-cf-auth/service-auth`.
 */

function isLiveStatus(status: string): boolean {
    return status !== 'disabled' && status !== 'deactivated';
}

export async function resolveOffProtocolIdentity(
    input: ResolveOffProtocolIdentityInput,
    opts?: { now?: Date },
): Promise<OffProtocolIdentityResolution> {
    const now = opts?.now ?? new Date();

    if (input.channel === 'email') {
        return { confidence: 'unverified', stale: false };
    }

    const stirAttestation = parseStirVerstat(input.evidence?.stirVerstat);
    const forwarded = input.evidence?.forwarded;
    const createUnverified = input.createUnverified !== false;
    const bindings = await findPhoneBindingsByPhone(input.identifier);
    const liveVerified =
        bindings.verified && isLiveStatus(bindings.verified.status) ? bindings.verified : null;

    // Case A: Explicit STIR/SHAKEN failure — never attribute to a verified owner or DID.
    if (stirAttestation === 'failed') {
        if (!createUnverified) {
            return {
                uid: bindings.unverified?.uid,
                confidence: 'unverified',
                stirAttestation: 'failed',
                ...(forwarded !== undefined ? { forwarded } : {}),
                stale: false,
            };
        }
        const unverified = await ensureUnverifiedCallerForPhone(input.identifier);
        return {
            uid: unverified.uid,
            confidence: 'unverified',
            stirAttestation: 'failed',
            ...(forwarded !== undefined ? { forwarded } : {}),
            stale: false,
            created: unverified.created,
        };
    }

    // Case B: Full STIR/SHAKEN A attestation.
    if (stirAttestation === 'passed_a') {
        if (liveVerified) {
            const stale = isPhoneBindingStale(
                liveVerified.phoneVerifiedAt,
                liveVerified.phoneVerificationMethod,
                now,
            );
            return {
                uid: liveVerified.uid,
                ...(liveVerified.did ? { did: liveVerified.did } : {}),
                confidence: 'carrier_attested',
                stirAttestation: 'passed_a',
                ...(forwarded !== undefined ? { forwarded } : {}),
                ...(liveVerified.phoneVerifiedAt
                    ? { verifiedAt: liveVerified.phoneVerifiedAt.toISOString() }
                    : {}),
                ...(liveVerified.phoneVerificationMethod
                    ? { verificationMethod: liveVerified.phoneVerificationMethod }
                    : {}),
                stale,
                created: false,
            };
        }

        if (!createUnverified) {
            return {
                confidence: 'carrier_attested',
                stirAttestation: 'passed_a',
                ...(forwarded !== undefined ? { forwarded } : {}),
                stale: false,
            };
        }

        const ensured = await findOrCreateAuthUserByPhone(input.identifier, {
            method: 'carrier_stir_a',
        });
        return {
            uid: ensured.uid,
            confidence: 'carrier_attested',
            stirAttestation: 'passed_a',
            ...(forwarded !== undefined ? { forwarded } : {}),
            verifiedAt: now.toISOString(),
            verificationMethod: 'carrier_stir_a',
            stale: false,
            created: ensured.created,
        };
    }

    // Case C: passed_b, passed_c, or none (including forwarded calls where STIR was stripped).
    // Voice calls without STIR A never resolve to the verified owner row.
    // Explicit active SMS verification evidence is honored only when fresh.
    if (input.evidence?.smsVerifiedAt && liveVerified) {
        const smsStale = isPhoneBindingStale(input.evidence.smsVerifiedAt, 'sms_otp', now);
        return {
            uid: liveVerified.uid,
            ...(liveVerified.did ? { did: liveVerified.did } : {}),
            confidence: smsStale ? 'unverified' : 'sms_verified',
            stirAttestation,
            ...(forwarded !== undefined ? { forwarded } : {}),
            verifiedAt: input.evidence.smsVerifiedAt,
            verificationMethod: liveVerified.phoneVerificationMethod ?? 'sms_otp',
            stale: smsStale,
            created: false,
        };
    }

    if (!createUnverified) {
        return {
            uid: bindings.unverified?.uid,
            confidence: 'unverified',
            stirAttestation,
            ...(forwarded !== undefined ? { forwarded } : {}),
            stale: false,
        };
    }

    const unverified = await ensureUnverifiedCallerForPhone(input.identifier);
    return {
        uid: unverified.uid,
        confidence: 'unverified',
        stirAttestation,
        ...(forwarded !== undefined ? { forwarded } : {}),
        stale: false,
        created: unverified.created,
    };
}

/**
 * Evaluate a user's active screening rules for an inbound call, factoring in
 * STIR/SHAKEN attestation, forwarding status, and phone-binding freshness.
 */
export async function evaluateCallScreening(input: {
    callerPhoneNumber?: string;
    stirVerstat?: string;
    forwarded?: boolean;
    activeRules: ScreeningRuleRecord[];
    now?: Date;
}): Promise<ScreeningDecision> {
    if (!input.callerPhoneNumber || input.activeRules.length === 0) {
        return { action: 'none', reason: 'no_matching_rule' };
    }

    const matched = input.activeRules.find((r) => r.e164 === input.callerPhoneNumber);
    if (!matched) {
        return { action: 'none', reason: 'no_matching_rule' };
    }

    const stirAttestation = parseStirVerstat(input.stirVerstat);

    if (matched.action === 'screen') {
        return {
            action: 'screen',
            matchedRuleId: matched.id,
            reason:
                stirAttestation === 'failed'
                    ? 'allowlist_stir_failed'
                    : input.forwarded && stirAttestation === 'none'
                      ? 'allowlist_forwarded_stripped'
                      : 'allowlist_requires_stir_a',
        };
    }

    // `allow` rule: ring-through bypass requires STIR/SHAKEN A + fresh binding (if bound).
    if (stirAttestation === 'failed') {
        return {
            action: 'voicemail_only',
            matchedRuleId: matched.id,
            reason: 'allowlist_stir_failed',
        };
    }

    if (stirAttestation !== 'passed_a') {
        return {
            action: 'voicemail_only',
            matchedRuleId: matched.id,
            reason: input.forwarded ? 'allowlist_forwarded_stripped' : 'allowlist_requires_stir_a',
        };
    }

    const resolution = await resolveOffProtocolIdentity(
        {
            channel: 'phone',
            identifier: input.callerPhoneNumber,
            evidence: { stirVerstat: input.stirVerstat, forwarded: input.forwarded },
            createUnverified: false,
        },
        { now: input.now },
    );

    if (resolution.uid && resolution.stale) {
        return {
            action: 'voicemail_only',
            matchedRuleId: matched.id,
            reason: 'allowlist_binding_stale',
        };
    }

    return {
        action: 'allow_bypass',
        matchedRuleId: matched.id,
        reason: 'allowlist_attested',
    };
}

/**
 * Derive the explicit identity confidence tier for a verified session JWT.
 * Includes a safe fallback for in-flight 15-minute legacy JWTs minted before
 * the `confidence` claim was introduced.
 */
export function sessionConfidence(session: VerifiedSession): IdentityConfidence {
    const parsed = IdentityConfidenceSchema.safeParse(session.confidence);
    if (parsed.success) return parsed.data;

    if (session.audience === 'creator' && typeof session.did === 'string' && session.did.length > 0) {
        return 'did_authenticated';
    }
    if (session.audience === 'responder') {
        return 'sms_verified';
    }
    return 'unverified';
}

/**
 * Policy gate for DID-addressed private prompts (`/api/v1/private-prompts/link/{token}/*`).
 * Closes PR #13's SMS-session loophole by requiring `did_authenticated` session
 * confidence AND matching both the live linked DID and any `did` claim on the JWT.
 */
export function canAccessDidPrivatePrompt(
    session: VerifiedSession,
    recipientDid: string,
    liveLinkedDid: string | null,
): boolean {
    if (!meetsConfidence(sessionConfidence(session), 'did_authenticated')) return false;
    if (!liveLinkedDid || liveLinkedDid !== recipientDid) return false;
    if (typeof session.did === 'string' && session.did.length > 0 && session.did !== recipientDid) {
        return false;
    }
    return true;
}

/** Unbind a user's phone number and clear its freshness metadata via Job 2. */
export async function unbindPhoneIdentity(uid: string): Promise<{ cleared: boolean }> {
    return unbindPhoneFromAuthUser(uid);
}
