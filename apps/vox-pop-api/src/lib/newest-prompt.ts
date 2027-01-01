import type { Context } from 'hono';
import { listAuthorPrompts } from './personal-pds-prompts.js';
import type { AntiphonyPostView } from './antiphony-post-view.js';

/**
 * The newest prompt `uid` recorded that callers may be sent to, or null.
 *
 * Never one collected from their own account: publishing in another app must
 * not change the greeting (`specs/future/account-channel.md` § 3.6).
 *
 * Asks for a page rather than one post: the newest may be a private prompt,
 * which `listAuthorPrompts` leaves out, and a page of one would then come back
 * empty for a creator who has plenty of ordinary prompts.
 */
export async function newestPrompt(c: Context, uid: string): Promise<AntiphonyPostView | null> {
    const page = await listAuthorPrompts(c, uid, { limit: 25, excludeFromAccount: true });
    return page.ok ? (page.data?.items[0] ?? null) : null;
}
