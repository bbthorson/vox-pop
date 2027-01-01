'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useAccountChannel, useAccountPrompts } from '@/hooks/use-account-channel';

/**
 * "2 prompts on your account aren't collecting replies", above the prompt list
 * (`specs/future/account-channel.md` § 4). Only there when there is something to
 * decide: with the channel off, nothing found, or the account unreachable, it
 * renders nothing. Settings is where a failure is explained.
 */
export function AccountPromptsStrip() {
    const { data: channel } = useAccountChannel();
    const { data, isError } = useAccountPrompts(channel?.mode === 'ask');
    const count = data?.pages.flatMap((page) => page.items).filter((item) => !item.blocked).length ?? 0;
    if (isError || count === 0) return null;

    return (
        <Link
            href="/settings/your-pds"
            className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 bg-muted/40 px-4 py-2 text-sm text-foreground transition-colors hover:bg-muted"
        >
            {count === 1
                ? "1 prompt on your account isn't collecting replies."
                : `${count} prompts on your account aren't collecting replies.`}
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Link>
    );
}
