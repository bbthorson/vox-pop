import { OpenAPIHono, z } from '@hono/zod-openapi';
import { requireAuth } from '../../../middleware/auth.js';
import { rateLimit, RATE_LIMITS } from '../../../middleware/rate-limit.js';
import { createAppRoute } from '../../../lib/openapi-route.js';
import {
    envelopeValidationHook,
    errorResponse,
    jsonResponse,
} from '../../../lib/openapi-envelopes.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';
import { getSwitchboardClient } from '../../../lib/switchboard-client.js';

/**
 * Phone line-type lookup mounted at `/api/v1/users/me/phone-lookup`.
 * Accepts POST JSON `{ phone }` so plaintext phone numbers never appear in URL
 * query strings or access logs.
 */

const PhoneLookupBodySchema = z.object({
    phone: z
        .string()
        .trim()
        .min(1, 'Missing phone number')
        .max(20, 'Invalid phone number')
        .regex(/^\+[1-9]\d{6,14}$/, 'Must be a valid E.164 phone number')
        .openapi({ example: '+15551234567' }),
});

const PhoneLookupDataSchema = z.object({
    lineType: z.string().nullable(),
    carrier: z.string().nullable(),
    mobileCountryCode: z.string().nullable(),
    mobileNetworkCode: z.string().nullable(),
});

const app = new OpenAPIHono({ defaultHook: envelopeValidationHook });

const lookupRoute = createAppRoute({
    method: 'post',
    path: '/',
    tags: ['Voicemail'],
    operationId: 'lookupPhoneLineType',
    summary: 'Look up a phone number line type and carrier',
    description:
        'Calls Switchboard Lookup v2 via POST JSON body so phone numbers never appear in query strings.',
    middleware: [requireAuth(), rateLimit(RATE_LIMITS.read)] as const,
    request: {
        body: {
            content: { 'application/json': { schema: PhoneLookupBodySchema } },
        },
    },
    responses: {
        200: jsonResponse(PhoneLookupDataSchema, 'Line-type and carrier info'),
        400: errorResponse('Invalid phone number'),
        401: errorResponse('Not authenticated'),
        503: errorResponse('Telephony service unavailable'),
    },
});

app.openapi(lookupRoute, async (c) => {
    const { phone } = c.req.valid('json');
    const switchboard = getSwitchboardClient();
    if (!switchboard) {
        return c.json(errorEnvelope(c, 'Telephony service is not configured'), 503);
    }

    const result = await switchboard.lookupPhone({ phone });
    return c.json(
        {
            success: true as const,
            data: {
                lineType: result.lineType,
                carrier: result.carrier,
                mobileCountryCode: result.mobileCountryCode,
                mobileNetworkCode: result.mobileNetworkCode,
            },
        },
        200,
    );
});

export { app as phoneLookupRoute };
