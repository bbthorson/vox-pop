'use client';

import React from 'react';
import Link from 'next/link';
import { AlertCircle, Lock, Plus } from 'lucide-react';
import type { PrivatePromptSentView } from 'shared/types/private-prompts';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { Button } from '@vox-pop/ui/components/ui/button';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { Skeleton } from '@vox-pop/ui/components/ui/skeleton';
import { formatRelative, tsMs } from '@vox-pop/ui/lib/utils/format-relative';
import { DashboardListRow } from '@/components/layout/DashboardListRow';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { formatPrivateRecipient, getPrivatePromptStatus } from '@/lib/private-prompt-format';

interface PrivatePromptsPanelProps {
    scrollRef?: React.Ref<HTMLDivElement>;
    prompts: PrivatePromptSentView[];
    selectedPromptId: string | null;
    onSelectPrompt: (id: string) => void;
    isLoading: boolean;
    isError: boolean;
    onRetry: () => void;
    hasNextPage: boolean;
    isFetchingNextPage: boolean;
    onLoadMore: () => void;
}

export function PrivatePromptsPanel({
    scrollRef,
    prompts,
    selectedPromptId,
    onSelectPrompt,
    isLoading,
    isError,
    onRetry,
    hasNextPage,
    isFetchingNextPage,
    onLoadMore,
}: PrivatePromptsPanelProps) {
    const newButton = (
        <Button size="sm" variant="outline" asChild>
            <Link href="/prompts/new/private">
                <Plus className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                New
            </Link>
        </Button>
    );

    if (isLoading && prompts.length === 0) {
        return (
            <div className="flex h-full flex-col">
                <PanelHeader title="Private" headingLevel="h1" right={newButton} />
                <div className="space-y-3 p-4" aria-busy="true" aria-label="Loading private prompts">
                    <Skeleton className="h-14 w-full" />
                    <Skeleton className="h-14 w-full" />
                    <Skeleton className="h-14 w-full" />
                </div>
            </div>
        );
    }

    if (isError && prompts.length === 0) {
        return (
            <div className="flex h-full flex-col">
                <PanelHeader title="Private" headingLevel="h1" right={newButton} />
                <div className="flex flex-1 items-center justify-center p-6">
                    <EmptyState
                        icon={AlertCircle}
                        title="Couldn't load private prompts"
                        description="Something went wrong loading the private prompts you sent."
                        action={{ label: 'Try again', onClick: onRetry }}
                    />
                </div>
            </div>
        );
    }

    if (prompts.length === 0) {
        return (
            <div className="flex h-full flex-col">
                <PanelHeader title="Private" headingLevel="h1" right={newButton} />
                <div className="flex flex-1 flex-col items-center justify-center gap-4 p-6">
                    <EmptyState
                        icon={Lock}
                        title="No private prompts yet"
                        description="Record a prompt for one AT Protocol account and share the link directly."
                    />
                    <Button asChild>
                        <Link href="/prompts/new/private">New private prompt</Link>
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className="flex h-full flex-col">
            <PanelHeader title="Private" headingLevel="h1" right={newButton} />
            <div ref={scrollRef} className="flex-1 overflow-y-auto">
                {prompts.map((prompt) => {
                    const recipient = formatPrivateRecipient(prompt.recipient);
                    const status = getPrivatePromptStatus(prompt);
                    const preview = prompt.text.trim() || 'Voice prompt';
                    const relative = formatRelative(prompt.createdAt);
                    return (
                        <DashboardListRow
                            key={prompt.id}
                            isSelected={prompt.id === selectedPromptId}
                            onSelect={() => onSelectPrompt(prompt.id)}
                            testId="private-prompt-row"
                            title={recipient}
                            titleBadges={
                                <Badge variant={status.key === 'replied' ? 'default' : 'secondary'}>
                                    {status.label}
                                </Badge>
                            }
                            metaLine={
                                <span className="flex items-center gap-2 min-w-0">
                                    <span className="truncate">{preview}</span>
                                    {relative && (
                                        <>
                                            <span aria-hidden="true">·</span>
                                            <span
                                                className="shrink-0"
                                                title={new Date(tsMs(prompt.createdAt)).toISOString()}
                                                suppressHydrationWarning
                                            >
                                                {relative}
                                            </span>
                                        </>
                                    )}
                                </span>
                            }
                        />
                    );
                })}
                {hasNextPage && (
                    <div className="flex justify-center p-4">
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            isLoading={isFetchingNextPage}
                            disabled={isFetchingNextPage}
                            onClick={onLoadMore}
                        >
                            Load more
                        </Button>
                    </div>
                )}
            </div>
        </div>
    );
}
