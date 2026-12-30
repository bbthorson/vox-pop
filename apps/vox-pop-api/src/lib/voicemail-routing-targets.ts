import type { Context } from 'hono';
import type { VoicemailRoutingOption, VoicemailRoutingTarget } from 'shared/types/off-protocol-identity';
import { newestPrompt } from './newest-prompt.js';
import { getPostById } from './antiphony-remote-posts.js';
import { postIdFromUri, type AntiphonyPostView } from './antiphony-post-view.js';
import {
    getOrgPromptOwnerships,
    getVoicemailRouting,
    organizationService,
} from './ports/bindings.js';
import { logger } from './logger.js';

/**
 * Shared voicemail target resolution used by both internal
 * `/api/v1/system/voicemail/routing` and external
 * `/xrpc/audio.voxpop.voicemail.getRouting`.
 */

/**
 * Antiphony's post → the channel-facing target shape. `title` falls back to the
 * post's text: the lexicon's `title` is optional, but a caller has to hear
 * *something* to identify the prompt they're answering.
 */
function toTarget(post: AntiphonyPostView, orgName?: string): VoicemailRoutingTarget {
    return {
        postId: postIdFromUri(post.uri),
        title: post.record.title || post.record.text,
        audioUrl: post.embed?.url,
        ...(orgName ? { orgName } : {}),
    };
}

async function fetchPost(c: Context, postId: string, uid: string): Promise<AntiphonyPostView | null> {
    const res = await getPostById(c, postId, { actingActor: uid });
    return res.ok ? (res.data ?? null) : null;
}

export async function resolveVoicemailTargets(
    c: Context,
    uid: string,
): Promise<{ default: VoicemailRoutingTarget | null; options: VoicemailRoutingOption[] }> {
    const routing = await getVoicemailRouting(uid);
    const extensionEntries = Object.entries(routing.extensions);

    // One Antiphony read per addressable prompt, all in flight together — the
    // caller is on the phone, so this is latency we pay once, in parallel, not
    // a serial walk of the menu.
    const [configuredDefault, ...optionPosts] = await Promise.all([
        routing.defaultPromptId ? fetchPost(c, routing.defaultPromptId, uid) : Promise.resolve(null),
        ...extensionEntries.map(([, postId]) => fetchPost(c, postId, uid)),
    ]);

    let defaultPost = configuredDefault;

    if (!defaultPost) {
        if (routing.defaultPromptId) {
            // Configured, but gone. Don't strand the caller on a dead pointer —
            // fall through to the newest prompt, same as if it were never set.
            logger.warn(
                { uid, defaultPromptId: routing.defaultPromptId, requestId: c.get('requestId') },
                '[system-voicemail] configured default prompt no longer resolves; falling back to newest',
            );
        }
        defaultPost = await newestPrompt(c, uid);
    }

    const allPostIds = [
        ...(defaultPost ? [postIdFromUri(defaultPost.uri)] : []),
        ...optionPosts.filter((p): p is AntiphonyPostView => p !== null).map((p) => postIdFromUri(p.uri)),
    ];
    const orgOwnerships = allPostIds.length > 0 ? await getOrgPromptOwnerships(allPostIds) : new Map();
    const orgNames = new Map<string, string>();
    const uniqueOrgIds = [...new Set([...orgOwnerships.values()].map((o) => o.orgId))];
    await Promise.all(
        uniqueOrgIds.map(async (orgId) => {
            const org = await organizationService.getOrganization(orgId);
            if (org?.record.name) orgNames.set(orgId, org.record.name);
        }),
    );
    const orgNameFor = (post: AntiphonyPostView): string | undefined => {
        const ownership = orgOwnerships.get(postIdFromUri(post.uri));
        return ownership ? orgNames.get(ownership.orgId) : undefined;
    };

    const defaultTarget = defaultPost ? toTarget(defaultPost, orgNameFor(defaultPost)) : null;

    const options = extensionEntries
        .map(([extension], i) => {
            const post = optionPosts[i];
            return post ? { extension, ...toTarget(post, orgNameFor(post)) } : null;
        })
        .filter((o): o is VoicemailRoutingOption => o !== null);

    return { default: defaultTarget, options };
}
