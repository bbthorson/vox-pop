import { NextRequest } from 'next/server';
import { z } from 'zod';
import { AudioEmbedSchema } from 'shared/types/audio';
import { BlobRefSchema } from 'shared/types/blob';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import { resolveSystemAuthToken } from '@vox-pop/bff-client/system-auth-token';
import logger from '@vox-pop/bff-client/logger';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import {
    MAX_PDS_PROMPT_AUDIO_BYTES,
    PDS_PROMPT_SCOPE,
    hasGrantedScope,
} from '@/lib/atproto/pds-prompt-scope';
import { parseAtUri } from '@/lib/atproto/posting-scope';
import {
    apiBase,
    callPdsXrpc,
    hasKeptPdsPromptSession,
    requireViewerWithDid,
    type PdsXrpcError,
} from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

const NORMALIZE_TIMEOUT_MS = 30_000;
const REGISTER_TIMEOUT_MS = 15_000;
const COLLECTION = 'dev.antiphony.audio.post';

const AUTH_ERROR_NAMES = new Set([
    'InvalidToken',
    'ExpiredToken',
    'InsufficientScope',
    'invalid_token',
    'insufficient_scope',
]);

const PublishBodySchema = z.object({
    title: z.string().max(300).optional(),
    text: z.string().max(3000),
    embed: AudioEmbedSchema,
    processing: z.object({ denoise: z.boolean().optional() }).optional(),
    setAsGreeting: z.boolean().optional(),
    langs: z.array(z.string().min(2).max(32)).max(10).optional(),
    selfLabels: z.array(z.string().min(1).max(64)).max(10).optional(),
    // Explicit exclusion fields checked before Zod parsing completes so we return clear 400 errors.
    visibility: z.enum(['public', 'unlisted']).optional(),
    orgId: z.string().optional(),
    reply: z.unknown().optional(),
});

const UploadBlobResponseSchema = z.object({ blob: BlobRefSchema });

const CreateRecordResponseSchema = z.object({
    uri: z.string().min(1),
    cid: z.string().min(1),
});

const RegisterResponseEnvelopeSchema = z.object({
    success: z.literal(true),
    data: z.object({
        postId: z.string().min(1),
        uri: z.string().min(1),
        visibility: z.literal('public'),
        storage: z.literal('pds'),
    }),
});

const BffErrorEnvelopeSchema = z.object({
    error: z.object({ message: z.string() }).optional(),
});

function isPdsAuthError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as Partial<PdsXrpcError>;
    if (e.status === 401 || e.status === 403) return true;
    const code = typeof e.data?.error === 'string' ? e.data.error : '';
    return AUTH_ERROR_NAMES.has(code);
}

/**
 * POST /api/v1/atproto/pds-prompts
 *
 * Publishes a personal **public** prompt to the creator's own PDS:
 *   1. Rejects org, reply, and unlisted prompts (flat repo records are public).
 *   2. Normalizes audio to MP3 (`audio/mpeg`) via BFF `/system/audio/normalize-mp3`.
 *   3. Uploads the MP3 directly to the user's PDS (`com.atproto.repo.uploadBlob`),
 *      verifying the PDS sniffed an `audio/*` mimeType.
 *   4. Writes `dev.antiphony.audio.post` using the PDS-returned `BlobRef`.
 *   5. Registers `{ uri, cid }` with BFF `POST /api/v1/prompts/register-pds`,
 *      rolling back the PDS record via `deleteRecord` if registration fails.
 */
