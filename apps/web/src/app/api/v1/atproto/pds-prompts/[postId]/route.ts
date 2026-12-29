import { NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import logger from '@vox-pop/bff-client/logger';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import { PDS_PROMPT_SCOPE, hasGrantedScope } from '@/lib/atproto/pds-prompt-scope';
import { parseAtUri } from '@/lib/atproto/posting-scope';
import {
    apiBase,
    callPdsXrpc,
    fetchViewerPrompt,
    hasKeptPdsPromptSession,
    requireViewerWithDid,
    type PdsXrpcError,
} from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

const COLLECTION = 'dev.antiphony.audio.post';
const BFF_TIMEOUT_MS = 10_000;
const AUTH_ERROR_NAMES = new Set([
    'InvalidToken',
    'ExpiredToken',
    'InsufficientScope',
    'invalid_token',
    'insufficient_scope',
]);

type RouteContext = { params: Promise<{ postId: string }> };

function isPdsAuthError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as Partial<PdsXrpcError>;
    if (e.status === 401 || e.status === 403) return true;
    const code = typeof e.data?.error === 'string' ? e.data.error : '';
    return AUTH_ERROR_NAMES.has(code);
}

/**
 * DELETE /api/v1/atproto/pds-prompts/[postId]
 *
 * Deletes the public `dev.antiphony.audio.post` record from the creator's PDS
 * (tolerating already-deleted records) and unregisters it from the BFF.
 */
export async function DELETE(req: NextRequest, context: RouteContext) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.write);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);
    if (!viewer.did) return jsonError('Link an AT Protocol account first.', 400);

    const { postId } = await context.params;
    if (!postId) return jsonError('Missing postId', 400);

    const promptLookup = await fetchViewerPrompt(postId, viewer.accessToken);
    if (!promptLookup.ok) {
        return jsonError(
            promptLookup.status === 404 ? 'Prompt not found' : 'Could not verify prompt',
            promptLookup.status,
        );
    }
    const { prompt } = promptLookup;
    const isAuthor = prompt.viewer?.isAuthor === true || prompt.authorId === viewer.uid;
    if (!isAuthor) return jsonError('You can only delete your own prompts', 403);
    if (prompt.organization) {
        return jsonError('Organization prompts cannot be deleted from a personal account', 403);
    }

    const parsedUri = parseAtUri(prompt.uri);
    if (!parsedUri || parsedUri.repo !== viewer.did || parsedUri.collection !== COLLECTION || parsedUri.rkey !== postId) {
        return jsonError('This prompt is not stored in your AT Protocol repository.', 400);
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

    try {
        await callPdsXrpc(session, 'com.atproto.repo.deleteRecord', {
            json: {
                repo: session.did,
                collection: COLLECTION,
                rkey: postId,
            },
        });
    } catch (err) {
        if (isPdsAuthError(err)) {
            return jsonError(
                'Your AT Protocol publishing session expired.',
                401,
                'PDS_PROMPTS_NOT_CONNECTED',
            );
        }
        const status = (err as Partial<PdsXrpcError>)?.status;
        if (status !== 400 && status !== 404) {
            logger.error({ err, did: viewer.did, postId }, '[AT Proto] PDS deleteRecord failed');
            return jsonError('Could not delete the prompt from your AT Protocol repository.', 502);
        }
    }

    const delRes = await fetch(`${apiBase()}/api/v1/prompts/${encodeURIComponent(postId)}/pds`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${viewer.accessToken}` },
        signal: AbortSignal.timeout(BFF_TIMEOUT_MS),
    });
    if (!delRes.ok) {
        logger.error({ status: delRes.status, postId, did: viewer.did }, '[AT Proto] BFF unregister PDS prompt failed');
        return jsonError('Deleted from your repository, but could not remove it from Vox Pop.', 502);
    }

    return jsonData({ deleted: true as const });
}
