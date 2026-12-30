import { OpenAPIHono, z } from '@hono/zod-openapi';
import {
    getForwardingInstructions,
    isAllowedDestination,
    maskPhoneNumber,
} from 'shared/types/off-protocol-identity';
import {
    CallForwardingConfigSchema,
    NumberKindSchema,
    type CallForwardingConfig,
    type ConnectorConfigRecord,
} from 'shared/types/records';
import { requireAuth } from '../../../middleware/auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { requireCreatorPro } from '../../../middleware/require-tier.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import {
    envelopeValidationHook,
    errorResponse,
    jsonResponse,
} from '../../../lib/openapi-envelopes.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import { connectorConfigService, loadUserProfile } from '../../../lib/ports/bindings.js';
import { getSwitchboardClient, switchboardBaseUrl } from '../../../lib/switchboard-client.js';
import { syncOwnerConfigToSwitchboard } from '../../../lib/switchboard-sync.js';

/**
 * User-facing call-forwarding routes mounted at `/api/v1/users/me/call-forwarding`.
 * Backed by the shared Switchboard service (`lookupPhone`, `provisionNumber`,
 * `releaseNumber`, `placeCall`) and Vox Pop's `connector_configs` store.
 */

const CONNECTOR_TYPE = 'telephony';
const MAX_VERIFICATION_ATTEMPTS = 5;

const SetupBodySchema = z.object({
    phoneNumber: z
        .string()
        .regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number')
        .openapi({ example: '+15551234567' }),
    numberKind: NumberKindSchema,
});

const CarrierInfoResponseSchema = z.object({
    id: z.string(),
    name: z.string(),
    conditionalCodes: z.array(z.object({ label: z.string(), code: z.string() })),
    unconditionalCode: z.string(),
    deactivateCode: z.string(),
    notes: z.string().optional(),
});

const InstructionsResponseSchema = z.object({
    carrier: CarrierInfoResponseSchema.nullable(),
    steps: z.array(z.string()),
    isKnownCarrier: z.boolean(),
});

const SetupResponseSchema = z.object({
    config: CallForwardingConfigSchema,
    instructions: InstructionsResponseSchema,
});

const VerifyResponseSchema = z.object({
    status: z.literal('verifying'),
    message: z.string(),
});

function dedicatedNumbersEnabled(): boolean {
    return process.env.TELEPHONY_DEDICATED_NUMBERS_ENABLED === 'true';
}

function sharedForwardingNumber(): string {
    return (
        process.env.TELEPHONY_SHARED_NUMBER?.trim() ||
        process.env.TWILIO_PHONE_NUMBER?.trim() ||
        ''
    );
}

function toCallForwardingConfig(rec: ConnectorConfigRecord): CallForwardingConfig {
    const s = (rec.settings ?? {}) as Record<string, unknown>;
    const d = (rec.status?.data ?? {}) as Record<string, unknown>;
    const rawLast = d.lastVerificationAt;
    const lastVerificationAt =
        rawLast instanceof Date
            ? rawLast
            : typeof rawLast === 'string' && !Number.isNaN(new Date(rawLast).getTime())
              ? new Date(rawLast)
              : undefined;
    return {
        phoneNumber: s.phoneNumber as string,
        lineType: (s.lineType as string | null) ?? null,
        carrier: (s.carrier as string | null) ?? null,
        numberKind: NumberKindSchema.catch('shared').parse(s.numberKind),
        voxpopNumber: s.voxpopNumber as string,
        twilioNumberSid: (s.twilioNumberSid as string | null) ?? null,
        verificationStatus:
            (d.verificationStatus as CallForwardingConfig['verificationStatus']) ?? 'pending',
        verificationAttempts: (d.verificationAttempts as number) ?? 0,
        lastVerificationAt,
        failureReason: (d.failureReason as string | null) ?? null,
        enabled: rec.enabled,
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
    };
}

async function reportVerificationStatus(
    uid: string,
    status: 'pending' | 'verifying' | 'verified' | 'failed',
    failureReason?: string,
    attempts?: number,
): Promise<void> {
    const state = status === 'verified' ? 'active' : status === 'failed' ? 'error' : 'pending';
    const data: Record<string, unknown> = {
        verificationStatus: status,
        lastVerificationAt: new Date().toISOString(),
    };
    if (attempts !== undefined) data.verificationAttempts = attempts;
    if (status === 'verified') data.failureReason = null;
    if (status === 'failed' && failureReason) data.failureReason = failureReason;

    await connectorConfigService.reportStatus(
        uid,
        CONNECTOR_TYPE,
        { state, data },
        status === 'verified' ? { enabled: true } : undefined,
    );
}

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const getConfigRoute = createAppRoute({
    method: 'get',
    path: '/',
    tags: ['Voicemail'],
    operationId: 'getCallForwardingConfig',
    summary: "Get the viewer's call-forwarding config",
    description: 'Returns the active call-forwarding configuration, or 404 when unset.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(CallForwardingConfigSchema, 'The forwarding config'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('No forwarding configured'),
    },
});

