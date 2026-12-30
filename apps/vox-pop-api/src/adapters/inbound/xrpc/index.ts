import { Hono } from 'hono';
import { z } from 'zod';
import { VOXPOP_XRPC_NSID } from 'shared/nsid';
import {
    GetVoicemailRoutingInputSchema,
    ReplyCallerProvenanceSchema,
    ResolveOffProtocolIdentityInputSchema,
    type StirAttestation,
} from 'shared/types/off-protocol-identity';
import { ANONYMOUS_REPLIER_UID } from 'shared/types/records';
import {
    requireXrpcServiceAuth,
    type XrpcServiceAuthOptions,
} from '../../../middleware/xrpc-service-auth.js';
import {
    connectorConfigService,
    findUserByDid,
    loadUserProfile,
    screeningService,
} from '../../../lib/ports/bindings.js';
import {
    evaluateCallScreening,
    resolveOffProtocolIdentity,
} from '../../../lib/off-protocol-identity.js';
import { resolveVoicemailTargets } from '../../../lib/voicemail-routing-targets.js';
import { createReplyOrchestrated } from '../../../lib/reply-creation.js';
import { uploadBlobToAntiphony } from '../../../lib/antiphony-client.js';
import { resolveReplyUploadTarget } from '../../../lib/reply-space.js';
import { AUDIO_TOO_LARGE_MESSAGE, MAX_AUDIO_SIZE, validateAudioFile } from '../../../lib/audio-validation.js';
import { readUploadForm } from '../../../lib/upload-form.js';
import { runAfterResponse } from '../../../lib/after-response.js';
import { getSwitchboardClient } from '../../../lib/switchboard-client.js';
import { upgradeReplyProvenanceToSmsVerified } from '../../outbound/postgres/reply-app-enrichment.js';
import { logger } from '../../../lib/logger.js';

/**
 * XRPC boundary for Job 2 (`off-protocol-identity`), voicemail/call-screening
 * routing, and Switchboard 0.2.0 inbound callbacks (`docs/decisions/off-protocol-identity.md`).
 *
 * Plain `Hono` (never `OpenAPIHono`) so nothing leaks into `/openapi.json` or
 * `openapi.public.json`. Secured with ATProto inter-service JWT auth via
 * `@phonicfactory/atproto-cf-auth/service-auth`. Responses follow standard XRPC
 * JSON shapes directly (not wrapped in `{ success, data }`).
 */

const IngestRecordingMetadataSchema = z.object({
    ownerDid: z.string().min(1),
    ownerUid: z.string().min(1).max(128).optional(),
    targetId: z.string().min(1).max(256),
    recordingSid: z.string().min(1).max(128).optional(),
    phoneHash: z.string().min(1).max(128).optional(),
    maskedPhone: z.string().max(64).optional(),
    provenance: ReplyCallerProvenanceSchema,
    callerE164: z.string().min(1).max(32).optional(),
});

const ForwardingVerificationBodySchema = z.object({
    ownerDid: z.string().min(1),
    ownerUid: z.string().min(1).max(128).optional(),
    verified: z.boolean(),
    failureReason: z.string().max(500).optional(),
});

const CallerSmsConfirmBodySchema = z.object({
    uid: z.string().min(1).max(128),
    promptPostId: z.string().min(1).max(256),
    replyPostId: z.string().min(1).max(256).optional(),
    verifiedAt: z.string().min(1),
});

function stirVerstatFromAttestation(att?: StirAttestation): string | undefined {
    switch (att) {
        case 'passed_a':
            return 'TN-Validation-Passed-A';
        case 'passed_b':
            return 'TN-Validation-Passed-B';
        case 'passed_c':
            return 'TN-Validation-Passed-C';
        case 'failed':
            return 'TN-Validation-Failed';
        default:
            return undefined;
    }
}

