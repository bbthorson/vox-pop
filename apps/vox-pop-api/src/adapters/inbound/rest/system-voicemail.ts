import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { newestPrompt } from '../../../lib/newest-prompt.js';
import { getPostById } from '../../../lib/antiphony-remote-posts.js';
import { postIdFromUri, type AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import {
    getOrgPromptOwnerships,
    getVoicemailRouting,
    organizationService,
    screeningService,
} from '../../../lib/ports/bindings.js';
import { evaluateCallScreening } from '../../../lib/off-protocol-identity.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { logger } from '../../../lib/logger.js';

/**
 * `GET /api/v1/system/voicemail/routing?uid=<uid>` and
 * `POST /api/v1/system/voicemail/routing` — everything an inbound channel needs
 * to answer a call, in one request (Stream 4 F7 C + Bridge 3 screening).
 *
 *   { default: Target | null, options: [{ extension, ...Target }], screening?: ScreeningDecision }
 *   Target = { postId, title, audioUrl?, orgName? }
 *
 * `POST /routing` keeps caller phone PII out of URL query strings and evaluates
 * the user's active screening rules against STIR/SHAKEN attestation, forwarding
 * status, and binding freshness (`docs/decisions/off-protocol-identity.md`).
 */

/**
 * One prompt a caller can reach. Built here from an Antiphony post rather than
 * parsed from the wire, so it's a plain type — the Zod validation that matters
 * on this path is on the *inbound* post, which the Antiphony client already owns.
 */
interface VoicemailTarget {
    postId: string;
    title: string;
    /** Signed, anonymously-playable Antiphony URL. Absent when the prompt has no audio. */
    audioUrl?: string;
    /** Present when this prompt belongs to an organization, so the IVR can disclose team access. */
    orgName?: string;
}

const app = new Hono();

/**
 * Antiphony's post → the channel-facing target shape. `title` falls back to the
 * post's text: the lexicon's `title` is optional, but a caller has to hear
 * *something* to identify the prompt they're answering.
 */
function toTarget(post: AntiphonyPostView, orgName?: string): VoicemailTarget {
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

async function resolveVoicemailTargets(
    c: Context,
    uid: string,
): Promise<{ default: VoicemailTarget | null; options: Array<{ extension: string } & VoicemailTarget> }> {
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
        .filter((o): o is { extension: string } & VoicemailTarget => o !== null);

    return { default: defaultTarget, options };
}

const PostRoutingBodySchema = z.object({
    uid: z.string().min(1).max(128),
    callerPhoneNumber: z.string().min(1).max(64).optional(),
    stirVerstat: z.string().optional(),
    forwarded: z.boolean().optional(),
});

// No IP-keyed rateLimit here: server-to-server calls from apps/telephony share
// one Worker egress IP.
app.get('/routing', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    const parsed = z.object({ uid: z.string().min(1).max(128) }).safeParse({ uid: c.req.query('uid') });
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Missing or invalid uid query param'), 400);
    }

    const targets = await resolveVoicemailTargets(c, parsed.data.uid);
    return c.json({ success: true as const, data: targets }, 200);
});

app.post('/routing', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = PostRoutingBodySchema.safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    const { uid, callerPhoneNumber, stirVerstat, forwarded } = parsed.data;
    const [targets, activeRules] = await Promise.all([
        resolveVoicemailTargets(c, uid),
        screeningService.getActiveRules(uid),
    ]);
    const screening = await evaluateCallScreening({
        callerPhoneNumber,
        stirVerstat,
        forwarded,
        activeRules,
    });

    return c.json({ success: true as const, data: { ...targets, screening } }, 200);
});

export { app as systemVoicemailRoute };
