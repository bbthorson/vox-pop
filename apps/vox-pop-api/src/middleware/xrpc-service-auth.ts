import type { MiddlewareHandler } from 'hono';
import {
    requestLxm,
    verifyServiceAuth,
    type ReplayGuard,
    type ServiceAuthClaims,
    type ServiceAuthFailure,
    type VerifyServiceAuthOptions,
} from '@phonicfactory/atproto-cf-auth/service-auth';
import { z } from 'zod';
import { createXrpcReplayGuard } from '../lib/ports/bindings.js';
import { logger } from '../lib/logger.js';

/**
 * Service-auth middleware for `/xrpc/*` using `@phonicfactory/atproto-cf-auth/service-auth`.
 *
 * Enforces:
 *  - `Authorization: Bearer <jwt>` signed with ES256 or ES256K by an allowlisted caller DID.
 *  - `aud` equal to Vox Pop's service DID (`VOXPOP_SERVICE_DID`, default `did:web:did.voxpop.audio`).
 *  - `lxm` equal to `requestLxm(c.req.path)`.
 *  - Required `jti` claimed atomically via `PostgresReplayGuard` (injectable for tests).
 *  - Fail-closed allowlist (`XRPC_SERVICE_AUTH_CALLERS`) with optional per-caller roles & LXMs.
 *
 * Returns standard ATProto XRPC error payloads (`{ error, message }`) with no
 * IP-based rate limiting because service-to-service traffic shares Worker egress IPs.
 */

export type XrpcCallerRole = 'read' | 'provision';

export interface XrpcCallerPolicy {
    role: XrpcCallerRole;
    lxms?: readonly string[];
}

export interface XrpcCallerContext {
    iss: string;
    role: XrpcCallerRole;
    lxms?: readonly string[];
    claims: ServiceAuthClaims;
}

declare module 'hono' {
    interface ContextVariableMap {
        xrpcCaller: XrpcCallerContext;
    }
}

export const DEFAULT_XRPC_SERVICE_DID = 'did:web:did.voxpop.audio';

const XrpcCallerRoleSchema = z.enum(['read', 'provision']);
const XrpcCallerEntrySchema = z.union([
    XrpcCallerRoleSchema,
    z.object({
        role: XrpcCallerRoleSchema.optional(),
        lxms: z.array(z.string().min(1)).optional(),
    }),
]);
const XrpcCallersJsonSchema = z.record(z.string().min(1), XrpcCallerEntrySchema);

/**
 * Parse `XRPC_SERVICE_AUTH_CALLERS`.
 *
 * Supports either:
 *  - Comma-separated DIDs (matching `ADMIN_DIDS`), each granted `{ role: 'read' }`.
 *  - JSON object mapping DID → `'read' | 'provision'` or `{ role?, lxms? }`.
 *
 * Unset, blank, or malformed values return an empty map (fail-closed).
 */
export function parseXrpcCallers(raw: string | undefined): Map<string, XrpcCallerPolicy> {
    const map = new Map<string, XrpcCallerPolicy>();
    const trimmed = raw?.trim();
    if (!trimmed) return map;

    if (trimmed.startsWith('{')) {
        let parsedJson: unknown;
        try {
            parsedJson = JSON.parse(trimmed);
        } catch {
            logger.error('[xrpc-service-auth] XRPC_SERVICE_AUTH_CALLERS is invalid JSON; failing closed');
            return map;
        }
        const validated = XrpcCallersJsonSchema.safeParse(parsedJson);
        if (!validated.success) {
            logger.error('[xrpc-service-auth] XRPC_SERVICE_AUTH_CALLERS schema is invalid; failing closed');
            return map;
        }
        for (const [did, entry] of Object.entries(validated.data)) {
            const key = did.trim();
            if (!key) continue;
            if (typeof entry === 'string') {
                map.set(key, { role: entry });
            } else {
                map.set(key, {
                    role: entry.role ?? 'read',
                    ...(entry.lxms !== undefined ? { lxms: entry.lxms } : {}),
                });
            }
        }
        return map;
    }

    for (const part of trimmed.split(',')) {
        const did = part.trim();
        if (did.length > 0) {
            map.set(did, { role: 'read' });
        }
    }
    return map;
}

let cachedCallersRaw: string | undefined;
let cachedCallers = new Map<string, XrpcCallerPolicy>();

