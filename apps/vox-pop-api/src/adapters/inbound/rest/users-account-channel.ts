import { OpenAPIHono, z } from '@hono/zod-openapi';
import { AccountChannelModeSchema, AccountPromptPageSchema } from 'shared/types/channels';
import { requireAuth } from '../../../middleware/auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { findAccountPrompts } from '../../../lib/account-channel.js';
import { getAccountAudio, MAX_CURSOR_LENGTH } from '../../../lib/account-repo.js';
import { MAX_AUDIO_SIZE } from '../../../lib/audio-validation.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';
import { envelopeValidationHook, errorResponse, jsonResponse } from '../../../lib/openapi-envelopes.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import { parsePdsPromptUri } from '../../../lib/personal-pds-prompts.js';
import {
    dismissAccountPrompt,
    getLinkedDid,
    restoreAccountPrompt,
    setAccountChannelMode,
} from '../../../lib/ports/bindings.js';
import { originalContentType } from '../../../lib/reply-download.js';

/**
 * `/api/v1/users/me/channels/account` — prompts the viewer published to their
 * own AT Protocol account from other apps (`specs/future/account-channel.md`).
 *
 * Collecting replies on one is `POST /api/v1/prompts/register-pds` with
 * `source: 'account'`; stopping is the ordinary archive.
 */

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const NO_ACCOUNT = { message: 'No linked AT Protocol account', code: 'no_linked_account' } as const;
const UNREACHABLE = { message: "Couldn't reach your account", code: 'account_unreachable' } as const;

const setModeRoute = createAppRoute({
    method: 'put',
    path: '/',
    tags: ['Users', 'Channels'],
    operationId: 'setAccountChannelMode',
    summary: "Turn looking for prompts in the viewer's own account on or off",
    description:
        'Off by default. `ask` lists public prompts other apps wrote to the account, and the viewer chooses each ' +
        'one. Turning it off stops looking; prompts already collecting replies carry on.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: {
        body: { content: { 'application/json': { schema: z.object({ mode: AccountChannelModeSchema }) } } },
    },
    responses: {
        200: jsonResponse(z.object({ mode: AccountChannelModeSchema }), 'The mode now set'),
        400: errorResponse('Invalid mode'),
        401: errorResponse('Not authenticated'),
        409: errorResponse('No linked AT Protocol account'),
    },
});

app.openapi(setModeRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { mode } = c.req.valid('json');
    if (mode !== 'off' && !(await getLinkedDid(uid))) {
        return c.json(errorEnvelope(c, NO_ACCOUNT.message, { code: NO_ACCOUNT.code }), 409);
    }
    await setAccountChannelMode(uid, mode);
    return c.json({ success: true as const, data: { mode } }, 200);
});

const listPromptsRoute = createAppRoute({
    method: 'get',
    path: '/prompts',
    tags: ['Users', 'Channels'],
    operationId: 'listAccountPrompts',
    summary: "List prompts in the viewer's own account that aren't collecting replies",
    description:
        'Newest first, without the ones already collected or dismissed, so a page can be short or empty and still ' +
        'have a `nextCursor`. The account is read at most every five minutes unless `refresh` is `true`. An ' +
        'account that cannot be read is a 502 `account_unreachable`, never an empty list.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: {
        query: z.object({
            cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
            refresh: z.enum(['true', 'false']).optional().openapi({ description: 'Read the account now' }),
        }),
    },
    responses: {
        200: jsonResponse(AccountPromptPageSchema, 'Prompts to decide on'),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
        409: errorResponse('The channel is off, or there is no linked AT Protocol account'),
        502: errorResponse('The account could not be reached'),
    },
});

