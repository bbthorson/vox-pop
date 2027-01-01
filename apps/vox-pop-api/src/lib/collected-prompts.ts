import { isOverPromptLimit } from 'shared/types/audio-limits';
import type { RemotePostView } from 'shared/types/remote-posts';
import { logger } from './logger.js';
import {
    setPersonalPdsPromptStopped,
    setPromptStatus,
    type PersonalPdsPromptRecord,
    type StoppedBecause,
} from './ports/bindings.js';

/**
 * Prompts collected from the creator's own account
 * (`specs/future/account-channel.md`), once Antiphony has them.
 */

/** Archive the prompt, and keep the reason for its creator. Existing replies stay. */
export async function stopCollecting(postId: string, because: StoppedBecause): Promise<void> {
    await setPersonalPdsPromptStopped(postId, because);
    await setPromptStatus(postId, 'archived');
    logger.info({ postId, because }, '[collected-prompts] stopped collecting');
}

/**
 * Hold a collected prompt to the length limit (§ 3.4). The record's duration is
 * only the other app's claim. Antiphony measures the audio when it trims it, so
 * `view` counts only once that is done. An edit trims again, so a shorter
 * version lifts the block; the creator starts collecting again themselves.
 */
export async function enforceCollectedLength(prompt: PersonalPdsPromptRecord, view: RemotePostView): Promise<void> {
    const trim = view.embed?.processing?.trim;
    const durationMs = view.embed?.durationMs;
    if (trim !== 'ready' || durationMs === undefined) {
        if (trim !== 'pending') {
            logger.warn({ postId: prompt.postId, trim }, '[collected-prompts] prompt was not measured');
        }
        return;
    }
    if (isOverPromptLimit(durationMs)) {
        await stopCollecting(prompt.postId, 'too-long');
    } else if (prompt.fromAccount?.stoppedBecause === 'too-long') {
        await setPersonalPdsPromptStopped(prompt.postId, null);
    }
}
