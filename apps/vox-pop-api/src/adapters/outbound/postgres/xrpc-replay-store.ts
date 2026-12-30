import { PostgresReplayGuard, type ReplayGuard } from '@phonicfactory/atproto-cf-auth/service-auth';
import { getSql } from '../../../lib/neon.js';

/**
 * Postgres-backed replay guard for AT Protocol XRPC service-auth JWTs
 * (`migrations/0039_xrpc_service_auth_replay.sql`).
 *
 * `getSql()` is invoked lazily inside the query callback so importing this
 * module or constructing the router never touches `DATABASE_URL` at boot.
 */
export function createPostgresReplayGuard(): ReplayGuard {
    return new PostgresReplayGuard(
        (text, params) => getSql().query(text, params as unknown[]),
        { createTable: false },
    );
}

/**
 * Sweep expired replay-guard entries from `seen_tokens`.
 *
 * Mirrors `PostgresReplayGuard.sweep({ graceSec })` but returns the deleted row
 * count for `lib/ttl-sweep.ts`.
 */
export async function deleteExpiredSeenTokens(graceSec = 60): Promise<number> {
    const cutoff = Math.floor(Date.now() / 1000) - graceSec;
    const rows = await getSql().query(
        'DELETE FROM seen_tokens WHERE expires_at < $1 RETURNING id',
        [cutoff],
    );
    return Array.isArray(rows) ? rows.length : 0;
}
