import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { screeningService } from '../../../lib/ports/bindings.js';
import { evaluateCallScreening } from '../../../lib/off-protocol-identity.js';
import { resolveVoicemailTargets } from '../../../lib/voicemail-routing-targets.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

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

const app = new Hono();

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