app.openapi(getConfigRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const rec = await connectorConfigService.getConfig(uid, CONNECTOR_TYPE);
    if (!rec) {
        return c.json(errorEnvelope(c, 'No forwarding configured'), 404);
    }
    return c.json({ success: true as const, data: toCallForwardingConfig(rec) }, 200);
});

const getInstructionsRoute = createAppRoute({
    method: 'get',
    path: '/instructions',
    tags: ['Voicemail'],
    operationId: 'getCallForwardingInstructions',
    summary: 'Get carrier dial-code forwarding instructions',
    description: 'Re-derives carrier-specific call-forwarding steps from the saved config.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    responses: {
        200: jsonResponse(InstructionsResponseSchema, 'Carrier forwarding instructions'),
        401: errorResponse('Not authenticated'),
        404: errorResponse('No forwarding configured'),
    },
});

app.openapi(getInstructionsRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const rec = await connectorConfigService.getConfig(uid, CONNECTOR_TYPE);
    if (!rec) {
        return c.json(errorEnvelope(c, 'No forwarding configured'), 404);
    }
    const config = toCallForwardingConfig(rec);
    return c.json(
        {
            success: true as const,
            data: getForwardingInstructions(config.carrier, config.voxpopNumber, 'VoxPop'),
        },
        200,
    );
});

const setupRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Voicemail'],
    operationId: 'setupCallForwarding',
    summary: 'Set up call forwarding',
    description:
        'Looks up the line type via Switchboard, provisions a dedicated number if requested (Creator Pro), ' +
        'persists routing settings, and returns carrier forwarding instructions.',
    middleware: [
        requireAuth(),
        requireCreatorPro('telephony.call-forwarding'),
        rateLimit(RATE_LIMITS.write),
    ] as const,
    request: {
        body: {
            content: { 'application/json': { schema: SetupBodySchema } },
        },
    },
    responses: {
        200: jsonResponse(SetupResponseSchema, 'Forwarding configured'),
        400: errorResponse('Invalid phone number or unsupported country'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Creator Pro required'),
        409: errorResponse('Forwarding already configured'),
        503: errorResponse('Telephony service or dedicated numbers unavailable'),
    },
});

app.openapi(setupRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { phoneNumber, numberKind } = c.req.valid('json');

    if (!isAllowedDestination(phoneNumber, process.env.TELEPHONY_ALLOWED_CALLING_CODES)) {
        return c.json(
            errorEnvelope(c, 'That phone number is in a country Vox Pop does not currently support'),
            400,
        );
    }

    if (numberKind === 'dedicated' && !dedicatedNumbersEnabled()) {
        return c.json(
            errorEnvelope(
                c,
                'Dedicated numbers are temporarily unavailable while the flow is in testing. Use the shared number for now.',
            ),
            503,
        );
    }

    const existing = await connectorConfigService.getConfig(uid, CONNECTOR_TYPE);
    if (existing) {
        return c.json(
            errorEnvelope(c, 'Forwarding already configured. Delete existing config first.'),
            409,
        );
    }

    const switchboard = getSwitchboardClient();
    if (!switchboard) {
        return c.json(errorEnvelope(c, 'Telephony service is not configured'), 503);
    }

    const profile = await loadUserProfile(uid);
    const ownerDid = profile?.bluesky?.did;

    const lineInfo = await switchboard.lookupPhone({ phone: phoneNumber });

    let voxpopNumber: string;
    let twilioNumberSid: string | null = null;

    if (numberKind === 'dedicated') {
        if (!ownerDid) {
            return c.json(
                errorEnvelope(c, 'A linked Bluesky DID is required for a dedicated number'),
                400,
            );
        }
        const provisioned = await switchboard.provisionNumber({
            ownerDid,
            ownerUid: uid,
            country: 'US',
        });
        voxpopNumber = provisioned.phoneNumber;
        twilioNumberSid = provisioned.sid;
    } else {
        voxpopNumber = sharedForwardingNumber();
        if (!voxpopNumber) {
            return c.json(errorEnvelope(c, 'Shared forwarding number is not configured'), 503);
        }
    }

    let saved: ConnectorConfigRecord;
    try {
        saved = await connectorConfigService.writeRoutingSettings(uid, CONNECTOR_TYPE, {
            phoneNumber,
            lineType: lineInfo.lineType,
            carrier: lineInfo.carrier,
            numberKind,
            voxpopNumber,
            twilioNumberSid,
        });
    } catch (err) {
        if (twilioNumberSid && ownerDid) {
            await switchboard
                .releaseNumber({ sid: twilioNumberSid, ownerDid, ownerUid: uid })
                .catch((releaseErr) => {
                    logger.error(
                        { err: releaseErr, uid, twilioNumberSid },
                        '[call-forwarding] failed to release provisioned number after routing persist error',
                    );
                });
        }
        throw err;
    }

    await syncOwnerConfigToSwitchboard(c, uid);
    const instructions = getForwardingInstructions(lineInfo.carrier, voxpopNumber, 'VoxPop');
    return c.json({ success: true as const, data: { config: toCallForwardingConfig(saved), instructions } }, 200);
});

