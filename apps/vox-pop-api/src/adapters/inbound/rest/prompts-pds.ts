import { type OpenAPIHono, z } from '@hono/zod-openapi';
import { PROMPT_MAX_DURATION_MS } from 'shared/types/audio-limits';
import { requireAuth } from '../../../middleware/auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { getAccountRecord } from '../../../lib/account-repo.js';
import { registerRemotePost, unregisterRemotePost } from '../../../lib/antiphony-remote-posts.js';
import { isRemotePostAbsent } from '../../../lib/atmosphere-groups/queue.js';
import { enforceCollectedLength } from '../../../lib/collected-prompts.js';
import { denoiseClassForUser } from '../../../lib/denoise-class.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import {
    IdempotencyInProgressError,
    checkIdempotency,
    failIdempotency,
    saveIdempotencyResult,
} from '../../../lib/idempotency.js';
import { logger } from '../../../lib/logger.js';
import { errorResponse, jsonResponse } from '../../../lib/openapi-envelopes.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { parsePdsPromptUri } from '../../../lib/personal-pds-prompts.js';
import { checkPostId } from '../../../lib/post-id-check.js';
import {
    PostIdInUseError,
    deletePersonalPdsPrompts,
    deletePostAppState,
    getLinkedDid,
    getPersonalPdsPrompt,
    recordPersonalPdsPrompt,
    setDefaultPrompt,
} from '../../../lib/ports/bindings.js';
import { deleteReplySpace, ensureReplySpace } from '../../../lib/reply-space.js';

/**
 * Routes for registering and removing personal public prompts stored in the
 * creator's own AT Protocol PDS (`docs/decisions/pds-prompts.md`).
 *
 * Mounted on `/api/v1/prompts`:
 *   - `POST /register-pds` — register `at://{did}/dev.antiphony.audio.post/{rkey}`
 *     with Antiphony (`bytesFrom: 'fetch'`) and index it in `personal_pds_prompts`.
 *   - `DELETE /{postId}/pds` — unregister from Antiphony and clean up app state
 *     and the empty reply space after the creator deletes their PDS record.
 */

const RECORD_KEY_IN_USE = 'This record key is already in use';

const RegisterPdsBodySchema = z.object({
    uri: z.string().min(1).max(1024).openapi({
        description: 'Canonical AT URI of the public prompt record: `at://{did}/dev.antiphony.audio.post/{rkey}`.',
    }),
    cid: z.string().min(1).max(256).openapi({
        description: 'CID returned by `com.atproto.repo.createRecord` on the user’s PDS.',
    }),
    processing: z
        .object({
            denoise: z.boolean().optional(),
        })
        .optional(),
    source: z.literal('account').optional().openapi({
        description:
            'Set when another app wrote the record and the viewer chose to collect replies on it. Vox Pop reads the ' +
            'record from the account first, and refuses one that is a reply or over the length limit.',
    }),
    setAsGreeting: z.boolean().optional().openapi({
        description: 'When true, pins this prompt as the viewer’s default voicemail greeting.',
    }),
});

const RegisterPdsResponseSchema = z.object({
    postId: z.string(),
    uri: z.string(),
    visibility: z.literal('public'),
    storage: z.literal('pds'),
});

const registerPdsRoute = createAppRoute({
    method: 'post',
    path: '/register-pds',
    tags: ['Prompts'],
    operationId: 'registerPdsPrompt',
    summary: 'Register a personal public prompt written to the viewer’s PDS',
    description:
        'Registers a flat `dev.antiphony.audio.post` record living in the signed-in creator’s linked ' +
        'AT Protocol repository with Antiphony audio-service mode (`bytesFrom: "fetch"`), ensures its ' +
        'private reply space in Vox Pop, and indexes it in `personal_pds_prompts`. Supports `Idempotency-Key`.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        headers: z.object({
            'idempotency-key': z.string().optional().openapi({
                description: 'Optional idempotency key — repeated requests with the same key return the cached response.',
            }),
        }),
        body: {
            content: { 'application/json': { schema: RegisterPdsBodySchema } },
        },
    },
    responses: {
        200: jsonResponse(RegisterPdsResponseSchema, 'PDS prompt registered'),
        400: errorResponse('Malformed AT URI, a record key that is not a TID, a record that can\'t collect replies, or validation error'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('No linked AT Protocol DID, or URI authority does not match the viewer’s linked DID'),
        404: errorResponse('Antiphony could not find the record on the PDS'),
        409: errorResponse('Idempotency conflict, CID mismatch, the record was edited, or the record key is already in use'),
        429: errorResponse('Rate limit exceeded (10 per 15 min)'),
        500: errorResponse('Failed to index the registered prompt'),
        502: errorResponse('Antiphony upstream error, or the account could not be reached'),
        503: errorResponse('Antiphony client not configured, or the record could not be checked'),
    },
});

