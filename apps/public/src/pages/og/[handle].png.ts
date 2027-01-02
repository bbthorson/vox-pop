import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import { rateLimit, RATE_LIMITS } from '@vox-pop/bff-client/rate-limit';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';
import { reportError } from 'shared/observability/report-error';
import { profileCard, fallbackCard } from '@/lib/og/cards';
import { HOUSE_LOOK, themeLook } from '@/lib/og/look';
import { assetFetcherFor, renderOrFallback } from '@/lib/og/render-card';
import { normalizeHandle } from '@/lib/og/handle';
import { inlineAvatar } from '@/lib/og/avatar';
import { isPlausibleHandle } from '@/lib/public-routes';

export const prerender = false;

/**
 * `GET /og/{handle}.png` — the profile card, referenced as `og:image` from
 * `/@{handle}`.
 *
 * Resolves the handle the same way the page does, so an org handle gets the
 * org's name and description rather than being treated as a missing user — the
 * deleted Next handler only knew about users.
 */
export const GET: APIRoute = async ({ params, url, request }) => {
    const rateLimitResult = await rateLimit(request, RATE_LIMITS.read);
    if (rateLimitResult) return rateLimitResult;

    const handle = normalizeHandle(params.handle);
    const fetchAsset = assetFetcherFor(url.origin, env);

    const { node, look } = await buildCard(handle, url.searchParams.get('theme')).catch((err) => {
        // A failed read costs the *specific* card, not the unfurl.
        reportError(err instanceof Error ? err : new Error(String(err)), {
            source: 'og-profile-card',
            path: url.pathname,
        });
        return FALLBACK;
    });

    return renderOrFallback(node, fetchAsset, url.origin, (err) => {
        reportError(err instanceof Error ? err : new Error(String(err)), {
            source: 'og-profile-render',
            path: url.pathname,
        });
    }, look.fonts);
};

const FALLBACK = { node: fallbackCard(), look: HOUSE_LOOK };

async function buildCard(handle: string, preview: string | null) {
    if (!isPlausibleHandle(handle)) return FALLBACK;

    const resolution = await serverProxy.feeds.getCachedHandleResolution(handle);
    if (!resolution) return FALLBACK;

    if (resolution.type === 'org') {
        const org = resolution.org.record;
        const node = profileCard({
            displayName: org.name,
            handle: org.slug,
            bio: org.description ?? null,
            initials: getInitials(org.name || org.slug),
            avatarDataUri: await inlineAvatar(org.avatarUrl ?? null),
        });
        return { node, look: HOUSE_LOOK };
    }

    const data = await serverProxy.feeds.getCachedUserProfileData(handle);
    const user = data?.profileUser;
    if (!user) return FALLBACK;

    const look = themeLook(resolution, preview);
    const node = profileCard({
        look,
        displayName: user.displayName || null,
        handle: user.handle || handle,
        bio: user.bio || null,
        initials: getInitials(user.displayName || user.handle || handle),
        avatarDataUri: await inlineAvatar(user.avatarUrl ?? null),
        promptCount:
            data?.allPromptsWithReplies?.filter((p) => p.record.status === 'live').length ?? 0,
    });
    return { node, look };
}