const deleteRoute = createAppRoute({
    method: 'delete',
    path: '/',
    tags: ['Voicemail'],
    operationId: 'deleteCallForwarding',
    summary: 'Remove call forwarding',
    description: 'Releases any dedicated number via Switchboard and deletes the forwarding config.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    responses: {
        204: { description: 'Call forwarding removed' },
        401: errorResponse('Not authenticated'),
        503: errorResponse('Telephony service unavailable'),
    },
});

app.openapi(deleteRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const rec = await connectorConfigService.getConfig(uid, CONNECTOR_TYPE);
    if (!rec) return c.body(null, 204);

    const config = toCallForwardingConfig(rec);
    if (config.numberKind === 'dedicated' && config.twilioNumberSid) {
        const switchboard = getSwitchboardClient();
        if (!switchboard) {
            return c.json(errorEnvelope(c, 'Telephony service is not configured'), 503);
        }
        const profile = await loadUserProfile(uid);
        const ownerDid = profile?.bluesky?.did;
        if (ownerDid) {
            await switchboard.releaseNumber({
                sid: config.twilioNumberSid,
                ownerDid,
                ownerUid: uid,
            });
        }
    }

    await connectorConfigService.deleteConfig(uid, CONNECTOR_TYPE);
    await syncOwnerConfigToSwitchboard(c, uid);
    return c.body(null, 204);
});

const verifyRoute = createAppRoute({
    method: 'post',
    path: '/verify',
    tags: ['Voicemail'],
    operationId: 'verifyCallForwarding',
    summary: 'Initiate call-forwarding verification test call',
    description: 'Places an outbound verification call via Switchboard to confirm forwarding works.',
    middleware: [
        requireAuth(),
        requireCreatorPro('telephony.call-forwarding'),
        rateLimit(RATE_LIMITS.write),
    ] as const,
    responses: {
        200: jsonResponse(VerifyResponseSchema, 'Verification call placed'),
        400: errorResponse('Unsupported country or missing Bluesky DID'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Creator Pro required'),
        404: errorResponse('No forwarding configured'),
        409: errorResponse('Already verified'),
        429: errorResponse('Maximum verification attempts reached'),
        502: errorResponse('Failed to place test call'),
        503: errorResponse('Telephony service unavailable'),
    },
});

app.openapi(verifyRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const rec = await connectorConfigService.getConfig(uid, CONNECTOR_TYPE);
    if (!rec) {
        return c.json(errorEnvelope(c, 'No forwarding configured'), 404);
    }

    const config = toCallForwardingConfig(rec);
    if (config.verificationStatus === 'verified') {
        return c.json(errorEnvelope(c, 'Already verified'), 409);
    }

    if (config.verificationAttempts >= MAX_VERIFICATION_ATTEMPTS) {
        return c.json(
            errorEnvelope(c, 'Maximum verification attempts reached. Please delete and re-setup.'),
            429,
        );
    }

    if (!isAllowedDestination(config.phoneNumber, process.env.TELEPHONY_ALLOWED_CALLING_CODES)) {
        logger.warn(
            { uid, phoneNumber: maskPhoneNumber(config.phoneNumber) },
            '[call-forwarding] refusing a verification call outside allowed calling codes',
        );
        return c.json(
            errorEnvelope(c, 'That phone number is in a country Vox Pop does not currently support.'),
            400,
        );
    }

    const switchboard = getSwitchboardClient();
    if (!switchboard) {
        return c.json(errorEnvelope(c, 'Telephony service is not configured'), 503);
    }

    const profile = await loadUserProfile(uid);
    const ownerDid = profile?.bluesky?.did;
    if (!ownerDid) {
        return c.json(
            errorEnvelope(c, 'A linked Bluesky DID is required to verify call forwarding.'),
            400,
        );
    }

    // Ensure Switchboard has the latest forwardedPhoneHash & verificationUrl callback.
    await syncOwnerConfigToSwitchboard(c, uid);

    const callbackUrl = `${switchboardBaseUrl()}/webhooks/twilio/verify-callback?ownerDid=${encodeURIComponent(ownerDid)}`;
    const nextAttempts = (config.verificationAttempts ?? 0) + 1;
    await reportVerificationStatus(uid, 'verifying', undefined, nextAttempts);

    try {
        await switchboard.placeCall({
            to: config.phoneNumber,
            from: config.voxpopNumber,
            callbackUrl,
        });
    } catch (err) {
        logger.error(
            { err, uid, to: maskPhoneNumber(config.phoneNumber) },
            '[call-forwarding] Switchboard placeCall failed',
        );
        await reportVerificationStatus(uid, 'failed', 'Failed to place test call');
        return c.json(
            errorEnvelope(c, 'Failed to place test call. Check telephony configuration.'),
            502,
        );
    }

    return c.json(
        {
            success: true as const,
            data: {
                status: 'verifying' as const,
                message: 'Calling your phone now. Let it ring and forward to VoxPop.',
            },
        },
        200,
    );
});

export { app as callForwardingRoute };