const unregisterPdsRoute = createAppRoute({
    method: 'delete',
    path: '/{postId}/pds',
    tags: ['Prompts'],
    operationId: 'unregisterPdsPrompt',
    summary: 'Unregister a personal PDS prompt and clean up its app state',
    description:
        'Removes the Antiphony remote-post registration, `personal_pds_prompts` index row, ' +
        'app state, and empty reply space for a personal PDS prompt owned by the viewer. ' +
        'Callers should delete the record from the user’s PDS first.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.write)] as const,
    request: {
        params: z.object({
            postId: z.string().openapi({ description: 'The PDS prompt post id (rkey)' }),
        }),
    },
    responses: {
        200: jsonResponse(z.object({ deleted: z.literal(true) }), 'PDS prompt unregistered'),
        401: errorResponse('Not authenticated'),
        403: errorResponse('Not your prompt'),
        404: errorResponse('PDS prompt not found'),
        502: errorResponse('Antiphony upstream error'),
    },
});

type Collectable =
    | { ok: true; audioCid: string }
    | { ok: false; status: 400 | 409 | 502; code: string; message: string };

/**
 * Read a record another app wrote, and say whether it can collect replies. Its
 * length here is only that app's claim; the webhook checks the real one once
 * Antiphony has measured the audio (`antiphony-webhook.ts`).
 */
async function readCollectable(uri: string, cid: string): Promise<Collectable> {
    const read = await getAccountRecord(uri);
    if (!read.ok) {
        logger.warn({ uri, reason: read.reason }, '[prompts/registerPdsPrompt] could not read the account');
        return { ok: false, status: 502, code: 'account_unreachable', message: "Couldn't reach your account" };
    }
    if (read.value.kind !== 'prompt') {
        return { ok: false, status: 400, code: 'prompt_not_collectable', message: 'This record is not a prompt' };
    }
    const { prompt } = read.value;
    if (prompt.cid !== cid) {
        return { ok: false, status: 409, code: 'record_changed', message: 'This prompt was edited. Check again.' };
    }
    if (prompt.blocked) {
        return {
            ok: false,
            status: 400,
            code: 'prompt_not_collectable',
            message: `Prompts can be up to ${PROMPT_MAX_DURATION_MS / 1000} seconds`,
        };
    }
    return { ok: true, audioCid: prompt.audioCid };
}