app.openapi(listPromptsRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { cursor, refresh } = c.req.valid('query');
    const did = await getLinkedDid(uid);
    if (!did) return c.json(errorEnvelope(c, NO_ACCOUNT.message, { code: NO_ACCOUNT.code }), 409);

    const result = await findAccountPrompts(uid, did, { cursor, refresh: refresh === 'true' });
    if (!result.ok) {
        return result.reason === 'off'
            ? c.json(errorEnvelope(c, 'This channel is off', { code: 'channel_off' }), 409)
            : c.json(errorEnvelope(c, UNREACHABLE.message, { code: UNREACHABLE.code }), 502);
    }
    return c.json({ success: true as const, data: result.page }, 200);
});

const DismissalBodySchema = z.object({
    uri: z.string().min(1).max(1024).openapi({ description: "The prompt's AT URI, as the list returned it" }),
});

const dismissRoute = createAppRoute({
    method: 'post',
    path: '/dismissals',
    tags: ['Users', 'Channels'],
    operationId: 'dismissAccountPrompt',
    summary: 'Stop listing a prompt from the account',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: { body: { content: { 'application/json': { schema: DismissalBodySchema } } } },
    responses: {
        200: jsonResponse(z.object({ dismissed: z.literal(true) }), 'Dismissed'),
        400: errorResponse("Not a prompt in the viewer's linked account"),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(dismissRoute, async (c) => {
    const uid = c.get('viewerUid')!;
    const { uri } = c.req.valid('json');
    const at = parsePdsPromptUri(uri);
    if (!at || at.did !== (await getLinkedDid(uid))) {
        return c.json(errorEnvelope(c, 'Not a prompt in your linked account'), 400);
    }
    await dismissAccountPrompt(uid, uri);
    return c.json({ success: true as const, data: { dismissed: true as const } }, 200);
});

const restoreRoute = createAppRoute({
    method: 'delete',
    path: '/dismissals',
    tags: ['Users', 'Channels'],
    operationId: 'restoreAccountPrompt',
    summary: 'List a dismissed prompt again',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.burst)] as const,
    request: { query: DismissalBodySchema },
    responses: {
        200: jsonResponse(z.object({ dismissed: z.literal(false) }), 'Listed again'),
        400: errorResponse('Invalid query parameters'),
        401: errorResponse('Not authenticated'),
    },
});

app.openapi(restoreRoute, async (c) => {
    await restoreAccountPrompt(c.get('viewerUid')!, c.req.valid('query').uri);
    return c.json({ success: true as const, data: { dismissed: false as const } }, 200);
});

const audioRoute = createAppRoute({
    method: 'get',
    path: '/audio/{cid}',
    tags: ['Users', 'Channels'],
    operationId: 'getAccountPromptAudio',
    summary: "Play audio from the viewer's own account",
    description:
        'Streams a blob from the linked account, for listening before choosing. Served here because the web app ' +
        'allows media only from known origins, and an account can be on any host.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: { params: z.object({ cid: z.string().regex(/^[a-zA-Z0-9]{1,128}$/) }) },
    responses: {
        200: {
            description: 'The audio',
            content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
        },
        400: errorResponse('Invalid CID'),
        401: errorResponse('Not authenticated'),
        409: errorResponse('No linked AT Protocol account'),
        502: errorResponse('The account could not be reached'),
    },
});

app.openapi(audioRoute, async (c) => {
    const did = await getLinkedDid(c.get('viewerUid')!);
    if (!did) return c.json(errorEnvelope(c, NO_ACCOUNT.message, { code: NO_ACCOUNT.code }), 409);
    const audio = await getAccountAudio(did, c.req.valid('param').cid, MAX_AUDIO_SIZE);
    if (!audio.ok) {
        logger.warn({ did, reason: audio.reason }, '[account-channel] could not read audio');
        return c.json(errorEnvelope(c, UNREACHABLE.message, { code: UNREACHABLE.code }), 502);
    }
    // The type is the host's claim, so only audio and video types are repeated.
    c.header('Content-Type', originalContentType(audio.value.contentType ?? ''));
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    c.header('Cache-Control', 'private, no-store');
    return c.body(audio.value.body, 200);
});

export { app as usersAccountChannelRoute };
