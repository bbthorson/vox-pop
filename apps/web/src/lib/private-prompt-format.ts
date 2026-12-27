import type { PrivatePromptSentView } from 'shared/types/private-prompts';

export type PrivatePromptStatusKey = 'replied' | 'played' | 'opened' | 'unopened';

export interface PrivatePromptStatus {
    key: PrivatePromptStatusKey;
    label: string;
}

/** Display `@handle` (never double-`@`), or a shortened DID when the handle is missing. */
export function formatPrivateRecipient(recipient: { did: string; handle: string | null }): string {
    const trimmed = recipient.handle?.trim();
    if (trimmed) {
        return `@${trimmed.replace(/^@+/, '')}`;
    }
    const did = recipient.did.trim();
    if (did.length <= 24) return did;
    return `${did.slice(0, 14)}…${did.slice(-6)}`;
}

/** Status summary for a sent private prompt. Never reveals blocking. */
export function getPrivatePromptStatus(prompt: PrivatePromptSentView): PrivatePromptStatus {
    if (prompt.reply) return { key: 'replied', label: 'Replied' };
    if (prompt.playedAt) return { key: 'played', label: 'Played' };
    if (prompt.openedAt) return { key: 'opened', label: 'Opened' };
    return { key: 'unopened', label: 'Unopened' };
}
