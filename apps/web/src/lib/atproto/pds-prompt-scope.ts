import { grantsScope } from '@phonicfactory/atproto-cf-auth/spaces';

/**
 * Shared constants and pure helpers for publishing personal public prompts to
 * the creator's own AT Protocol PDS (`docs/decisions/pds-prompts.md`).
 *
 * Pure and runtime-agnostic: imported by both server routes and client/test code.
 */

/**
 * Minimal kept-session OAuth scope for personal public prompts and opted-in
 * voicemail greetings. Kept strictly separate from `ATMOSPHERE_POST_SCOPE`.
 */
export const PDS_PROMPT_SCOPE =
    'repo:dev.antiphony.audio.post?action=create&action=delete blob:audio/*';

/** Max normalized MP3 size accepted before uploading to the user's PDS. */
export const MAX_PDS_PROMPT_AUDIO_BYTES = 25 * 1024 * 1024;

/** TTL (180 days) for the persisted granted-scope string beside `oauth:${did}`. */
export const KEPT_SCOPE_TTL_SECONDS = 180 * 24 * 60 * 60;

/** Key in `bffAuthStore` storing the space-delimited scope granted to `oauth:${did}`. */
export function scopeStorageKey(did: string): string {
    return `oauth-scope:${did}`;
}

/** Combine scope strings into a single space-delimited string with duplicates removed. */
export function joinUniqueScopes(...scopes: Array<string | null | undefined>): string {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const scope of scopes) {
        if (!scope) continue;
        for (const token of scope.split(/\s+/)) {
            if (!token || seen.has(token)) continue;
            seen.add(token);
            out.push(token);
        }
    }
    return out.join(' ');
}

/**
 * Return true iff `grantedScope` satisfies every whitespace-delimited token in
 * `requiredScope` (via `@phonicfactory/atproto-cf-auth/spaces`'s `grantsScope`).
 */
export function hasGrantedScope(
    grantedScope: string | null | undefined,
    requiredScope: string,
    did: string,
): boolean {
    if (!grantedScope || !grantedScope.trim()) return false;
    const tokens = requiredScope.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    return tokens.every((token) => grantsScope(grantedScope, token, did));
}
