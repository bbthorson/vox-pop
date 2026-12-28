import { NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import { bffAuthStore, canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import { scopeStorageKey } from '@/lib/atproto/pds-prompt-scope';
import { hasKeptPostingSession, requireViewerWithDid } from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/atproto/pds-prompts/disconnect
 *
 * Revokes the stored OAuth session on the PDS (best effort) and removes both
 * the session and its persisted scope. Reports `alsoDisconnected` if Atmosphere
 * posting shared this session.
 */
export async function POST(req: NextRequest) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.write);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);

    let hadPosting = false;
    if (viewer.did) {
        hadPosting = await hasKeptPostingSession(viewer.did).catch(() => false);
        const origin = new URL(canonicalRequest(req).url).origin;
        const session = await getAtprotoAuth().restore(viewer.did, { origin }).catch(() => null);
        await session?.signOut().catch(() => undefined);
        await bffAuthStore().delete(`oauth:${viewer.did}`).catch(() => undefined);
        await bffAuthStore().delete(scopeStorageKey(viewer.did)).catch(() => undefined);
    }

    return jsonData({
        connected: false,
        ...(hadPosting ? { alsoDisconnected: 'atmosphere_posting' as const } : {}),
    });
}
