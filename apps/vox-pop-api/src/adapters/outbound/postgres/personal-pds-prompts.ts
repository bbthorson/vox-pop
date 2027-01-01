import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';
import { withPostId } from './post-ids.js';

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
    /**
     * Present when another app wrote the record and the creator chose to collect
     * replies on it (`specs/future/account-channel.md`).
     */
    fromAccount?: {
        /** The audio when collecting began. */
        audioCid: string;
        /** When the audio was first seen replaced. */
        changedAt: Date | null;
        stoppedBecause: StoppedBecause | null;
    };
}

const StoppedBecauseSchema = z.enum(['too-long', 'not-a-prompt']);
export type StoppedBecause = z.infer<typeof StoppedBecauseSchema>;

const PersonalPdsPromptRowSchema = z.object({
    post_id: z.string(),
    author_uid: z.string(),
    author_did: z.string(),
    remote_uri: z.string(),
    remote_cid: z.string(),
    created_at: sqlDate,
    source: z.enum(['voxpop', 'account']),
    audio_cid: z.string().nullable(),
    changed_at: sqlDate.nullable(),
    stopped_because: StoppedBecauseSchema.nullable(),
});

function rowToRecord(row: z.infer<typeof PersonalPdsPromptRowSchema>): PersonalPdsPromptRecord {
    return {
        postId: row.post_id,
        authorUid: row.author_uid,
        authorDid: row.author_did,
        remoteUri: row.remote_uri,
        remoteCid: row.remote_cid,
        createdAt: row.created_at,
        ...(row.source === 'account'
            ? {
                  fromAccount: {
                      audioCid: row.audio_cid ?? '',
                      changedAt: row.changed_at,
                      stoppedBecause: row.stopped_because,
                  },
              }
            : {}),
    };
}

/**
 * Record a personal PDS prompt. Idempotent for retries by the same author and
 * URI: that updates `remote_cid` and never the source. Throws `PostIdInUseError` if a
 * different post already has `postId`.
 */
export async function recordPersonalPdsPrompt(input: {
    postId: string;
    authorUid: string;
    authorDid: string;
    remoteUri: string;
    remoteCid: string;
    createdAt?: Date;
    /** Set when another app wrote the record: its audio's CID. */
    accountAudioCid?: string;
}): Promise<void> {
    const createdAt = input.createdAt ?? new Date();
    await withPostId(
        input.postId,
        (h) =>
            h.source === 'personal_pds_prompts' && h.owner === input.authorUid && h.remoteUri === input.remoteUri,
        {
            text: `
                INSERT INTO personal_pds_prompts (post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (post_id) DO UPDATE SET remote_cid = EXCLUDED.remote_cid
            `,
            params: [
                input.postId,
                input.authorUid,
                input.authorDid,
                input.remoteUri,
                input.remoteCid,
                createdAt.toISOString(),
                input.accountAudioCid === undefined ? 'voxpop' : 'account',
                input.accountAudioCid ?? null,
            ],
        },
    );
}

export async function getPersonalPdsPrompt(postId: string): Promise<PersonalPdsPromptRecord | null> {
    if (!postId) return null;
    const rows = parseRows(
        PersonalPdsPromptRowSchema,
        await getSql()`
            SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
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
            SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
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
            SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
            FROM personal_pds_prompts
            WHERE remote_uri = ${remoteUri}
        `,
    );
    return rows[0] ? rowToRecord(rows[0]) : null;
}

export async function listPersonalPdsPromptsByAuthor(
    authorUid: string,
    opts: {
        limit?: number;
        cursor?: { createdAt: Date; postId: string };
        /** Leave out prompts collected from the author's account. */
        excludeFromAccount?: boolean;
    } = {},
): Promise<{ items: PersonalPdsPromptRecord[]; hasMore: boolean }> {
    const limit = Math.max(1, Math.min(opts.limit ?? 20, 100));
    const fetchLimit = limit + 1;
    const sources = opts.excludeFromAccount ? ['voxpop'] : ['voxpop', 'account'];
    const rows = opts.cursor
        ? parseRows(
              PersonalPdsPromptRowSchema,
              await getSql()`
                  SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
                  FROM personal_pds_prompts
                  WHERE author_uid = ${authorUid}
                    AND source = ANY(${sources}::text[])
                    AND (created_at, post_id) < (${opts.cursor.createdAt.toISOString()}::timestamptz, ${opts.cursor.postId})
                  ORDER BY created_at DESC, post_id DESC
                  LIMIT ${fetchLimit}
              `,
          )
        : parseRows(
              PersonalPdsPromptRowSchema,
              await getSql()`
                  SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
                  FROM personal_pds_prompts
                  WHERE author_uid = ${authorUid}
                    AND source = ANY(${sources}::text[])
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
                      SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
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
                      SELECT post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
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
            RETURNING post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
        `,
    );
    return rows[0] ? rowToRecord(rows[0]) : null;
}

/**
 * The record was edited: store its new CID. `audioCid` is the new version's
 * audio, or null when it couldn't be read, which counts as changed. Returns the
 * updated row, or null when the prompt isn't ours.
 */
export async function recordPersonalPdsPromptEdit(
    remoteUri: string,
    edit: { remoteCid?: string; audioCid: string | null },
): Promise<PersonalPdsPromptRecord | null> {
    const rows = parseRows(
        PersonalPdsPromptRowSchema,
        await getSql()`
            UPDATE personal_pds_prompts
            SET remote_cid = COALESCE(${edit.remoteCid ?? null}::text, remote_cid),
                changed_at = CASE
                    WHEN source = 'account' AND audio_cid IS DISTINCT FROM ${edit.audioCid}::text
                        THEN COALESCE(changed_at, now())
                    ELSE changed_at
                END
            WHERE remote_uri = ${remoteUri}
            RETURNING post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source, audio_cid, changed_at, stopped_because
        `,
    );
    return rows[0] ? rowToRecord(rows[0]) : null;
}

/** Say why Vox Pop stopped collecting on a prompt by itself, or clear it. */
export async function setPersonalPdsPromptStopped(postId: string, because: StoppedBecause | null): Promise<void> {
    await getSql()`
        UPDATE personal_pds_prompts SET stopped_because = ${because} WHERE post_id = ${postId}
    `;
}