export async function POST(req: NextRequest) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.write);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);
    if (!viewer.did) {
        return jsonError('Link an AT Protocol account before publishing to your repository.', 400);
    }

    let rawBody: unknown;
    try {
        rawBody = await req.json();
    } catch {
        return jsonError('Invalid JSON body', 400);
    }
    const parsed = PublishBodySchema.safeParse(rawBody);
    if (!parsed.success) return jsonError('Invalid request body', 400);
    const body = parsed.data;

    if (body.orgId) {
        return jsonError('Organization prompts cannot be published to a personal AT Protocol repository.', 400);
    }
    if (body.reply !== undefined) {
        return jsonError('Replies cannot be published as personal PDS prompts.', 400);
    }
    if (body.visibility !== undefined && body.visibility !== 'public') {
        return jsonError('Only public personal prompts can be published to your AT Protocol repository.', 400);
    }

    const hasScope = await hasKeptPdsPromptSession(viewer.did);
    const origin = new URL(canonicalRequest(req).url).origin;
    const session = hasScope ? await getAtprotoAuth().restore(viewer.did, { origin }).catch(() => null) : null;
    const tokenScope = session
        ? await session
              .getTokenInfo(false)
              .then((t) => t.scope)
              .catch(() => undefined)
        : undefined;
    if (!session || (tokenScope !== undefined && !hasGrantedScope(tokenScope, PDS_PROMPT_SCOPE, viewer.did))) {
        return jsonError(
            'Connect AT Protocol prompt publishing in Account settings.',
            401,
            'PDS_PROMPTS_NOT_CONNECTED',
        );
    }

    const systemToken = resolveSystemAuthToken(['web']);
    if (!systemToken) {
        logger.error('[AT Proto] SYSTEM_AUTH_TOKEN_WEB missing for normalize-mp3');
        return jsonError('Audio normalization is not configured.', 503);
    }

    // Step 1: normalize uploaded audio to MP3 (`audio/mpeg`) via BFF.
    let mp3Bytes: Uint8Array;
    try {
        const normRes = await fetch(`${apiBase()}/api/v1/system/audio/normalize-mp3`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${systemToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                cid: body.embed.audio.ref.$link,
                mimeType: body.embed.audio.mimeType,
                actingActor: viewer.uid,
            }),
            signal: AbortSignal.timeout(NORMALIZE_TIMEOUT_MS),
        });
        if (!normRes.ok) {
            logger.warn(
                { status: normRes.status, did: viewer.did, cid: body.embed.audio.ref.$link },
                '[AT Proto] normalize-mp3 failed',
            );
            return jsonError(
                'Could not prepare audio for your AT Protocol repository.',
                normRes.status === 404 ? 404 : 502,
            );
        }
        mp3Bytes = new Uint8Array(await normRes.arrayBuffer());
    } catch (err) {
        logger.error({ err, did: viewer.did }, '[AT Proto] normalize-mp3 request threw');
        return jsonError('Could not prepare audio for your AT Protocol repository.', 502);
    }

    if (mp3Bytes.byteLength === 0 || mp3Bytes.byteLength > MAX_PDS_PROMPT_AUDIO_BYTES) {
        return jsonError('Normalized audio size is out of bounds.', 502);
    }

    // Step 2: upload MP3 to user's PDS and verify sniffed audio/* MIME type.
    let pdsBlob: z.infer<typeof BlobRefSchema>;
    let created: z.infer<typeof CreateRecordResponseSchema>;
    try {
        const uploadedRaw = await callPdsXrpc(session, 'com.atproto.repo.uploadBlob', {
            body: mp3Bytes,
            contentType: 'audio/mpeg',
        });
        const uploadedParsed = UploadBlobResponseSchema.safeParse(uploadedRaw);
        if (!uploadedParsed.success) {
            logger.error({ did: viewer.did }, '[AT Proto] PDS uploadBlob returned invalid blob ref');
            return jsonError('Your PDS returned an invalid audio blob reference.', 502);
        }
        if (!uploadedParsed.data.blob.mimeType.toLowerCase().startsWith('audio/')) {
            logger.error(
                { did: viewer.did, mimeType: uploadedParsed.data.blob.mimeType },
                '[AT Proto] PDS sniffed non-audio MIME type after MP3 normalization',
            );
            return jsonError('Your PDS rejected the audio MIME type.', 502);
        }
        pdsBlob = uploadedParsed.data.blob;

        // Step 3: write flat public dev.antiphony.audio.post record with PDS BlobRef.
        const record: Record<string, unknown> = {
            $type: COLLECTION,
            text: body.text,
            ...(body.title ? { title: body.title } : {}),
            embed: {
                $type: 'dev.antiphony.embed.audio',
                audio: pdsBlob,
                ...(body.embed.durationMs !== undefined ? { durationMs: body.embed.durationMs } : {}),
                ...(body.embed.alt !== undefined ? { alt: body.embed.alt } : {}),
                ...(body.embed.waveform !== undefined ? { waveform: body.embed.waveform } : {}),
            },
            ...(body.langs && body.langs.length > 0 ? { langs: body.langs } : {}),
            ...(body.selfLabels && body.selfLabels.length > 0
                ? {
                      labels: {
                          $type: 'com.atproto.label.defs#selfLabels',
                          values: body.selfLabels.map((val) => ({ val })),
                      },
                  }
                : {}),
            createdAt: new Date().toISOString(),
        };

        const createdRaw = await callPdsXrpc(session, 'com.atproto.repo.createRecord', {
            json: {
                repo: session.did,
                collection: COLLECTION,
                record,
            },
        });
        const createdParsed = CreateRecordResponseSchema.safeParse(createdRaw);
        if (!createdParsed.success) {
            logger.error({ did: viewer.did }, '[AT Proto] PDS createRecord returned invalid response');
            return jsonError('Your PDS returned an invalid record reference.', 502);
        }
        created = createdParsed.data;
    } catch (err) {
        if (isPdsAuthError(err)) {
            logger.info({ did: viewer.did }, '[AT Proto] PDS session expired or missing scope on write');
            return jsonError(
                'Your AT Protocol publishing session expired.',
                401,
                'PDS_PROMPTS_NOT_CONNECTED',
            );
        }
        logger.error({ err, did: viewer.did }, '[AT Proto] failed to write prompt to PDS');
        return jsonError('Could not publish to your AT Protocol repository.', 502);
    }

    // Step 4: register with BFF; roll back PDS record on failure.
    const idempotencyKey = req.headers.get('idempotency-key');
    const regHeaders: Record<string, string> = {
        Authorization: `Bearer ${viewer.accessToken}`,
        'Content-Type': 'application/json',
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    };

    try {
        const regRes = await fetch(`${apiBase()}/api/v1/prompts/register-pds`, {
            method: 'POST',
            headers: regHeaders,
            body: JSON.stringify({
                uri: created.uri,
                cid: created.cid,
                ...(body.processing ? { processing: body.processing } : {}),
                ...(body.setAsGreeting ? { setAsGreeting: true } : {}),
            }),
            signal: AbortSignal.timeout(REGISTER_TIMEOUT_MS),
        });
        const regJson: unknown = await regRes.json().catch(() => null);
        if (!regRes.ok) {
            const parsedUri = parseAtUri(created.uri);
            if (parsedUri) {
                await callPdsXrpc(session, 'com.atproto.repo.deleteRecord', {
                    json: {
                        repo: session.did,
                        collection: COLLECTION,
                        rkey: parsedUri.rkey,
                    },
                }).catch((rollbackErr: unknown) =>
                    logger.error(
                        { err: rollbackErr, did: viewer.did, uri: created.uri },
                        '[AT Proto] failed to roll back unregistered PDS prompt record',
                    ),
                );
            }
            const errParsed = BffErrorEnvelopeSchema.safeParse(regJson);
            const message = errParsed.success && errParsed.data.error?.message
                ? errParsed.data.error.message
                : 'Could not register prompt with Vox Pop.';
            return jsonError(message, regRes.status >= 400 && regRes.status < 600 ? regRes.status : 502);
        }

        const regParsed = RegisterResponseEnvelopeSchema.safeParse(regJson);
        if (!regParsed.success) {
            return jsonError('Invalid response from Vox Pop registration.', 502);
        }
        return jsonData({
            postId: regParsed.data.data.postId,
            uri: created.uri,
            visibility: 'public' as const,
            storage: 'pds' as const,
        });
    } catch (err) {
        const parsedUri = parseAtUri(created.uri);
        if (parsedUri) {
            await callPdsXrpc(session, 'com.atproto.repo.deleteRecord', {
                json: {
                    repo: session.did,
                    collection: COLLECTION,
                    rkey: parsedUri.rkey,
                },
            }).catch((rollbackErr: unknown) =>
                logger.error(
                    { err: rollbackErr, did: viewer.did, uri: created.uri },
                    '[AT Proto] failed to roll back unregistered PDS prompt record after throw',
                ),
            );
        }
        logger.error({ err, did: viewer.did, uri: created.uri }, '[AT Proto] register-pds request threw');
        return jsonError('Could not register prompt with Vox Pop.', 502);
    }
}
