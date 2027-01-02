'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, Check, Copy, Lock } from 'lucide-react';
import { toast } from 'sonner';
import { z } from 'zod';
import {
    EditorialDisplay,
    EditorialLede,
    EditorialMeta,
    RecordingContent,
    type RecordPhase,
} from '@vox-pop/brand-ui';
import { Alert, AlertDescription, AlertTitle } from '@vox-pop/ui/components/ui/alert';
import { Button } from '@vox-pop/ui/components/ui/button';
import { CharacterCount, Field } from '@vox-pop/ui/components/ui/field';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { cn } from '@vox-pop/ui/lib/utils';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { PROMPT_MAX_DURATION_MS } from 'shared/types/audio-limits';
import { PRIVATE_PROMPT_EXPIRY_DAYS } from 'shared/types/private-prompts';
import { TIMING } from '@/config/timing';
import { copyText, type ShareOutcome } from '@/lib/prompt-share';

const LIMIT_SECONDS = Math.round(PROMPT_MAX_DURATION_MS / 1000);
const WARN_SECONDS = 10;
const NOTE_MAX_LENGTH = 3000;

const CreatePrivatePromptResponseSchema = z.object({
    success: z.boolean(),
    data: z.object({ id: z.string(), link: z.string() }).optional(),
    error: z.object({ message: z.string().optional(), code: z.string().optional() }).optional(),
});

