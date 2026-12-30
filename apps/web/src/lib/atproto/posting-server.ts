import 'server-only';
import type { NextRequest } from 'next/server';
import type { OAuthSession } from '@atproto/oauth-client';
import { z } from 'zod';
import { SESSION_COOKIE_NAME } from '@vox-pop/bff-client/constants';
import { verifySessionCookie } from '@vox-pop/bff-client/session-verifier';
import { bffAuthStore } from './auth';
import { ATMOSPHERE_POST_SCOPE } from './posting-scope';
import {
    PDS_PROMPT_SCOPE,
    hasGrantedScope,
    joinUniqueScopes,
    scopeStorageKey,
} from './pds-prompt-scope';

const BFF_TIMEOUT_MS = 10_000;

export function apiBase(): string {
    const base = process.env.VOXPOP_API_BASE_URL;
    if (!base) throw new Error('VOXPOP_API_BASE_URL must be set');
    return base.replace(/\/$/, '');
}

const MeEnvelopeSchema = z.object({
    success: z.literal(true),
    data: z.object({
        id: z.string(),
        bluesky: z
            .object({
                did: z.string(),
                handle: z.string().optional(),
            })
            .nullable()
            .optional(),
    }),
});

export interface ViewerWithDid {
    uid: string;
    did: string | null;
    handle: string | null;
    accessToken: string;
}

/**
 * Verify the caller's session cookie and read their linked AT Protocol DID
 * from the BFF (`GET /api/v1/users/me`). Returns `null` when unauthenticated.
 */
export async function requireViewerWithDid(req: NextRequest): Promise<ViewerWithDid | null> {
    const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
    if (!token) return null;

    let session;
    try {
        session = await verifySessionCookie(token);
    } catch {
        return null;
    }

    const res = await fetch(`${apiBase()}/api/v1/users/me`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(BFF_TIMEOUT_MS),
    });
    if (!res.ok) return null;

    const parsed = MeEnvelopeSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) return null;

    return {
        uid: session.uid,
        did: parsed.data.data.bluesky?.did ?? null,
        handle: parsed.data.data.bluesky?.handle ?? null,
        accessToken: token,
    };
}

/** Read the persisted granted scope string stored beside `oauth:${did}`. */
export async function getKeptSessionScope(did: string): Promise<string | null> {
    const value = await bffAuthStore().get(scopeStorageKey(did));
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/**
 * Check whether a kept `@phonicfactory/atproto-cf-auth` session exists for `did`
 * with Atmosphere posting scope without triggering a PDS token refresh.
 *
 * Backwards-compatible: if `oauth:${did}` exists and `oauth-scope:${did}` is
 * absent (sessions connected before scope persistence landed), treats posting
 * as connected.
 */
export async function hasKeptPostingSession(did: string): Promise<boolean> {
    const value = await bffAuthStore().get(`oauth:${did}`);
    if (typeof value !== 'string' || value.length === 0) return false;
    const scope = await getKeptSessionScope(did);
    if (scope === null) return true;
    return hasGrantedScope(scope, ATMOSPHERE_POST_SCOPE, did);
}

/**
 * Check whether a kept session exists for `did` with `PDS_PROMPT_SCOPE`.
 * Strictly requires a persisted scope string covering both `repo:` and `blob:audio/*`.
 */
export async function hasKeptPdsPromptSession(did: string): Promise<boolean> {
    const value = await bffAuthStore().get(`oauth:${did}`);
    if (typeof value !== 'string' || value.length === 0) return false;
    const scope = await getKeptSessionScope(did);
    if (scope === null) return false;
    return hasGrantedScope(scope, PDS_PROMPT_SCOPE, did);
}

/**
 * Build the `extraScope` string for step-up authorization by unioning
 * `requestedScope` with any canonical extra scopes already granted to `did`,
 * so connecting a second capability never clobbers the first.
 */
export async function extraScopeWithExisting(did: string, requestedScope: string): Promise<string> {
    const [hasPosting, hasPds] = await Promise.all([
        hasKeptPostingSession(did),
        hasKeptPdsPromptSession(did),
    ]);
    return joinUniqueScopes(
        requestedScope,
        hasPosting ? ATMOSPHERE_POST_SCOPE : null,
        hasPds ? PDS_PROMPT_SCOPE : null,
    );
}

export interface PdsXrpcError extends Error {
    status: number;
    data?: Record<string, unknown>;
}

/**
 * Call an XRPC procedure on the user's PDS through `@atproto/oauth-client`'s
 * DPoP-authenticated `session.fetchHandler`.
 */
export async function callPdsXrpc<T = Record<string, unknown>>(
    session: OAuthSession,
    method: string,
    opts: {
        json?: unknown;
        body?: Uint8Array | ArrayBuffer;
        contentType?: string;
    },
): Promise<T> {
    const headers = new Headers();
    let body: BodyInit | undefined;
    if (opts.json !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(opts.json);
    } else if (opts.body !== undefined) {
        if (opts.contentType) headers.set('content-type', opts.contentType);
        body = opts.body instanceof Uint8Array ? (opts.body as unknown as BodyInit) : opts.body;
    }

    const res = await session.fetchHandler(`/xrpc/${method}`, {
        method: 'POST',
        headers,
        body,
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    if (text) {
        try {
            data = JSON.parse(text) as Record<string, unknown>;
        } catch {
            data = { message: text };
        }
    }
    if (!res.ok) {
        const err = new Error(
            `${method} failed (${res.status}): ${String(data.error ?? '')} ${String(data.message ?? '')}`.trim(),
        ) as PdsXrpcError;
        err.status = res.status;
        err.data = data;
        throw err;
    }
    return data as T;
}

/** Read a prompt from the BFF using the viewer's bearer token. */
export const BffPromptEnvelopeSchema = z.object({
    success: z.literal(true),
    data: z.object({
        uri: z.string(),
        authorId: z.string(),
        organization: z.object({ id: z.string(), name: z.string(), slug: z.string() }).optional(),
        viewer: z.object({ isAuthor: z.boolean().optional() }).optional(),
        blueskyPost: z
            .object({
                postUri: z.string(),
                postCid: z.string(),
                replyUri: z.string(),
                replyCid: z.string(),
                did: z.string(),
                postedAt: z.string(),
                showReplies: z.boolean(),
            })
            .optional(),
    }),
});

export async function fetchViewerPrompt(promptId: string, accessToken: string) {
    const res = await fetch(`${apiBase()}/api/v1/prompts/${encodeURIComponent(promptId)}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(BFF_TIMEOUT_MS),
    });
    if (res.status === 404) return { ok: false as const, status: 404 as const };
    if (!res.ok) return { ok: false as const, status: 502 as const };
    const parsed = BffPromptEnvelopeSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) return { ok: false as const, status: 502 as const };
    return { ok: true as const, prompt: parsed.data.data };
}