/** Register `POST /register-pds` BEFORE `GET /{postId}`. */
export function registerPromptPdsCreateRoute(app: OpenAPIHono): void {
    app.openapi(registerPdsRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const input = c.req.valid('json');

        const parsedUri = parsePdsPromptUri(input.uri);
        if (!parsedUri) {
            return c.json(
                errorEnvelope(c, 'Expected a public prompt URI: at://{did}/dev.antiphony.audio.post/{rkey}'),
                400,
            );
        }

        try {
            const idem = await checkIdempotency(c, uid);
            if (idem) {
                return c.json(idem.cached as object, 200);
            }
        } catch (err) {
            if (err instanceof IdempotencyInProgressError) {
                return c.json(errorEnvelope(c, err.message, { code: 'conflict' }), 409);
            }
            throw err;
        }

        const linkedDid = await getLinkedDid(uid);
        if (!linkedDid || linkedDid !== parsedUri.did) {
            await failIdempotency(c, uid);
            return c.json(
                errorEnvelope(c, 'URI authority must match your linked AT Protocol account'),
                403,
            );
        }

        const { rkey } = parsedUri;
        const check = await checkPostId(
            c,
            rkey,
            input.uri,
            (h) => h.source === 'personal_pds_prompts' && h.owner === uid && h.remoteUri === input.uri,
        );
        if (!check.ok) {
            await failIdempotency(c, uid);
            if (check.reason === 'invalid') {
                return c.json(errorEnvelope(c, 'The record key must be a TID'), 400);
            }
            if (check.reason === 'in-use') {
                return c.json(errorEnvelope(c, RECORD_KEY_IN_USE, { code: 'record_key_in_use' }), 409);
            }
            return c.json(
                errorEnvelope(c, 'Could not check the record. Try again.', { code: 'service_unavailable' }),
                503,
            );
        }

        let accountAudioCid: string | undefined;
        if (input.source === 'account') {
            const read = await readCollectable(input.uri, input.cid);
            if (!read.ok) {
                await failIdempotency(c, uid);
                return c.json(errorEnvelope(c, read.message, { code: read.code }), read.status);
            }
            accountAudioCid = read.audioCid;
        }

        const wantsDenoise = input.processing?.denoise === true;
        const denoiseClass = wantsDenoise ? await denoiseClassForUser(uid) : undefined;

        const registered = await registerRemotePost(
            c,
            {
                uri: input.uri,
                cid: input.cid,
                bytesFrom: 'fetch',
                processing: {
                    transcribe: true,
                    trim: true,
                    ...(denoiseClass ? { denoise: true, classes: { denoise: denoiseClass } } : {}),
                },
            },
            { idempotencyKey: c.req.header('idempotency-key') },
        );

        if (!registered.ok) {
            await failIdempotency(c, uid);
            const status = (registered.kind === 'invalid' ? 502 : registered.status || 502) as
                | 400
                | 401
                | 403
                | 404
                | 409
                | 429
                | 500
                | 502
                | 503;
            const message = registered.kind === 'xrpc' ? registered.message : 'Antiphony upstream error';
            return c.json(errorEnvelope(c, message), status);
        }

        const createdAtRaw = registered.data.record.createdAt;
        const createdAt = createdAtRaw instanceof Date ? createdAtRaw : new Date(createdAtRaw);

        try {
            await recordPersonalPdsPrompt({
                postId: rkey,
                authorUid: uid,
                authorDid: parsedUri.did,
                remoteUri: input.uri,
                remoteCid: input.cid,
                createdAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
                accountAudioCid,
            });
        } catch (err) {
            if (err instanceof PostIdInUseError) {
                // Another registration finished first. Take ours back, unless
                // the winner is the same record.
                if (!err.holders.some((h) => h.remoteUri === input.uri)) {
                    const undone = await unregisterRemotePost(c, input.uri);
                    if (!undone.ok && !isRemotePostAbsent(undone)) {
                        logger.warn(
                            { requestId: c.get('requestId'), uri: input.uri, status: undone.status },
                            '[prompts/registerPdsPrompt] could not unregister a refused record',
                        );
                    }
                }
                await failIdempotency(c, uid);
                return c.json(errorEnvelope(c, RECORD_KEY_IN_USE, { code: 'record_key_in_use' }), 409);
            }
            logger.error(
                { requestId: c.get('requestId'), postId: rkey, uri: input.uri, err },
                '[prompts/registerPdsPrompt] personal_pds_prompts index write failed',
            );
            await failIdempotency(c, uid);
            return c.json(
                errorEnvelope(c, `The prompt was registered (${rkey}) but could not be indexed`),
                500,
            );
        }

        // Antiphony may have measured this record already, if an earlier try
        // registered it. Otherwise the webhook checks when it has.
        const indexed = accountAudioCid === undefined ? null : await getPersonalPdsPrompt(rkey);
        if (indexed) await enforceCollectedLength(indexed, registered.data);

        // Non-fatal: the prompt already exists on the PDS and Antiphony, and
        // the reply path creates a missing reply space lazily.
        await ensureReplySpace(c, rkey);

        if (input.setAsGreeting) {
            try {
                await setDefaultPrompt(uid, rkey);
            } catch (err) {
                logger.warn(
                    { requestId: c.get('requestId'), postId: rkey, err },
                    '[prompts/registerPdsPrompt] could not pin default voicemail greeting',
                );
            }
        }

        const responseBody = {
            success: true as const,
            data: {
                postId: rkey,
                uri: input.uri,
                visibility: 'public' as const,
                storage: 'pds' as const,
            },
        };
        await saveIdempotencyResult(c, uid, responseBody);
        return c.json(responseBody, 200);
    });
}

/** Register `DELETE /{postId}/pds`. */
export function registerPromptPdsDeleteRoute(app: OpenAPIHono): void {
    app.openapi(unregisterPdsRoute, async (c) => {
        const uid = c.get('viewerUid')!;
        const { postId } = c.req.valid('param');

        const row = await getPersonalPdsPrompt(postId);
        if (!row) {
            return c.json(errorEnvelope(c, 'PDS prompt not found'), 404);
        }
        if (row.authorUid !== uid) {
            return c.json(errorEnvelope(c, 'You can only remove your own prompts'), 403);
        }

        const unregistered = await unregisterRemotePost(c, row.remoteUri);
        if (!unregistered.ok && !isRemotePostAbsent(unregistered)) {
            const message = unregistered.kind === 'xrpc' ? unregistered.message : 'Antiphony upstream error';
            return c.json(errorEnvelope(c, message), 502);
        }

        await deletePersonalPdsPrompts([postId]);
        await deletePostAppState([postId]);
        await deleteReplySpace(null, postId).catch((err: unknown) =>
            logger.warn(
                { requestId: c.get('requestId'), postId, err },
                '[prompts/unregisterPdsPrompt] reply space cleanup failed',
            ),
        );

        return c.json({ success: true as const, data: { deleted: true as const } }, 200);
    });
}
