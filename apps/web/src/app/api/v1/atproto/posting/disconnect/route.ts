import { NextRequest } from 'next/server';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { jsonData, jsonError } from '@vox-pop/bff-client/route-envelope';
import { verifyOrigin } from '@vox-pop/bff-client/security';
import { bffAuthStore, canonicalRequest, getAtprotoAuth } from '@/lib/atproto/auth';
import { scopeStorageKey } from '@/lib/atproto/pds-prompt-scope';
import { hasKeptPdsPromptSession, requireViewerWithDid } from '@/lib/atproto/posting-server';

export const dynamic = 'force-dynamic';

/**
 * POST /api/v1/atproto/posting/disconnect
 *
 * Revokes the stored Atmosphere posting OAuth session on the PDS (best effort)
 * and deletes both the session and its persisted scope. Sign-in is unaffected.
 */
export async function POST(req: NextRequest) {
    const csrfResult = verifyOrigin(req);
    if (csrfResult) return csrfResult;

    const rateLimitResult = await rateLimit(req, RATE_LIMITS.write);
    if (rateLimitResult) return rateLimitResult;

    const viewer = await requireViewerWithDid(req);
    if (!viewer) return jsonError('Not authenticated', 401);

    let hadPdsPrompts = false;
    if (viewer.did) {
        hadPdsPrompts = await hasKeptPdsPromptSession(viewer.did).catch(() => false);
        const origin = new URL(canonicalRequest(req).url).origin;
        const session = await getAtprotoAuth().restore(viewer.did, { origin }).catch(() => null);
        await session?.signOut().catch(() => undefined);
        await bffAuthStore().delete(`oauth:${viewer.did}`).catch(() => undefined);
        await bffAuthStore().delete(scopeStorageKey(viewer.did)).catch(() => undefined);
    }

    return jsonData({
        connected: false,
        ...(hadPdsPrompts ? { alsoDisconnected: 'pds_prompts' as const } : {}),
    });
}
