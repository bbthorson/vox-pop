import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';

/**
 * Index of personal public prompts stored in the author's own AT Protocol PDS
 * and registered with Antiphony audio-service mode (`docs/decisions/pds-prompts.md`,
 * migration `0037_personal_pds_prompts.sql`).
 *
 * Antiphony remote posts carry no `authorId` or viewer state, so this table
 * records the Vox Pop attribution (`authorUid`, `authorDid`) alongside the
 * canonical `at://{userDid}/dev.antiphony.audio.post/{rkey}` URI and CID.
 */

export interface PersonalPdsPromptRecord {
    postId: string;
    authorUid: string;
    authorDid: string;
    remoteUri: string;
    remoteCid: string;
    createdAt: Date;
}

const PersonalPdsPromptRowSchema = z.object({
    post_id: z.string(),
    author_uid: z.string(),
    author_did: z.string(),
    remote_uri: z.string(),
    remote_cid: z.string(),
    created_at: sqlDate,
});

function rowToRecord(row: z.infer<typeof PersonalPdsPromptRowSchema>): PersonalPdsPromptRecord {
    return {
        postId: row.post_id,
        authorUid: row.author_uid,
        authorDid: row.author_did,
        remoteUri: row.remote_uri,
        remoteCid: row.remote_cid,
        createdAt: row.created_at,
    };
}

/**
 * Record a personal PDS prompt. Idempotent for retries by the same author and
 * URI (updating `remote_cid` if re-registered). Throws if a different author
 * or URI already owns `postId`.
 */
export async function recordPersonalPdsPrompt(input: {
    postId: string;
    authorUid: string;
    authorDid: string;
    remoteUri: string;
    remoteCid: string;
    createdAt?: Date;
}): Promise<void> {
    const createdAt = input.createdAt ?? new Date();
    const rows = parseRows(
        z.object({ post_id: z.string() }),
        await getSql()`
            INSERT INTO personal_pds_prompts (post_id, author_uid, author_did, remote_uri, remote_cid, created_at)
            VALUES (
                ${input.postId},
                ${input.authorUid},
                ${input.authorDid},
                ${input.remoteUri},
                ${input.remoteCid},
                ${createdAt.toISOString()}
            )
            ON CONFLICT (post_id) DO UPDATE
                SET remote_cid = EXCLUDED.remote_cid
                WHERE personal_pds_prompts.author_uid = EXCLUDED.author_uid
                  AND personal_pds_prompts.remote_uri = EXCLUDED.remote_uri
            RETURNING post_id
        `,
    );
    if (rows.length === 0) {
        throw new Error(
            `Failed to record personal PDS prompt "${input.postId}": post_id already belongs to another author or URI`,
        );
    }
}

export async function getPersonalPdsPrompt(postId: string): Promise<PersonalPdsPromptRecord | null> {
    if (!postId) return null;
    const rows = parseRows(
        PersonalPdsPromptRowSchema,
        await getSql()`
            SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at
            FROM personal_pds_prompts
            WHERE post_id = ${postId}
        `,
    );
    return rows[0] ? rowToRecord(rows[0]) : null;
}

export async function getPersonalPdsPrompts(
    postIds: readonly string[],
): Promise<Map<string, PersonalPdsPromptRecord>> {
    const result = new Map<string, PersonalPdsPromptRecord>();
    const uniqueIds = [...new Set(postIds.filter((id) => id.length > 0))];
    if (uniqueIds.length === 0) return result;
    const rows = parseRows(
        PersonalPdsPromptRowSchema,
        await getSql()`
            SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at
            FROM personal_pds_prompts
            WHERE post_id = ANY(${uniqueIds}::text[])
        `,
    );
    for (const row of rows) {
        result.set(row.post_id, rowToRecord(row));
    }
    return result;
}

