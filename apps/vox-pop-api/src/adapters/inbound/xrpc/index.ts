import { Hono } from 'hono';
import { VOXPOP_XRPC_NSID } from 'shared/nsid';
import {
    GetVoicemailRoutingInputSchema,
    ResolveOffProtocolIdentityInputSchema,
} from 'shared/types/off-protocol-identity';
import {
    requireXrpcServiceAuth,
    type XrpcServiceAuthOptions,
} from '../../../middleware/xrpc-service-auth.js';
import { findUserByDid, screeningService } from '../../../lib/ports/bindings.js';
import {
    evaluateCallScreening,
    resolveOffProtocolIdentity,
} from '../../../lib/off-protocol-identity.js';
import { resolveVoicemailTargets } from '../../../lib/voicemail-routing-targets.js';
import { logger } from '../../../lib/logger.js';

/**
 * Stage 1 XRPC boundary for Job 2 (`off-protocol-identity`) and
 * voicemail/call-screening routing (`docs/decisions/off-protocol-identity.md`).
 *
 * Plain `Hono` (never `OpenAPIHono`) so nothing leaks into `/openapi.json` or
 * `openapi.public.json`. Secured with ATProto inter-service JWT auth via
 * `@phonicfactory/atproto-cf-auth/service-auth`. Responses follow standard XRPC
 * JSON shapes directly (not wrapped in `{ success, data }`).
 */
export function createXrpcRouter(opts?: { auth?: XrpcServiceAuthOptions }): Hono {
    const router = new Hono();

    router.onError((err, c) => {
        const requestId = c.get('requestId') ?? 'unknown';
        logger.error(
            {
                requestId,
                method: c.req.method,
                path: c.req.path,
                error: err.message,
                stack: err.stack,
            },
            '[xrpc] unhandled error',
        );
        return c.json({ error: 'InternalServerError', message: 'Internal Server Error' }, 500);
    });

    router.use('/*', requireXrpcServiceAuth(opts?.auth));

    router.post(`/${VOXPOP_XRPC_NSID.ResolveOffProtocolIdentity}`, async (c) => {
        let body: unknown;
        try {
            body = await c.req.json();
        } catch {
            return c.json({ error: 'InvalidRequest', message: 'Invalid JSON body' }, 400);
        }

        const parsed = ResolveOffProtocolIdentityInputSchema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: 'InvalidRequest', message: 'Invalid request body' }, 400);
        }

        const caller = c.get('xrpcCaller');
        if (parsed.data.createUnverified === true && caller.role !== 'provision') {
            return c.json(
                {
                    error: 'Forbidden',
                    message: 'Caller is not permitted to create unverified identity rows',
                },
                403,
            );
        }

        const resolution = await resolveOffProtocolIdentity({
            ...parsed.data,
            // External XRPC defaults to read-only (no orphan unverified row creation).
            createUnverified: parsed.data.createUnverified ?? false,
        });
        return c.json(resolution, 200);
    });

    router.post(`/${VOXPOP_XRPC_NSID.GetVoicemailRouting}`, async (c) => {
        let body: unknown;
        try {
            body = await c.req.json();
        } catch {
            return c.json({ error: 'InvalidRequest', message: 'Invalid JSON body' }, 400);
        }

        const parsed = GetVoicemailRoutingInputSchema.safeParse(body);
        if (!parsed.success) {
            return c.json({ error: 'InvalidRequest', message: 'Invalid request body' }, 400);
        }

        const { did, callerPhone, stirVerstat, forwarded } = parsed.data;
        let uid: string;
        if (did) {
            const resolvedUid = await findUserByDid(did);
            if (!resolvedUid) {
                return c.json({ error: 'NotFound', message: 'No account linked to that DID' }, 404);
            }
            uid = resolvedUid;
        } else {
            uid = parsed.data.uid!;
        }

        if (callerPhone !== undefined) {
            const [targets, activeRules] = await Promise.all([
                resolveVoicemailTargets(c, uid),
                screeningService.getActiveRules(uid),
            ]);
            const screening = await evaluateCallScreening({
                callerPhoneNumber: callerPhone,
                stirVerstat,
                forwarded,
                activeRules,
            });
            return c.json({ ...targets, screening }, 200);
        }

        const targets = await resolveVoicemailTargets(c, uid);
        return c.json(targets, 200);
    });

    return router;
}

export const xrpcRoute = createXrpcRouter();
