import { AccountChannelModeSchema, AccountPromptSchema, type AccountChannelMode } from 'shared/types/channels';
import { z } from 'zod';
import { getSql } from '../../../lib/neon.js';
import { parseRows, sqlDate } from '../../../lib/sql-rows.js';

/**
 * What a creator chose about prompts other apps published to their AT Protocol
 * account, and what the last look found (`specs/future/account-channel.md`,
 * migration `0040_account_channel.sql`).
 */

/** The newest page of an account, as the last successful read found it. */
const AccountPageSchema = z.object({
    /** Whose account this was: a creator may link a different one. */
    did: z.string(),
    items: z.array(AccountPromptSchema),
    nextCursor: z.string().nullable(),
});
type AccountPage = z.infer<typeof AccountPageSchema>;

export interface AccountChannelRecord {
    mode: AccountChannelMode;
    lastCheckedAt: Date | null;
    /** Why the last look failed, or null if it worked. */
    lastError: string | null;
    lastPage: AccountPage | null;
}

const RowSchema = z.object({
    mode: AccountChannelModeSchema,
    last_checked_at: sqlDate.nullable(),
    last_error: z.string().nullable(),
    // A page stored in an older shape is a cache miss, not an error.
    last_page: AccountPageSchema.nullable().catch(null),
});

const OFF: AccountChannelRecord = { mode: 'off', lastCheckedAt: null, lastError: null, lastPage: null };

export async function getAccountChannel(uid: string): Promise<AccountChannelRecord> {
    const [row] = parseRows(
        RowSchema,
        await getSql()`
            SELECT mode, last_checked_at, last_error, last_page FROM account_channel WHERE uid = ${uid}
        `,
    );
    return row
        ? { mode: row.mode, lastCheckedAt: row.last_checked_at, lastError: row.last_error, lastPage: row.last_page }
        : OFF;
}

/** Change the mode, and forget the last look: turning the channel on again looks afresh. */
export async function setAccountChannelMode(uid: string, mode: AccountChannelMode): Promise<void> {
    await getSql()`
        INSERT INTO account_channel (uid, mode) VALUES (${uid}, ${mode})
        ON CONFLICT (uid) DO UPDATE
            SET mode = EXCLUDED.mode, last_checked_at = NULL, last_error = NULL, last_page = NULL
            WHERE account_channel.mode <> EXCLUDED.mode
    `;
}

/** Record a look at the newest page: what it found, or why it couldn't. */
export async function recordAccountCheck(uid: string, outcome: { page: AccountPage } | { error: string }): Promise<void> {
    const page = 'page' in outcome ? JSON.stringify(outcome.page) : null;
    const error = 'error' in outcome ? outcome.error : null;
    await getSql()`
        UPDATE account_channel
        SET last_checked_at = now(), last_error = ${error}, last_page = ${page}::jsonb
        WHERE uid = ${uid} AND mode <> 'off'
    `;
}

/** "Not this one". */
export async function dismissAccountPrompt(uid: string, remoteUri: string): Promise<void> {
    await getSql()`
        INSERT INTO account_channel_dismissals (uid, remote_uri) VALUES (${uid}, ${remoteUri})
        ON CONFLICT DO NOTHING
    `;
}

export async function restoreAccountPrompt(uid: string, remoteUri: string): Promise<void> {
    await getSql()`
        DELETE FROM account_channel_dismissals WHERE uid = ${uid} AND remote_uri = ${remoteUri}
    `;
}

/** Which of `uris` are already decided: dismissed, or a prompt on Vox Pop. */
export async function listDecidedAccountUris(uid: string, uris: readonly string[]): Promise<Set<string>> {
    if (uris.length === 0) return new Set();
    const rows = parseRows(
        z.object({ remote_uri: z.string() }),
        await getSql()`
            SELECT remote_uri FROM account_channel_dismissals
            WHERE uid = ${uid} AND remote_uri = ANY(${[...uris]}::text[])
            UNION
            SELECT remote_uri FROM personal_pds_prompts WHERE remote_uri = ANY(${[...uris]}::text[])
        `,
    );
    return new Set(rows.map((row) => row.remote_uri));
}