export function createXrpcRouter(opts?: { auth?: XrpcServiceAuthOptions }): Hono {
    const router = new Hono();

    router.onError((err, c) => {
        const requestId = c.get('requestId') ?? 'unknown';
        logger.error(
            {
                requestId,
                method: c.req.method,
                path: c.req.path,
                error: err.message,
                stack: err.stack,
            },
            '[xrpc] unhandled error',
        );
        return c.json({ error: 'InternalServerError', message: 'Internal Server Error' }, 500);
    });

    router.use('/*', requireXrpcServiceAuth(opts?.auth));

    router.post(`/${VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity}`, async (c) => {
        let body: unknown;
        try {
            body = await c.req.json();
        } catch {
            return c.json({ error: 'InvalidRequest', message: 'Invalid JSON body' }, 400);
        }

        const parsed = ResolveOffProtocolIdentityInputSchema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: 'InvalidRequest', message: 'Invalid request body' }, 400);
        }

        const caller = c.get('xrpcCaller');
        if (parsed.data.createUnverified === true && caller.role !== 'provision') {
            return c.json(
                {
                    error: 'Forbidden',
                    message: 'Caller is not permitted to create unverified identity rows',
                },
                403,
            );
        }

        const resolution = await resolveOffProtocolIdentity({
            ...parsed.data,
            // External XRPC defaults to read-only (no orphan unverified row creation).
            createUnverified: parsed.data.createUnverified ?? false,
        });
        return c.json(resolution, 200);
    });

    router.post(`/${VOXPOP_XRPC_NSID.GetVoicemailRouting}`, async (c) => {
        let body: unknown;
        try {
            body = await c.req.json();
        } catch {
            return c.json({ error: 'InvalidRequest', message: 'Invalid JSON body' }, 400);
        }

        const parsed = GetVoicemailRoutingInputSchema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: 'InvalidRequest', message: 'Invalid request body' }, 400);
        }

        const { did, callerPhone, stirVerstat, forwarded } = parsed.data;
        let uid: string;
        if (did) {
            const resolvedUid = await findUserByDid(did);
            if (!resolvedUid) {
                return c.json({ error: 'NotFound', message: 'No account linked to that DID' }, 404);
            }
            uid = resolvedUid;
        } else {
            uid = parsed.data.uid!;
        }

        if (callerPhone !== undefined) {
            const [targets, activeRules] = await Promise.all([
                resolveVoicemailTargets(c, uid),
                screeningService.getActiveRules(uid),
            ]);
            const screening = await evaluateCallScreening({
                callerPhoneNumber: callerPhone,
                stirVerstat,
                forwarded,
                activeRules,
            });
            return c.json({ ...targets, screening }, 200);
        }

        const targets = await resolveVoicemailTargets(c, uid);
        return c.json(targets, 200);
    });

    /**
     * Switchboard recording handoff: receives completed voicemail bytes +
     * caller provenance, resolves a local 28-char uid (keeping unclaimed posts
     * under Vox Pop's custody), uploads audio to Antiphony, and creates the reply.
     */
    router.post(`/${VOXPOP_XRPC_NSID.IngestTelephonyRecording}`, async (c) => {
        const received = await readUploadForm(c, MAX_AUDIO_SIZE);
        if (!received.ok) {
            const message =
                received.reason === 'too-large'
                    ? AUDIO_TOO_LARGE_MESSAGE
                    : 'Expected multipart/form-data';
            return c.json({ error: 'InvalidRequest', message }, 400);
        }

        const audio = received.form.get('audio');
        if (!audio || !(audio instanceof File)) {
            return c.json({ error: 'InvalidRequest', message: 'Missing "audio" file field' }, 400);
        }
        const validAudio = validateAudioFile(audio);
        if (!validAudio.ok) {
            return c.json({ error: 'InvalidRequest', message: validAudio.message }, 400);
        }

        const rawMeta = received.form.get('metadata');
        if (typeof rawMeta !== 'string') {
            return c.json({ error: 'InvalidRequest', message: 'Missing "metadata" JSON field' }, 400);
        }
        let metaJson: unknown;
        try {
            metaJson = JSON.parse(rawMeta);
        } catch {
            return c.json({ error: 'InvalidRequest', message: 'Invalid JSON in "metadata"' }, 400);
        }
        const parsedMeta = IngestRecordingMetadataSchema.safeParse(metaJson);
        if (!parsedMeta.success) {
            return c.json({ error: 'InvalidRequest', message: 'Invalid recording metadata' }, 400);
        }
        const metadata = parsedMeta.data;

        let authorUid = ANONYMOUS_REPLIER_UID;
        if (metadata.callerE164) {
            const resolution = await resolveOffProtocolIdentity({
                channel: 'phone',
                identifier: metadata.callerE164,
                evidence: {
                    stirVerstat: stirVerstatFromAttestation(metadata.provenance.stirAttestation),
                    forwarded: metadata.provenance.forwarded,
                },
                createUnverified: true,
            });
            authorUid = resolution.uid ?? ANONYMOUS_REPLIER_UID;
        }

        const uploadTarget = await resolveReplyUploadTarget(c, metadata.targetId, authorUid);
        if (!uploadTarget) {
            return c.json({ error: 'UpstreamUnavailable', message: 'Reply space unavailable' }, 502);
        }

        const uploaded = await uploadBlobToAntiphony(c, {
            file: audio,
            filename: audio.name || 'voicemail.mp3',
            actingActor: authorUid,
            contentType: validAudio.mimeType,
            ...(uploadTarget.kind === 'hosted' ? { space: uploadTarget.space } : {}),
            ...(uploadTarget.kind === 'remote' ? { remoteSpace: uploadTarget.remoteSpace } : {}),
        });
        if (!uploaded.ok || !uploaded.data) {
            return c.json({ error: 'UploadFailed', message: 'Audio upload failed' }, 502);
        }

        const idempotencyKey = metadata.recordingSid ?? c.req.header('idempotency-key');
        const created = await createReplyOrchestrated(c, {
            authorUid,
            parentPostId: metadata.targetId,
            text: '',
            embed: {
                $type: 'dev.antiphony.embed.audio',
                audio: uploaded.data.blob,
            },
            provenance: metadata.provenance,
            idempotencyKey,
        });
        if (!created.ok || !created.data) {
            return c.json({ error: 'ReplyCreateFailed', message: 'Failed to create reply' }, 502);
        }

        const replyPostId = created.data.postId;

        if (
            metadata.provenance.confidence === 'unverified' &&
            metadata.provenance.stirAttestation !== 'failed' &&
            metadata.callerE164 &&
            authorUid !== ANONYMOUS_REPLIER_UID
        ) {
            const switchboard = getSwitchboardClient();
            const callerE164 = metadata.callerE164;
            if (switchboard) {
                runAfterResponse(
                    c,
                    (async () => {
                        const ownerUid = metadata.ownerUid ?? (await findUserByDid(metadata.ownerDid));
                        const ownerProfile = ownerUid ? await loadUserProfile(ownerUid).catch(() => null) : null;
                        const creatorHandle = ownerProfile?.handle ?? undefined;

                        const issued = await switchboard.issueCallerVerification({
                            phone: callerE164,
                            unverifiedUid: authorUid,
                            promptPostId: metadata.targetId,
                            replyPostId,
                            ownerDid: metadata.ownerDid,
                            ...(creatorHandle ? { creatorHandle } : {}),
                            ...(metadata.provenance.stirAttestation
                                ? { stirVerstat: stirVerstatFromAttestation(metadata.provenance.stirAttestation) }
                                : {}),
                        });
                        if (issued.suppressed || !issued.token) return;

                        const label = creatorHandle ? `@${creatorHandle}` : 'a creator';
                        const link = `https://voxpop.audio/c/${issued.token}`;
                        await switchboard.sendSms({
                            to: callerE164,
                            body: `You left a message for ${label} on Vox Pop. Reply YES to confirm it was you, or tap: ${link} Reply STOP to opt out.`,
                        });
                    })().catch((err) => {
                        logger.warn(
                            { err, replyPostId, requestId: c.get('requestId') },
                            '[xrpc] post-call verification SMS failed',
                        );
                    }),
                );
            }
        }

        return c.json({ ok: true, postId: replyPostId }, 200);
    });

    /** Switchboard forwarding verification callback. */
    router.post(`/${VOXPOP_XRPC_NSID.HandleForwardingVerification}`, async (c) => {
        const body = await c.req.json().catch(() => null);
        const parsed = ForwardingVerificationBodySchema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: 'InvalidRequest', message: 'Invalid request body' }, 400);
        }

        const { ownerDid, ownerUid, verified, failureReason } = parsed.data;
        const uid = ownerUid ?? (await findUserByDid(ownerDid));
        if (!uid) {
            return c.json({ error: 'NotFound', message: 'No account linked to that DID' }, 404);
        }

        await connectorConfigService.reportStatus(
            uid,
            'telephony',
            {
                state: verified ? 'active' : 'error',
                data: {
                    verificationStatus: verified ? 'verified' : 'failed',
                    lastVerificationAt: new Date().toISOString(),
                    failureReason: verified ? null : (failureReason ?? 'Verification failed'),
                },
            },
            verified ? { enabled: true } : undefined,
        );

        return c.json({ ok: true }, 200);
    });

    /** Switchboard inbound SMS `YES` confirmation callback. */
    router.post(`/${VOXPOP_XRPC_NSID.HandleCallerSmsConfirm}`, async (c) => {
        const body = await c.req.json().catch(() => null);
        const parsed = CallerSmsConfirmBodySchema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: 'InvalidRequest', message: 'Invalid request body' }, 400);
        }

        if (parsed.data.replyPostId) {
            await upgradeReplyProvenanceToSmsVerified([parsed.data.replyPostId]);
        }
        return c.json({ ok: true }, 200);
    });

    return router;
}

export const xrpcRoute = createXrpcRouter();