function formatClock(totalSeconds: number): string {
    const s = Math.max(0, Math.floor(totalSeconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

interface CreatePrivatePromptFormProps {
    initialRecipient?: string;
}

export default function CreatePrivatePromptForm({ initialRecipient }: CreatePrivatePromptFormProps) {
    const authenticatedApi = useAuthenticatedApi();
    const queryClient = useQueryClient();

    const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
    const [recipient, setRecipient] = useState(() => initialRecipient?.trim() ?? '');
    const [text, setText] = useState('');
    const [transcribe, setTranscribe] = useState(true);

    const [isRecording, setIsRecording] = useState(false);
    const [recordPhase, setRecordPhase] = useState<RecordPhase>('idle');
    const [recordingSeconds, setRecordingSeconds] = useState(0);
    const longestSecondsRef = useRef(0);
    const [hitLimit, setHitLimit] = useState(false);
    const [permissionError, setPermissionError] = useState<string | null>(null);
    const [recorderNotice, setRecorderNotice] = useState<string | null>(null);

    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [recipientError, setRecipientError] = useState<string | null>(null);
    const recipientInputRef = useRef<HTMLInputElement>(null);

    // Kept intact across failed retries so a retry cannot create a duplicate prompt.
    // Cleared whenever any payload field changes, on discard, or on "Send another".
    const idempotencyKeyRef = useRef<string | null>(null);

    const [created, setCreated] = useState<{ id: string; link: string } | null>(null);
    const [copyState, setCopyState] = useState<'idle' | ShareOutcome>('idle');
    const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => {
        return () => {
            if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
        };
    }, []);

    useEffect(() => {
        const handleBeforeUnload = (e: BeforeUnloadEvent) => {
            if (created) return;
            if (audioBlob || text.trim().length > 0) {
                e.preventDefault();
                e.returnValue = '';
            }
        };
        window.addEventListener('beforeunload', handleBeforeUnload);
        return () => window.removeEventListener('beforeunload', handleBeforeUnload);
    }, [audioBlob, text, created]);

    const handleRecordingSeconds = useCallback((seconds: number) => {
        setRecordingSeconds(seconds);
        if (seconds > longestSecondsRef.current) longestSecondsRef.current = seconds;
    }, []);

    const handleCopyLink = async () => {
        if (!created) return;
        const outcome = await copyText(created.link);
        setCopyState(outcome);
        if (outcome === 'error') {
            toast.error('Could not copy link. Select it and copy manually.');
        }
        if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = setTimeout(() => setCopyState('idle'), TIMING.TOAST_RESET);
    };

    const handleSendAnother = () => {
        idempotencyKeyRef.current = null;
        setCreated(null);
        setCopyState('idle');
        setAudioBlob(null);
        setRecipient('');
        setText('');
        setTranscribe(true);
        setSubmitError(null);
        setRecipientError(null);
        setHitLimit(false);
        setPermissionError(null);
        setRecorderNotice(null);
        longestSecondsRef.current = 0;
        setRecordingSeconds(0);
    };

    const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (isSubmitting || isRecording) return;

        const trimmedRecipient = recipient.trim();
        if (!trimmedRecipient) {
            setRecipientError('Enter an AT Protocol handle or DID.');
            recipientInputRef.current?.focus();
            return;
        }
        if (!audioBlob) {
            setSubmitError('Record a voice prompt before creating the link.');
            return;
        }

        setIsSubmitting(true);
        setSubmitError(null);
        setRecipientError(null);

        if (!idempotencyKeyRef.current) {
            idempotencyKeyRef.current = crypto.randomUUID();
        }
        const key = idempotencyKeyRef.current;

        const ext = audioBlob.type.includes('mp4') || audioBlob.type.includes('m4a') ? 'm4a' : 'webm';
        const form = new FormData();
        form.set('file', audioBlob, `private-prompt.${ext}`);
        form.set('recipient', trimmedRecipient);
        form.set('text', text.trim());
        form.set('transcribe', transcribe ? 'true' : 'false');
        if (longestSecondsRef.current > 0) {
            form.set('durationMs', String(Math.round(longestSecondsRef.current * 1000)));
        }

        try {
            const res = await authenticatedApi.raw('/private-prompts', {
                method: 'POST',
                headers: { 'Idempotency-Key': key },
                body: form,
            });
            const rawBody = await res.json().catch(() => null);
            const parsed = CreatePrivatePromptResponseSchema.safeParse(rawBody);

            if (!res.ok || !parsed.success || !parsed.data.success || !parsed.data.data) {
                const code = parsed.success ? parsed.data.error?.code : undefined;
                const serverMessage = parsed.success ? parsed.data.error?.message : undefined;
                if (code === 'RECIPIENT_NOT_FOUND') {
                    setRecipientError("We couldn't find that AT Protocol account. Check the handle or DID.");
                    recipientInputRef.current?.focus();
                } else if (res.status === 409 && code === 'AUDIO_ALREADY_USED') {
                    setSubmitError('This audio file was already used. Re-record a fresh take to send it privately.');
                } else if (res.status === 409 && code === 'conflict') {
                    setSubmitError('This prompt is still being created. Please wait a moment and try again.');
                } else if (res.status === 429) {
                    setSubmitError(
                        serverMessage || 'You reached the daily limit for private prompts. Try again tomorrow.',
                    );
                } else if (res.status === 400) {
                    setSubmitError(serverMessage || 'Check the recipient and recording, then try again.');
                } else {
                    setSubmitError('Could not create the private prompt right now. Please try again.');
                }
                return;
            }

            idempotencyKeyRef.current = null;
            setCreated(parsed.data.data);
            void queryClient.invalidateQueries({ queryKey: ['private-prompts'] });
        } catch {
            setSubmitError('Could not create the private prompt right now. Please try again.');
        } finally {
            setIsSubmitting(false);
        }
    };

    if (created) {
        const sentHref = `/?tab=prompts&promptScope=private&privatePromptId=${encodeURIComponent(created.id)}`;
        return (
            <div className="mx-auto w-full max-w-lg space-y-6 px-4 py-8" data-testid="private-prompt-created">
                <header className="space-y-2 text-center">
                    <EditorialMeta as="p" className="inline-flex items-center justify-center gap-1.5 text-primary-ink">
                        <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                        Private prompt ready
                    </EditorialMeta>
                    <EditorialDisplay as="h1" size="compact">
                        Share this link
                    </EditorialDisplay>
                    <EditorialLede className="text-sm md:text-base">
                        Vox Pop never contacts the recipient. Send this link directly to them — only their AT Protocol
                        account can open it.
                    </EditorialLede>
                </header>

                <Field label="Private link" htmlFor="created-private-link">
                    <div className="flex gap-2">
                        <Input
                            id="created-private-link"
                            readOnly
                            value={created.link}
                            onFocus={(e) => e.currentTarget.select()}
                            className="font-mono text-xs"
                            data-testid="created-private-link-input"
                        />
                        <Button
                            type="button"
                            onClick={() => void handleCopyLink()}
                            className="shrink-0"
                            data-testid="copy-private-link-button"
                        >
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
                </Field>

                <p className="sr-only" role="status" aria-live="polite">
                    {copyState === 'copied'
                        ? 'Private link copied to clipboard.'
                        : copyState === 'error'
                          ? 'Could not copy. Select the link and copy it manually.'
                          : ''}
                </p>

                <Notice tone="neutral" icon={<Lock aria-hidden="true" />} title="Unopened prompts expire">
                    If they never open it, it is deleted automatically after {PRIVATE_PROMPT_EXPIRY_DAYS} days. You can
                    also take it back at any time from your Sent list.
                </Notice>

                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    <Button variant="outline" asChild>
                        <Link href={sentHref}>View in Sent</Link>
                    </Button>
                    <Button type="button" variant="ghost" onClick={handleSendAnother}>
                        Send another
                    </Button>
                </div>
            </div>
        );
    }

    const secondsLeft = Math.max(0, LIMIT_SECONDS - recordingSeconds);
    const canSubmit = !!audioBlob && recipient.trim().length > 0 && !isSubmitting && !isRecording;

    return (
        <form
            onSubmit={handleSubmit}
            noValidate
            className="mx-auto w-full max-w-lg space-y-6 px-4 py-8"
            data-testid="create-private-prompt-form"
        >
            <div>
                <Link
                    href="/?tab=prompts&promptScope=private"
                    className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                >
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                    Back to Private prompts
                </Link>
            </div>

            <header className="flex flex-col items-center gap-1 text-center">
                <EditorialMeta as="p" className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    One-to-one voice prompt
                </EditorialMeta>
                <EditorialDisplay as="h1" size="compact">
                    New private prompt
                </EditorialDisplay>
                <EditorialLede className="text-sm md:text-base">
                    Record a prompt for one AT Protocol account. Only the two of you can play it or the reply.
                </EditorialLede>
            </header>

            {submitError && (
                <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertTitle>Could not create prompt</AlertTitle>
                    <AlertDescription>{submitError}</AlertDescription>
                </Alert>
            )}
            {permissionError && (
                <Alert variant="destructive">
                    <AlertCircle className="h-4 w-4" />
                    <AlertTitle>Microphone access denied</AlertTitle>
                    <AlertDescription>{permissionError}</AlertDescription>
                </Alert>
            )}
            {hitLimit && recordPhase === 'review' && !recorderNotice && (
                <Alert>
                    <AlertCircle className="h-4 w-4" />
                    <AlertTitle>Recording stopped at {formatClock(LIMIT_SECONDS)}</AlertTitle>
                    <AlertDescription>
                        That is the longest a prompt can be. Listen back or re-record a shorter take.
                    </AlertDescription>
                </Alert>
            )}
            {recorderNotice && (
                <Alert>
                    <AlertCircle className="h-4 w-4" />
                    <AlertTitle>Recording stopped</AlertTitle>
                    <AlertDescription>{recorderNotice}</AlertDescription>
                </Alert>
            )}

            <div className="flex flex-col items-center gap-4 py-2">
                <RecordingContent
                    maxDurationMs={PROMPT_MAX_DURATION_MS}
                    dotClassName="size-48 sm:size-56"
                    dotTone="primary"
                    discardStyle="rerecord"
                    hasRecording={!!audioBlob}
                    audioBlob={audioBlob}
                    onRecordingComplete={(blob) => {
                        idempotencyKeyRef.current = null;
                        setAudioBlob(blob);
                        setSubmitError(null);
                    }}
                    onDiscard={() => {
                        idempotencyKeyRef.current = null;
                        setAudioBlob(null);
                        setSubmitError(null);
                        setHitLimit(false);
                        longestSecondsRef.current = 0;
                        setRecordingSeconds(0);
                    }}
                    onRecordingStatusChange={(recording) => {
                        setIsRecording(recording);
                        if (recording) {
                            longestSecondsRef.current = 0;
                            setHitLimit(false);
                            setSubmitError(null);
                        } else {
                            setHitLimit(longestSecondsRef.current >= LIMIT_SECONDS - 1);
                        }
                    }}
                    onRecordingSecondsChange={handleRecordingSeconds}
                    onPermissionError={setPermissionError}
                    onNotice={setRecorderNotice}
                    onPhaseChange={setRecordPhase}
                />
                <div className="space-y-1 text-center">
                    {recordPhase === 'recording' && (
                        <p
                            aria-hidden="true"
                            className={cn(
                                'font-mono text-sm tabular-nums',
                                secondsLeft <= WARN_SECONDS ? 'text-primary-ink' : 'text-muted-foreground',
                            )}
                        >
                            {formatClock(recordingSeconds)} / {formatClock(LIMIT_SECONDS)}
                        </p>
                    )}
                    <EditorialMeta as="p" aria-live="polite">
                        {recordPhase === 'recording'
                            ? secondsLeft <= WARN_SECONDS
                                ? `Almost out of time. Recording stops at ${formatClock(LIMIT_SECONDS)}.`
                                : 'Speak clearly. Tap to stop.'
                            : recordPhase === 'review'
                              ? 'Listen back, re-record, or fill out the details below.'
                              : 'Tap to record your private prompt.'}
                    </EditorialMeta>
                </div>
            </div>

            <div className="space-y-6">
                <Field
                    label="Recipient (AT Protocol handle or DID)"
                    htmlFor="private-recipient"
                    help="They do not need a Vox Pop account — only the AT Protocol account you name here."
                    error={recipientError ?? undefined}
                >
                    <Input
                        ref={recipientInputRef}
                        id="private-recipient"
                        name="recipient"
                        type="text"
                        inputMode="url"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        enterKeyHint="next"
                        placeholder="alice.bsky.social"
                        value={recipient}
                        onChange={(e) => {
                            idempotencyKeyRef.current = null;
                            setRecipient(e.target.value);
                            if (recipientError) setRecipientError(null);
                            if (submitError) setSubmitError(null);
                        }}
                        required
                        aria-invalid={recipientError ? true : undefined}
                        className={cn(recipientError && 'border-destructive focus-visible:ring-destructive')}
                        data-testid="private-recipient-input"
                    />
                </Field>

                <Field
                    label="Note or question"
                    htmlFor="private-note"
                    optional
                    help={<CharacterCount value={text} max={NOTE_MAX_LENGTH} />}
                >
                    <Textarea
                        id="private-note"
                        name="text"
                        value={text}
                        onChange={(e) => {
                            idempotencyKeyRef.current = null;
                            setText(e.target.value);
                        }}
                        placeholder="Add context for your recipient…"
                        maxLength={NOTE_MAX_LENGTH}
                        rows={3}
                        data-testid="private-note-input"
                    />
                </Field>

                <label className="flex cursor-pointer items-start gap-3">
                    <input
                        type="checkbox"
                        checked={transcribe}
                        onChange={(e) => {
                            idempotencyKeyRef.current = null;
                            setTranscribe(e.target.checked);
                        }}
                        className="mt-1 h-4 w-4 rounded border-input accent-primary"
                        data-testid="private-transcribe-input"
                    />
                    <div>
                        <p className="text-sm font-medium text-foreground">Transcribe both recordings</p>
                        <p className="text-xs text-muted-foreground">
                            Applies to this prompt and the reply together. Uncheck to skip transcription for both.
                        </p>
                    </div>
                </label>

                <Notice tone="neutral" icon={<Lock aria-hidden="true" />} title="How privacy works">
                    Only you and this AT Protocol account can open the link. Vox Pop never contacts them — you share the
                    link yourself. Unopened prompts are deleted after {PRIVATE_PROMPT_EXPIRY_DAYS} days. Audio is{' '}
                    <strong>not end-to-end encrypted</strong>; Vox Pop and Antiphony can technically access it to store
                    and process it.
                </Notice>

                <Button
                    type="submit"
                    className="h-12 w-full text-base"
                    isLoading={isSubmitting}
                    disabled={!canSubmit}
                    data-testid="private-submit-button"
                >
                    {isSubmitting ? 'Creating link…' : 'Create private prompt'}
                </Button>
            </div>
        </form>
    );
}
