import { z } from 'zod';
import { getPool, getSql } from '../../../lib/neon.js';
import { parseRows } from '../../../lib/sql-rows.js';

/**
 * One post id, one post.
 *
 * Posts whose record lives outside Antiphony's hosted store are indexed in
 * several tables, each keyed by post id. A primary key covers one table, so
 * every writer of a remote post's index row goes through {@link withPostId},
 * which serializes writers of the same id and hands each one the rows that
 * already hold it.
 */

const HolderRowSchema = z.object({
    source: z.enum([
        'personal_pds_prompts',
        'org_prompts',
        'org_remote_replies',
        'org_group_write_queue',
        'private_prompts',
    ]),
    /** The author's uid for a personal or private prompt, the org's id otherwise. */
    owner: z.string(),
    remote_uri: z.string().nullable(),
});

export interface PostIdHolder {
    source: z.infer<typeof HolderRowSchema>['source'];
    owner: string;
    remoteUri: string | null;
}

const HOLDERS_SQL = `
    SELECT 'personal_pds_prompts' AS source, author_uid AS owner, remote_uri
    FROM personal_pds_prompts WHERE post_id = $1
    UNION ALL
    SELECT 'org_prompts', org_id, remote_uri FROM org_prompts WHERE post_id = $1
    UNION ALL
    SELECT 'org_remote_replies', org_id, remote_uri FROM org_remote_replies WHERE post_id = $1
    UNION ALL
    SELECT 'org_group_write_queue', org_id, NULL FROM org_group_write_queue WHERE id = $1
    UNION ALL
    SELECT 'private_prompts', author_uid, NULL FROM private_prompts WHERE post_id = $1 OR reply_post_id = $1
`;

function toHolders(rows: unknown[]): PostIdHolder[] {
    return parseRows(HolderRowSchema, rows).map((r) => ({
        source: r.source,
        owner: r.owner,
        remoteUri: r.remote_uri,
    }));
}

/** Every index row that already uses `postId`. */
export async function findPostIdHolders(postId: string): Promise<PostIdHolder[]> {
    return toHolders(await getSql().query(HOLDERS_SQL, [postId]));
}

/** Thrown by an index write whose post id belongs to a different post. */
export class PostIdInUseError extends Error {
    constructor(
        postId: string,
        readonly holders: PostIdHolder[],
    ) {
        super(`post_id "${postId}" already belongs to another post`);
        this.name = 'PostIdInUseError';
    }
}

/**
 * Run one index write for `postId` while no other writer can use the same id.
 * Throws {@link PostIdInUseError} if a row that isn't `isSame` holds it.
 *
 * The lock is transaction-scoped, so it works through Neon's pooler. It is
 * taken in a statement of its own: the read after it then sees whatever the
 * previous holder of the lock committed.
 */
export async function withPostId(
    postId: string,
    isSame: (holder: PostIdHolder) => boolean,
    write: { text: string; params: unknown[] },
): Promise<void> {
    const client = await getPool().connect();
    try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('post_id:' || $1::text, 0))`, [postId]);
        const others = toHolders((await client.query(HOLDERS_SQL, [postId])).rows).filter((h) => !isSame(h));
        if (others.length > 0) throw new PostIdInUseError(postId, others);
        await client.query(write.text, write.params);
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}
