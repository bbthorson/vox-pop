import type { AccountPromptPage } from 'shared/types/channels';
import { listAccountPrompts } from './account-repo.js';
import { logger } from './logger.js';
import { getAccountChannel, listDecidedAccountUris, recordAccountCheck } from './ports/bindings.js';

/** How long one look at an account lasts (`specs/future/account-channel.md` § 3.5). */
const CHECK_INTERVAL_MS = 5 * 60 * 1000;

export type AccountPromptsResult =
    | { ok: true; page: AccountPromptPage }
    | { ok: false; reason: 'off' | 'unreachable' };

/**
 * The prompts in `did`'s account that `uid` hasn't decided on.
 *
 * The newest page is read from the account at most every five minutes, unless
 * `refresh` asks for a look now, and answered from the last read in between. A
 * failed look is remembered the same way, and reported as a failure each time.
 * Older pages are always read, because nobody asks for one without pressing a
 * button.
 */
export async function findAccountPrompts(
    uid: string,
    did: string,
    opts: { cursor?: string; refresh?: boolean },
): Promise<AccountPromptsResult> {
    const channel = await getAccountChannel(uid);
    if (channel.mode === 'off') return { ok: false, reason: 'off' };
    if (opts.cursor) return read(uid, did, opts.cursor);

    const { lastCheckedAt, lastError, lastPage } = channel;
    const recent = lastCheckedAt !== null && Date.now() - lastCheckedAt.getTime() < CHECK_INTERVAL_MS;
    if (recent && !opts.refresh) {
        if (lastError) return { ok: false, reason: 'unreachable' };
        if (lastPage?.did === did) return undecided(uid, lastPage);
    }
    return read(uid, did);
}

async function read(uid: string, did: string, cursor?: string): Promise<AccountPromptsResult> {
    const found = await listAccountPrompts(did, cursor);
    if (!found.ok) {
        logger.warn({ did, reason: found.reason }, '[account-channel] could not read the account');
        if (cursor === undefined) await recordAccountCheck(uid, { error: found.reason });
        return { ok: false, reason: 'unreachable' };
    }
    if (cursor === undefined) await recordAccountCheck(uid, { page: { did, ...found.value } });
    logger.info({ did, count: found.value.items.length }, '[account-channel] read the account');
    return undecided(uid, found.value);
}

async function undecided(uid: string, page: AccountPromptPage): Promise<AccountPromptsResult> {
    const decided = await listDecidedAccountUris(uid, page.items.map((item) => item.uri));
    return {
        ok: true,
        page: { items: page.items.filter((item) => !decided.has(item.uri)), nextCursor: page.nextCursor },
    };
}
