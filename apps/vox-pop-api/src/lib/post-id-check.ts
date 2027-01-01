import type { Context } from 'hono';
import { getAntiphonyPost } from './antiphony-client.js';
import { logger } from './logger.js';
import { findPostIdHolders, type PostIdHolder } from './ports/bindings.js';
import { isMintedTid } from './tid.js';

/**
 * - `invalid`: not a TID, or one from the future.
 * - `in-use`: another post has the id, or had it and was deleted.
 * - `unavailable`: a lookup failed, so nobody knows. Callers refuse.
 */
export type PostIdCheck = { ok: true } | { ok: false; reason: 'invalid' | 'in-use' | 'unavailable' };

/**
 * Whether a record that lives outside Antiphony's hosted store may be
 * registered under `postId`. Call it before registering or writing anything.
 *
 * `isSame` recognizes the index row of this very record, which makes a repeat
 * of a finished registration pass.
 *
 * Record keys are TIDs already minted, as AT Protocol repos generate them
 * (`tid.ts`). Writers of the Postgres index check again in `withPostId`.
 */
export async function checkPostId(
    c: Context,
    postId: string,
    remoteUri: string,
    isSame: (holder: PostIdHolder) => boolean,
): Promise<PostIdCheck> {
    let holders: PostIdHolder[];
    try {
        holders = await findPostIdHolders(postId);
    } catch (err) {
        logger.error({ err, requestId: c.get('requestId'), postId }, '[post-id-check] index lookup failed');
        return { ok: false, reason: 'unavailable' };
    }
    if (!holders.every(isSame)) return { ok: false, reason: 'in-use' };
    if (holders.length === 0 && !isMintedTid(postId)) return { ok: false, reason: 'invalid' };

    // Reads only whether the post exists.
    const hosted = await getAntiphonyPost(c, postId, { includePrivate: true });
    if (hosted.ok) {
        return hosted.data?.uri === remoteUri ? { ok: true } : { ok: false, reason: 'in-use' };
    }
    if (hosted.deleted) return { ok: false, reason: 'in-use' };
    // Exactly Antiphony's answer for an id that was never a post. Any other
    // 404 could come from something in between.
    if (hosted.status === 404 && hosted.errorBody?.error.code === 'RecordNotFound') return { ok: true };
    logger.error(
        { requestId: c.get('requestId'), postId, status: hosted.status },
        '[post-id-check] hosted lookup failed',
    );
    return { ok: false, reason: 'unavailable' };
}
