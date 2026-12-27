'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, Lock, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { PrivatePromptSentView } from 'shared/types/private-prompts';
import { AudioDot, DOT_SIZE } from '@vox-pop/brand-ui';
import { Badge } from '@vox-pop/ui/components/ui/badge';
import { Button } from '@vox-pop/ui/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@vox-pop/ui/components/ui/dialog';
import { EmptyState } from '@vox-pop/ui/components/ui/EmptyState';
import { IconButton } from '@vox-pop/ui/components/ui/icon-button';
import { Input } from '@vox-pop/ui/components/ui/input';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { DetailPaneSkeleton } from '@/components/layout/PaneSkeleton';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { PaneSection } from '@/components/layout/PaneSection';
import { TIMING } from '@/config/timing';
import { formatPrivateRecipient, getPrivatePromptStatus } from '@/lib/private-prompt-format';
import { copyText, type ShareOutcome } from '@/lib/prompt-share';

interface PrivatePromptDetailPanelProps {
    prompt: PrivatePromptSentView | null;
    isLoading?: boolean;
    onBack: () => void;
    onDeleted: () => void;
}

function formatTimestamp(iso: string): string {
    return new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
    });
}

export function PrivatePromptDetailPanel({
    prompt,
    isLoading = false,
    onBack,
    onDeleted,
}: PrivatePromptDetailPanelProps) {
    const queryClient = useQueryClient();
    const authenticatedApi = useAuthenticatedApi();

    const [copyState, setCopyState] = useState<'idle' | ShareOutcome>('idle');
    const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);

    useEffect(() => {
        return () => {
            if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
        };
    }, []);

    if (isLoading) {
        return <DetailPaneSkeleton />;
    }

    if (!prompt) {
        return (
            <div className="flex h-full items-center justify-center p-8">
                <EmptyState
                    icon={Lock}
                    title="Select a private prompt"
                    description="Choose a prompt you sent to listen, copy its link, or take it back."
                />
            </div>
        );
    }

    const recipientLabel = formatPrivateRecipient(prompt.recipient);
    const status = getPrivatePromptStatus(prompt);

    const refreshAudio = () => {
        void queryClient.invalidateQueries({ queryKey: ['private-prompts'] });
        void queryClient.invalidateQueries({ queryKey: ['private-prompt', prompt.id] });
    };

    const handleCopy = async () => {
        const outcome = await copyText(prompt.link);
        setCopyState(outcome);
        if (outcome === 'error') toast.error('Could not copy link. Select it and copy manually.');
        if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = setTimeout(() => setCopyState('idle'), TIMING.TOAST_RESET);
    };

    const handleDelete = async () => {
        if (isDeleting) return;
        setIsDeleting(true);
        try {
            await authenticatedApi.deleteData(`/private-prompts/${encodeURIComponent(prompt.id)}`);
            void queryClient.invalidateQueries({ queryKey: ['private-prompts'] });
            queryClient.removeQueries({ queryKey: ['private-prompt', prompt.id] });
            setDeleteOpen(false);
            toast.success('Private prompt deleted');
            onDeleted();
        } catch (err: unknown) {
            toast.error(err instanceof Error ? err.message : 'Could not delete private prompt.');
        } finally {
            setIsDeleting(false);
        }
    };

    const timeline = [
        { label: 'Sent', value: formatTimestamp(prompt.createdAt), done: true },
        {
            label: 'Opened',
            value: prompt.openedAt
                ? formatTimestamp(prompt.openedAt)
                : prompt.expiresAt
                  ? `Not opened yet · expires ${formatTimestamp(prompt.expiresAt)}`
                  : 'Not opened yet',
            done: !!prompt.openedAt,
        },
        {
            label: 'Played',
            value: prompt.playedAt ? formatTimestamp(prompt.playedAt) : 'Not played yet',
            done: !!prompt.playedAt,
        },
        {
            label: 'Replied',
            value: prompt.reply ? formatTimestamp(prompt.reply.createdAt) : 'No reply yet',
            done: !!prompt.reply,
        },
    ];

    return (
        <div className="flex h-full flex-col">
            <PanelHeader
                title={recipientLabel}
                titleAs="instance"
                left={
                    <IconButton onClick={onBack} className="-ml-1.5 md:hidden" aria-label="Back to private prompts">
                        <ArrowLeft />
                    </IconButton>
                }
                right={
                    <>
                        <IconButton
                            onClick={() => void handleCopy()}
                            aria-label={copyState === 'copied' ? 'Link copied' : 'Copy private link'}
                            title="Copy link"
                        >
                            {copyState === 'copied' ? <Check /> : <Copy />}
                        </IconButton>
                        <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
                            <DialogTrigger asChild>
                                <IconButton aria-label="Delete private prompt" title="Take back and delete">
                                    <Trash2 />
                                </IconButton>
                            </DialogTrigger>
                            <DialogContent className="sm:max-w-md">
                                <DialogHeader>
                                    <DialogTitle>Take back this private prompt?</DialogTitle>
                                    <DialogDescription>
                                        This permanently deletes the prompt and any reply to it. The link will stop
                                        working right away.
                                    </DialogDescription>
                                </DialogHeader>
                                <DialogFooter>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        disabled={isDeleting}
                                        onClick={() => setDeleteOpen(false)}
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="destructive"
                                        isLoading={isDeleting}
                                        disabled={isDeleting}
                                        onClick={() => void handleDelete()}
                                    >
                                        {isDeleting ? 'Deleting…' : 'Delete prompt'}
                                    </Button>
                                </DialogFooter>
                            </DialogContent>
                        </Dialog>
                    </>
                }
            />

            <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
                <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl font-semibold">{recipientLabel}</h2>
                    <Badge variant={status.key === 'replied' ? 'default' : 'secondary'}>{status.label}</Badge>
                </div>

                <PaneSection title="Private link">
                    <div className="flex gap-2">
                        <Input
                            readOnly
                            value={prompt.link}
                            aria-label="Private link"
                            onFocus={(e) => e.currentTarget.select()}
                            className="font-mono text-xs"
                        />
                        <Button type="button" variant="outline" className="shrink-0" onClick={() => void handleCopy()}>
                            {copyState === 'copied' ? (
                                <>
                                    <Check className="mr-2 h-4 w-4" aria-hidden="true" />
                                    Copied
                                </>
                            ) : (
                                <>
                                    <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
                                    Copy link
                                </>
                            )}
                        </Button>
                    </div>
                    <p className="sr-only" role="status" aria-live="polite">
                        {copyState === 'copied'
                            ? 'Private link copied to clipboard.'
                            : copyState === 'error'
                              ? 'Could not copy. Select the link and copy it manually.'
                              : ''}
                    </p>
                </PaneSection>

                <PaneSection title="Your prompt">
                    <div className="space-y-4">
                        {prompt.text.trim() && (
                            <p className="whitespace-pre-line text-sm text-muted-foreground">{prompt.text}</p>
                        )}
                        {prompt.recording?.audioUrl && (
                            <div className="flex flex-col items-center py-2">
                                <AudioDot
                                    className={DOT_SIZE.panel}
                                    audioUrl={prompt.recording.audioUrl}
                                    durationMs={prompt.recording.durationMs}
                                    subject={`your private prompt to ${recipientLabel}`}
                                    onPlaybackError={(msg) => {
                                        if (msg) refreshAudio();
                                    }}
                                />
                            </div>
                        )}
                        {!prompt.transcribe ? (
                            <p className="text-sm text-muted-foreground">Transcription is off for this prompt.</p>
                        ) : prompt.recording?.transcript ? (
                            <p className="rounded-lg bg-muted/50 p-3 text-sm leading-relaxed text-foreground">
                                {prompt.recording.transcript}
                            </p>
                        ) : null}
                    </div>
                </PaneSection>

                <PaneSection title="Reply">
                    {prompt.reply ? (
                        <div className="space-y-4">
                            <p className="text-xs text-muted-foreground">
                                Received {formatTimestamp(prompt.reply.createdAt)}
                            </p>
                            <div className="flex flex-col items-center py-2">
                                <AudioDot
                                    className={DOT_SIZE.panel}
                                    audioUrl={prompt.reply.audioUrl}
                                    durationMs={prompt.reply.durationMs}
                                    subject={`reply from ${recipientLabel}`}
                                    onPlaybackError={(msg) => {
                                        if (msg) refreshAudio();
                                    }}
                                />
                            </div>
                            {prompt.reply.transcript && (
                                <p className="rounded-lg bg-muted/50 p-3 text-sm leading-relaxed text-foreground">
                                    {prompt.reply.transcript}
                                </p>
                            )}
                        </div>
                    ) : (
                        <p className="text-sm text-muted-foreground">No reply yet.</p>
                    )}
                </PaneSection>

                <PaneSection title="Status">
                    <ol className="space-y-2 text-sm">
                        {timeline.map((step) => (
                            <li key={step.label} className="flex items-baseline justify-between gap-4">
                                <span className={step.done ? 'font-medium text-foreground' : 'text-muted-foreground'}>
                                    {step.label}
                                </span>
                                <span className="text-right text-xs text-muted-foreground tabular-nums">
                                    {step.value}
                                </span>
                            </li>
                        ))}
                    </ol>
                </PaneSection>
            </div>
        </div>
    );
}
