import type { ProfileView } from 'shared/types/views';
import type { VerifiedSession } from './identity/ports.js';
import { canAccessDidPrivatePrompt } from './off-protocol-identity.js';
import {
    getAccountBlock,
    getLinkedDid,
    getPrivatePrompt,
    getPrivatePromptByToken,
    isPrivatePromptSenderBlocked,
    loadUserProfile,
    type PrivatePrompt,
} from './ports/bindings.js';

/**
 * Who may see a private prompt (`docs/decisions/private-prompts.md`). Every
 * route under `/api/v1/private-prompts` asks one of the functions here, on every
 * request, and nothing else decides it.
 *
 * - **The author**, by account.
 * - **The recipient**: whoever holds a `did_authenticated` session for the
 *   account whose linked AT Protocol DID the prompt names. Not their handle
 *   (which can change hands), and never an `sms_verified` responder session
 *   (`docs/decisions/off-protocol-identity.md`).
 *
 * Each answers null for every refusal and never says which: no such prompt,
 * taken back, run out, someone else's, blocked, insufficient session confidence,
 * or the sender's account is closed. Routes turn null into one 404, so a
 * stranger with a real link learns nothing that a made-up link would not have
 * told them.
 */

/** A prompt is only as reachable as its author: a closed account reaches nobody. */
async function activeAuthor(prompt: PrivatePrompt): Promise<ProfileView | null> {
    const [profile, block] = await Promise.all([
        loadUserProfile(prompt.authorUid),
        getAccountBlock(prompt.authorUid),
    ]);
    return block ? null : profile;
}

/** Nobody opened it in time. The hourly sweep deletes it; until then it is already gone. */
function hasExpired(prompt: PrivatePrompt): boolean {
    return prompt.openedAt === null && prompt.expiresAt.getTime() <= Date.now();
}

/** The prompt, if `uid` sent it. */
export async function findSentPrompt(uid: string, postId: string): Promise<PrivatePrompt | null> {
    const prompt = await getPrivatePrompt(postId);
    return prompt?.authorUid === uid ? prompt : null;
}

export interface LinkedPrompt {
    prompt: PrivatePrompt;
    author: ProfileView;
}

/**
 * The prompt behind a link, for someone who has not said who they are. Callers
 * may tell them who it is from and nothing else.
 */
export async function findPromptByLink(token: string): Promise<LinkedPrompt | null> {
    const prompt = await getPrivatePromptByToken(token);
    if (!prompt || hasExpired(prompt)) return null;
    const author = await activeAuthor(prompt);
    return author ? { prompt, author } : null;
}

/**
 * The prompt behind a link, if the caller holds a `did_authenticated` session
 * for the account whose linked DID the prompt names.
 */
export async function findReceivedPrompt(
    session: VerifiedSession,
    token: string,
): Promise<LinkedPrompt | null> {
    const [found, viewerDid] = await Promise.all([findPromptByLink(token), getLinkedDid(session.uid)]);
    if (!found) return null;
    if (!canAccessDidPrivatePrompt(session, found.prompt.recipientDid, viewerDid)) return null;
    if (await isPrivatePromptSenderBlocked(found.prompt.recipientDid, found.prompt.authorUid)) return null;
    return found;
}
