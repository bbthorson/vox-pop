import { Hono } from 'hono';
import { z } from 'zod';
import { requireSystemAuth } from '../../../middleware/system-auth.js';
import { normalizeAudioToMp3 } from '../../../lib/personal-pds-prompts.js';
import { errorEnvelope } from '../../../lib/error-envelope.js';

/**
 * `POST /api/v1/system/audio/normalize-mp3` — returns an uploaded audio blob
 * normalized to MP3 (`audio/mpeg`) for `apps/web` to upload to the creator's
 * AT Protocol PDS (`docs/decisions/pds-prompts.md`).
 *
 * System-auth only (`web` caller): `apps/web` holds the user's DPoP-bound PDS
 * OAuth session, while the BFF holds Antiphony's service-auth key.
 */

const NormalizeBodySchema = z.object({
    cid: z
        .string()
        .min(1)
        .max(256)
        .regex(/^[a-zA-Z0-9_-]+$/, 'Invalid cid format'),
    mimeType: z.string().min(1).max(128),
    actingActor: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[^/]+$/, 'actingActor must not contain slashes'),
});

const app = new Hono();

app.post('/', requireSystemAuth({ callers: ['web'] }), async (c) => {
    let raw: unknown;
    try {
        raw = await c.req.json();
    } catch {
        return c.json(errorEnvelope(c, 'Invalid JSON body'), 400);
    }

    const parsed = NormalizeBodySchema.safeParse(raw);
    if (!parsed.success) {
        return c.json(errorEnvelope(c, 'Invalid request body', { issues: parsed.error.issues }), 400);
    }

    const result = await normalizeAudioToMp3(c, parsed.data);
    if (!result.ok) {
        return c.json(errorEnvelope(c, result.message, { code: result.code }), result.status);
    }

    c.header('Content-Type', 'audio/mpeg');
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    if (result.contentLength !== null) {
        c.header('Content-Length', String(result.contentLength));
    }
    return c.body(result.body, 200);
});

export { app as systemAudioNormalizeRoute };