function configuredXrpcCallers(): ReadonlyMap<string, XrpcCallerPolicy> {
    const raw = process.env.XRPC_SERVICE_AUTH_CALLERS;
    if (raw !== cachedCallersRaw) {
        cachedCallersRaw = raw;
        cachedCallers = parseXrpcCallers(raw);
    }
    return cachedCallers;
}

function extractBearer(authHeader: string | undefined): string | null {
    if (!authHeader) return null;
    const prefix = 'Bearer ';
    if (!authHeader.startsWith(prefix)) return null;
    const token = authHeader.slice(prefix.length).trim();
    return token || null;
}

function authErrorBody(reason: ServiceAuthFailure): { error: string; message: string } {
    switch (reason) {
        case 'expired':
            return { error: 'ExpiredToken', message: 'Service auth token has expired' };
        case 'replayed':
            return { error: 'TokenReplayed', message: 'Service auth token jti has already been used' };
        case 'missing-jti':
            return { error: 'AuthInvalid', message: 'Service auth token must include a jti claim' };
        case 'audience-mismatch':
            return { error: 'AuthInvalid', message: 'Service auth token audience does not match this service' };
        default:
            return { error: 'AuthInvalid', message: 'Invalid service auth token' };
    }
}

export interface XrpcServiceAuthOptions {
    expectedAudience?: string | readonly string[];
    replayGuard?: ReplayGuard;
    callers?: ReadonlyMap<string, XrpcCallerPolicy>;
    resolveDidKey?: VerifyServiceAuthOptions['resolveDidKey'];
    fetchImpl?: VerifyServiceAuthOptions['fetchImpl'];
    nowSec?: () => number;
}

export function requireXrpcServiceAuth(options: XrpcServiceAuthOptions = {}): MiddlewareHandler {
    const defaultReplayGuard = options.replayGuard ?? createXrpcReplayGuard();

    return async (c, next) => {
        const requestId = c.get('requestId');
        const token = extractBearer(c.req.header('authorization'));
        if (!token) {
            return c.json({ error: 'AuthRequired', message: 'Authorization Bearer token required' }, 401);
        }

        const expectedLxm = requestLxm(c.req.path);
        if (!expectedLxm) {
            return c.json({ error: 'InvalidRequest', message: 'Invalid XRPC path' }, 400);
        }

        const callers = options.callers ?? configuredXrpcCallers();
        if (callers.size === 0) {
            logger.warn(
                { requestId, method: c.req.method, path: c.req.path },
                '[xrpc-service-auth] no callers configured; failing closed',
            );
            return c.json({ error: 'Forbidden', message: 'Caller DID is not authorized' }, 403);
        }

        const expectedAudience =
            options.expectedAudience ??
            (process.env.VOXPOP_SERVICE_DID?.trim() || DEFAULT_XRPC_SERVICE_DID);

        const result = await verifyServiceAuth(token, {
            expectedAudience,
            expectedLxm,
            isAllowedIssuer: (iss) => callers.has(iss),
            replayGuard: defaultReplayGuard,
            requireJti: true,
            ...(options.resolveDidKey !== undefined ? { resolveDidKey: options.resolveDidKey } : {}),
            ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
            ...(options.nowSec !== undefined ? { nowSec: options.nowSec() } : {}),
        });

        if (!result.ok) {
            logger.warn(
                { requestId, method: c.req.method, path: c.req.path, reason: result.reason },
                '[xrpc-service-auth] token verification failed',
            );
            if (result.reason === 'issuer-not-allowed') {
                return c.json({ error: 'Forbidden', message: 'Caller DID is not authorized' }, 403);
            }
            if (result.reason === 'lxm-mismatch') {
                return c.json(
                    { error: 'Forbidden', message: 'Token lxm does not match requested procedure' },
                    403,
                );
            }
            return c.json(authErrorBody(result.reason), 401);
        }

        const policy = callers.get(result.iss);
        if (!policy) {
            return c.json({ error: 'Forbidden', message: 'Caller DID is not authorized' }, 403);
        }

        if (policy.lxms !== undefined && !policy.lxms.includes(expectedLxm)) {
            logger.warn(
                { requestId, method: c.req.method, path: c.req.path, iss: result.iss, lxm: expectedLxm },
                '[xrpc-service-auth] caller is not permitted for this procedure',
            );
            return c.json(
                { error: 'Forbidden', message: 'Caller is not permitted to invoke this procedure' },
                403,
            );
        }

        c.set('xrpcCaller', {
            iss: result.iss,
            role: policy.role,
            ...(policy.lxms !== undefined ? { lxms: policy.lxms } : {}),
            claims: result.claims,
        });

        return next();
    };
}