export async function getPersonalPdsPromptByUri(remoteUri: string): Promise<PersonalPdsPromptRecord | null> {
    if (!remoteUri) return null;
    const rows = parseRows(
        PersonalPdsPromptRowSchema,
        await getSql()`
            SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at
            FROM personal_pds_prompts
            WHERE remote_uri = ${remoteUri}
        `,
    );
    return rows[0] ? rowToRecord(rows[0]) : null;
}

export async function listPersonalPdsPromptsByAuthor(
    authorUid: string,
    opts: { limit?: number; cursor?: { createdAt: Date; postId: string } } = {},
): Promise<{ items: PersonalPdsPromptRecord[]; hasMore: boolean }> {
    const limit = Math.max(1, Math.min(opts.limit ?? 20, 100));
    const fetchLimit = limit + 1;
    const rows = opts.cursor
        ? parseRows(
              PersonalPdsPromptRowSchema,
              await getSql()`
                  SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at
                  FROM personal_pds_prompts
                  WHERE author_uid = ${authorUid}
                    AND (created_at, post_id) < (${opts.cursor.createdAt.toISOString()}::timestamptz, ${opts.cursor.postId})
                  ORDER BY created_at DESC, post_id DESC
                  LIMIT ${fetchLimit}
              `,
          )
        : parseRows(
              PersonalPdsPromptRowSchema,
              await getSql()`
                  SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at
                  FROM personal_pds_prompts
                  WHERE author_uid = ${authorUid}
                  ORDER BY created_at DESC, post_id DESC
                  LIMIT ${fetchLimit}
              `,
          );

    const hasMore = rows.length > limit;
    return {
        items: rows.slice(0, limit).map(rowToRecord),
        hasMore,
    };
}

/**
 * List all personal PDS prompts for `authorUid` (for account deactivation and
 * erasure). Pages in batches of 500 up to a ceiling of 10,000 rows.
 */
export async function listAllPersonalPdsPromptsByAuthor(authorUid: string): Promise<PersonalPdsPromptRecord[]> {
    const BATCH = 500;
    const MAX_ROWS = 10_000;
    const all: PersonalPdsPromptRecord[] = [];
    let cursor: { createdAt: Date; postId: string } | undefined;

    while (all.length < MAX_ROWS) {
        const rows = cursor
            ? parseRows(
                  PersonalPdsPromptRowSchema,
                  await getSql()`
                      SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at
                      FROM personal_pds_prompts
                      WHERE author_uid = ${authorUid}
                        AND (created_at, post_id) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.postId})
                      ORDER BY created_at DESC, post_id DESC
                      LIMIT ${BATCH}
                  `,
              )
            : parseRows(
                  PersonalPdsPromptRowSchema,
                  await getSql()`
                      SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at
                      FROM personal_pds_prompts
                      WHERE author_uid = ${authorUid}
                      ORDER BY created_at DESC, post_id DESC
                      LIMIT ${BATCH}
                  `,
              );

        const mapped = rows.map(rowToRecord);
        all.push(...mapped);
        if (mapped.length < BATCH) break;
        const last = mapped[mapped.length - 1]!;
        cursor = { createdAt: last.createdAt, postId: last.postId };
    }

    return all;
}

export async function deletePersonalPdsPrompts(postIds: readonly string[]): Promise<void> {
    const uniqueIds = [...new Set(postIds.filter((id) => id.length > 0))];
    if (uniqueIds.length === 0) return;
    await getSql()`
        DELETE FROM personal_pds_prompts
        WHERE post_id = ANY(${uniqueIds}::text[])
    `;
}

export async function deletePersonalPdsPromptByUri(remoteUri: string): Promise<PersonalPdsPromptRecord | null> {
    if (!remoteUri) return null;
    const rows = parseRows(
        PersonalPdsPromptRowSchema,
        await getSql()`
            DELETE FROM personal_pds_prompts
            WHERE remote_uri = ${remoteUri}
            RETURNING post_id, author_uid, author_did, remote_uri, remote_cid, created_at
        `,
    );
    return rows[0] ? rowToRecord(rows[0]) : null;
}
