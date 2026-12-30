import { Hono } from 'hono';
import { ResolveOffProtocolIdentityInputSchema } from 'shared/types/off-protocol-identity';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { resolveOffProtocolIdentity } from '../../../lib/off-protocol-identity.js';

/**
 * Job 2 HTTP boundary — Off-Protocol Identity Verification & Binding
 * (`docs/decisions/off-protocol-identity.md`).
 *
 * Plain `Hono` (never `OpenAPIHono`), authenticated by `requireSystemAuth()`,
 * intentionally without IP-based rate limiting because telephony calls share a
 * single Worker egress IP.
 *
 * Designed to graduate cleanly to an XRPC service
 * (`audio.voxpop.identity.resolveOffProtocol`) secured with
 * `@phonicfactory/atproto-cf-auth/service-auth` when a second consumer arrives.
 */
const app = new Hono();

app.post('/resolve', requireSystemAuth({ callers: ['telephony'] }), async (c) => {
    let body: unknown;
    try {
        body = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = ResolveOffProtocolIdentityInputSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    const resolution = await resolveOffProtocolIdentity(parsed.data);
    return c.json({ success: true as const, data: resolution }, 200);
});

export { app as systemIdentityRoute };
