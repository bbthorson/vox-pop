import { NextRequest } from 'next/server';
import { z } from 'zod';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import logger from '@vox-pop/bff-client/logger';
import { canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import { PDS_PROMPT_SCOPE } from '@/lib/atproto/pds-prompt-scope';
import { isSafeReturnPath } from '@/lib/atproto/posting-scope';
import { extraScopeWithExisting, requireViewerWithDid } from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

const BodySchema = z.object({
    returnTo: z.string().optional(),
});

/**
 * POST /api/v1/atproto/pds-prompts/connect
 *
 * Starts an opt-in OAuth consent flow asking for `PDS_PROMPT_SCOPE` (plus any
 * already-granted extra scope so Atmosphere posting stays connected).
 */
export async function POST(req: NextRequest) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.write);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);
    if (!viewer.did) {
        return jsonError('Link an AT Protocol account before connecting prompt publishing.', 400);
    }

    let rawBody: unknown = {};
    try {
        const text = await req.text();
        if (text) rawBody = JSON.parse(text);
    } catch {
        return jsonError('Invalid JSON body', 400);
    }
    const parsed = BodySchema.safeParse(rawBody);
    if (!parsed.success) return jsonError('Invalid request body', 400);

    const returnTo =
        parsed.data.returnTo && isSafeReturnPath(parsed.data.returnTo)
            ? parsed.data.returnTo
            : '/settings/account';

    const result = await getAtprotoAuth().authorize(canonicalRequest(req), {
        handle: viewer.handle || viewer.did,
        extraScope: await extraScopeWithExisting(viewer.did, PDS_PROMPT_SCOPE),
        context: {
            mode: 'connect-pds-prompts',
            did: viewer.did,
            returnTo,
        },
    });

    if (!result.ok) {
        logger.error(
            { err: result.cause, error: result.error, did: viewer.did },
            '[AT Proto] pds-prompts connect authorize failed',
        );
        return jsonError('Could not start AT Protocol prompt connection.', result.status);
    }

    const res = jsonData({ url: result.url });
    for (const cookie of result.cookies) res.headers.append('Set-Cookie', cookie);
    return res;
}
