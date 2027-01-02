import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import { AlertCircle, Flag, Loader2, Lock, RefreshCw, ShieldBan, Trash2 } from 'lucide-react';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';
import { api, ApiError } from '@vox-pop/bff-client/client';
import {
    AudioDot,
    DOT_SIZE,
    EditorialDisplay,
    EditorialLede,
    EditorialMeta,
    MotionProviderMax,
    RecordingContent,
    type RecordPhase,
} from '@vox-pop/brand-ui';
import { setAudioSessionType } from '@vox-pop/brand-ui/audio-session';
import { Alert, AlertDescription, AlertTitle } from '@vox-pop/ui/components/ui/alert';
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
import ErrorBoundary from '@vox-pop/ui/components/ui/error-boundary';
import { MetaLabel } from '@vox-pop/ui/components/ui/meta-label';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { Textarea } from '@vox-pop/ui/components/ui/textarea';
import { cn } from '@vox-pop/ui/lib/utils';
import { useAuthAdapter, useAuthState } from '@vox-pop/web-auth/components/auth/auth-adapter-scope';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { REPLY_MAX_DURATION_MS } from 'shared/types/audio-limits';
import {
    PrivatePromptReceivedViewSchema,
    PrivatePromptSenderSchema,
    type PrivatePromptReceivedView,
    type PrivatePromptSender,
} from 'shared/types/private-prompts';
import {
    REPORT_DETAILS_MAX_LENGTH,
    REPORT_REASONS,
    REPORT_REASON_LABELS,
    type ReportReason,
} from 'shared/types/reports';
import { z } from 'zod';
import AuthenticatedProviders from '@/components/layout/AuthenticatedProviders';
import { finishAtprotoSignIn, startAtprotoSignIn, takeAtprotoReturn } from '@/lib/atproto-responder';
import { EditorialNotice, EDITORIAL_NOTICE_ACTION_CLASS } from './EditorialNotice';
import { PrivatePromptUnavailableNotice } from './PrivatePromptUnavailableNotice';
import { PLATE_CLASS } from '@vox-pop/design-tokens/classes';

const SenderResponseSchema = z.object({ sender: PrivatePromptSenderSchema });
const ReplyResponseSchema = z.object({
    success: z.boolean(),
    data: z.object({ id: z.string() }).optional(),
    error: z.object({ message: z.string().optional(), code: z.string().optional() }).optional(),
});

const LIMIT_SECONDS = Math.round(REPLY_MAX_DURATION_MS / 1000);
const WARN_SECONDS = 15;

function formatClock(totalSeconds: number): string {
    const s = Math.max(0, Math.floor(totalSeconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatDuration(ms: number): string {
    return formatClock(Math.round(ms / 1000));
}

function describePrivateAtprotoError(reason: string): string {
    switch (reason) {
        case 'handle_not_found':
            return "We couldn't find that AT Protocol account. Check the handle, e.g. you.bsky.social.";
        case 'rate_limited':
            return 'Too many sign-in attempts. Wait a minute and try again.';
        case 'callback_failed':
            return 'Sign-in was cancelled or did not finish. Try again with your AT Protocol account.';
        case 'missing_verifier':
            return 'Sign-in has to finish in the same browser tab it started in. Try again.';
        case 'account_disabled':
            return 'This account has been disabled. Contact support if you think this is a mistake.';
        case 'account_deactivated':
            return 'This account was deactivated. Contact support if you want it restored.';
        case 'session_expired':
            return 'Your session expired. Sign in with your AT Protocol account to open this prompt.';
        default:
            return 'Signing in with AT Protocol did not work. Check your handle and try again.';
    }
}

export interface PrivatePromptViewProps {
    token: string;
    initialSender: PrivatePromptSender | null;
}

/**
 * Recipient fallback page (`/private/{token}` on `apps/public`).
 *
 * Mounts its own MotionProviderMax + AuthenticatedProviders because Astro
 * islands are isolated React roots.
 */
export function PrivatePromptView({ token, initialSender }: PrivatePromptViewProps) {
    return (
        <ErrorBoundary>
            <MotionProviderMax>
                <MotionConfig reducedMotion="user">
                    <AuthenticatedProviders>
                        <PrivatePromptContent token={token} initialSender={initialSender} />
                    </AuthenticatedProviders>
                </MotionConfig>
            </MotionProviderMax>
        </ErrorBoundary>
    );
}

type PromptLoadState =
    | { phase: 'idle' }
    | { phase: 'loading' }
    | { phase: 'ready'; view: PrivatePromptReceivedView }
    | { phase: 'not_found' }
    | { phase: 'error'; message: string };

function PrivatePromptContent({ token, initialSender }: PrivatePromptViewProps) {
    const authPort = useAuthAdapter();
    const authState = useAuthState();
    const authenticatedApi = useAuthenticatedApi();

    const [sender, setSender] = useState<PrivatePromptSender | null>(initialSender);
    const [senderUnavailable, setSenderUnavailable] = useState(false);
    const [senderLoading, setSenderLoading] = useState(initialSender === null);

    const [atprotoSettled, setAtprotoSettled] = useState(false);
    const [authNotice, setAuthNotice] = useState<string | null>(null);
    const [promptState, setPromptState] = useState<PromptLoadState>({ phase: 'idle' });
    const [blocked, setBlocked] = useState(false);

    // Handle AT Protocol OAuth return fragment before attempting to open the prompt.
    useEffect(() => {
        const returned = takeAtprotoReturn();
        if (!returned) {
            setAtprotoSettled(true);
            return;
        }
        if ('error' in returned) {
            setAuthNotice(describePrivateAtprotoError(returned.error));
            setAtprotoSettled(true);
            return;
        }
        void finishAtprotoSignIn(returned.code).then((result) => {
            if (!result.ok) setAuthNotice(result.message);
            setAtprotoSettled(true);
        });
    }, []);

    // Fallback sender fetch when SSR hit a transient BFF failure.
    useEffect(() => {
        if (initialSender !== null) return;
        let cancelled = false;
        setSenderLoading(true);
        api.getData<z.infer<typeof SenderResponseSchema>>(
            `/private-prompts/link/${encodeURIComponent(token)}`,
            { schema: SenderResponseSchema },
        )
            .then((data) => {
                if (cancelled) return;
                setSender(data.sender);
                setSenderUnavailable(false);
            })
            .catch((err: unknown) => {
                if (cancelled) return;
                if (err instanceof ApiError && err.status === 404) {
                    setSenderUnavailable(true);
                }
            })
            .finally(() => {
                if (!cancelled) setSenderLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, [initialSender, token]);

    const loadPrompt = useCallback(async (opts?: { silent?: boolean }) => {
        if (!opts?.silent) setPromptState({ phase: 'loading' });
        try {
            const view = await authenticatedApi.getData<PrivatePromptReceivedView>(
                `/private-prompts/link/${encodeURIComponent(token)}/prompt`,
                { schema: PrivatePromptReceivedViewSchema },
            );
            setSender(view.sender);
            setAuthNotice(null);
            setPromptState({ phase: 'ready', view });
        } catch (err: unknown) {
            if (err instanceof ApiError && err.status === 404) {
                setPromptState({ phase: 'not_found' });
                return;
            }
            if (err instanceof ApiError && err.status === 401) {
                await authPort.signOut();
                setAuthNotice(describePrivateAtprotoError('session_expired'));
                setPromptState({ phase: 'idle' });
                return;
            }
            if (opts?.silent) return;
            setPromptState({
                phase: 'error',
                message: 'We could not open this private prompt right now. Please try again.',
            });
        }
    }, [authenticatedApi, authPort, token]);

    useEffect(() => {
        if (!atprotoSettled || authState.status !== 'signed-in' || blocked) return;
        void loadPrompt();
    }, [atprotoSettled, authState.status, blocked, loadPrompt]);

    const handleSwitchAccount = async () => {
        await authPort.signOut();
        setPromptState({ phase: 'idle' });
        setAuthNotice(null);
    };

    if (blocked) {
        return (
            <EditorialNotice
                title="Sender blocked"
                action={
                    <a href="/" className={EDITORIAL_NOTICE_ACTION_CLASS}>
                        Go to Vox Pop
                    </a>
                }
            >
                Private prompts from {sender?.name ?? 'this sender'} will no longer open for your account. We did not
                notify them.
            </EditorialNotice>
        );
    }

    if (senderUnavailable) {
        return <PrivatePromptUnavailableNotice />;
    }

    if (!atprotoSettled || authState.status === 'hydrating' || (authState.status === 'signed-in' && (promptState.phase === 'idle' || promptState.phase === 'loading'))) {
        return (
            <div role="status" className="mx-auto flex w-full max-w-editorial flex-col items-center justify-center px-6 py-24">
                <Loader2 className="h-6 w-6 animate-spin text-ink-muted" aria-label="Loading private prompt" />
                <p className="mt-3 text-sm text-ink-muted">Loading private prompt…</p>
            </div>
        );
    }

    if (authState.status !== 'signed-in') {
        return (
            <PrivatePromptSignIn
                token={token}
                sender={sender}
                senderLoading={senderLoading}
                notice={authNotice}
            />
        );
    }

    if (promptState.phase === 'not_found') {
        const currentHandle = authState.user.atprotoHandle
            ? `@${authState.user.atprotoHandle.replace(/^@/, '')}`
            : null;
        return (
            <EditorialNotice
                title="This private prompt isn't available"
                action={
                    <div className="flex flex-wrap items-center justify-center gap-3">
                        <Button type="button" onClick={() => void handleSwitchAccount()}>
                            Use a different AT Protocol account
                        </Button>
                        <a href="/" className="text-sm text-ink-muted underline underline-offset-4 hover:text-ink-strong">
                            Go to Vox Pop
                        </a>
                    </div>
                }
            >
                It may have expired, been taken back, or been addressed to a different AT Protocol account
                {currentHandle ? ` than ${currentHandle}` : ''}.
            </EditorialNotice>
        );
    }

    if (promptState.phase === 'error') {
        return (
            <div className="mx-auto flex w-full max-w-xl flex-col gap-6 px-6 py-16">
                <Notice
                    tone="destructive"
                    title="Couldn't load prompt"
                    action={
                        <Button type="button" variant="outline" size="sm" onClick={() => void loadPrompt()}>
                            <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
                            Try again
                        </Button>
                    }
                >
                    {promptState.message}
                </Notice>
            </div>
        );
    }

    if (promptState.phase !== 'ready') return null;

    return (
        <OpenedPrivatePrompt
            token={token}
            view={promptState.view}
            onReload={() => loadPrompt({ silent: true })}
            onReplyDeleted={() =>
                setPromptState((prev) =>
                    prev.phase === 'ready' ? { phase: 'ready', view: { ...prev.view, reply: null } } : prev,
                )
            }
            onBlocked={() => setBlocked(true)}
        />
    );
}

function PrivatePromptSignIn({
    token,
    sender,
    senderLoading,
    notice,
}: {
    token: string;
    sender: PrivatePromptSender | null;
    senderLoading: boolean;
    notice: string | null;
}) {
    const [handle, setHandle] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const handleId = useId();
    const errorId = useId();
    const helpId = useId();
    const inputRef = useRef<HTMLInputElement>(null);

    const senderDisplay = sender?.name ?? 'Someone';

    const onSubmit = (e: React.SyntheticEvent<HTMLFormElement>) => {
        e.preventDefault();
        const cleaned = handle.replace(/^@/, '').trim();
        if (cleaned.length < 3) {
            setError('Enter your AT Protocol handle, e.g. you.bsky.social.');
            inputRef.current?.focus();
            return;
        }
        setError(null);
        setBusy(true);
        startAtprotoSignIn(cleaned, `/private/${encodeURIComponent(token)}`);
    };

    return (
        <div className="mx-auto flex w-full max-w-lg flex-col gap-6 px-6 py-12 md:py-16">
            <header className="space-y-2 text-center">
                <EditorialMeta as="p" className="inline-flex items-center justify-center gap-1.5 text-ink-muted">
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    Private voice prompt
                </EditorialMeta>
                <EditorialDisplay as="h1" size="compact">
                    {senderLoading ? 'A private prompt for you' : `${senderDisplay} sent you a private prompt`}
                </EditorialDisplay>
                {sender?.handle && (
                    <p className="text-sm text-ink-muted">@{sender.handle.replace(/^@/, '')}</p>
                )}
                <EditorialLede className="pt-1 text-base">
                    Sign in with the AT Protocol account it was sent to in order to listen and reply.
                </EditorialLede>
            </header>

            <Notice tone="neutral" icon={<Lock aria-hidden="true" />} title="How privacy works here">
                Only you and {senderDisplay} can open this link. Audio is{' '}
                <strong>not end-to-end encrypted</strong> — Vox Pop and Antiphony can technically access the recording
                to store and process it.
            </Notice>

            {(notice || error) && (
                <p id={errorId} role="alert" className="text-center text-sm text-destructive">
                    {error || notice}
                </p>
            )}

            <form
                onSubmit={onSubmit}
                noValidate
                className={cn(PLATE_CLASS, 'flex flex-col gap-3 bg-surface-raised p-6')}
            >
                <label htmlFor={handleId} className="text-sm font-medium text-ink-strong">
                    AT Protocol handle
                </label>
                <p id={helpId} className="text-xs text-ink-muted">
                    You will sign in on your own server and return here. Nothing is posted to your account.
                </p>
                <input
                    ref={inputRef}
                    id={handleId}
                    name="handle"
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    enterKeyHint="go"
                    placeholder="you.bsky.social"
                    value={handle}
                    onChange={(e) => {
                        setHandle(e.target.value);
                        if (error) setError(null);
                    }}
                    disabled={busy}
                    required
                    aria-invalid={error ? 'true' : undefined}
                    aria-describedby={error ? `${helpId} ${errorId}` : helpId}
                    className="min-h-12 w-full rounded-lg border border-input bg-background px-3 py-2 text-base text-ink-strong placeholder:text-ink-subtle focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-primary-ink"
                />
                <Button type="submit" className="mt-1 min-h-12 w-full" isLoading={busy} disabled={busy}>
                    Continue with AT Protocol
                </Button>
                <p className="pt-1 text-center text-xs text-ink-subtle">
                    Only AT Protocol sign-in is available for private prompts. See our{' '}
                    <a
                        href={`${APP_CONFIG.MARKETING_URL}/privacy`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-2 hover:text-ink-strong"
                    >
                        Privacy Policy
                    </a>
                    {' and '}
                    <a
                        href={`${APP_CONFIG.MARKETING_URL}/terms`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline underline-offset-2 hover:text-ink-strong"
                    >
                        Terms
                    </a>
                    .
                </p>
            </form>
        </div>
    );
}

function OpenedPrivatePrompt({
    token,
    view,
    onReload,
    onReplyDeleted,
    onBlocked,
}: {
    token: string;
    view: PrivatePromptReceivedView;
    onReload: () => Promise<void>;
    onReplyDeleted: () => void;
    onBlocked: () => void;
}) {
    const authenticatedApi = useAuthenticatedApi();

    // Send the played beacon at most once per prompt token view.
    const playedSentRef = useRef(false);
    useEffect(() => {
        playedSentRef.current = false;
    }, [token]);

    const handlePromptPlay = useCallback(() => {
        if (playedSentRef.current) return;
        playedSentRef.current = true;
        void authenticatedApi
            .postData(`/private-prompts/link/${encodeURIComponent(token)}/played`, {})
            .catch(() => undefined);
    }, [authenticatedApi, token]);

    const [playbackFailed, setPlaybackFailed] = useState(false);

    // Reply recording / upload state.
    const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
    const [recordPhase, setRecordPhase] = useState<RecordPhase>('idle');
    const [recordingSeconds, setRecordingSeconds] = useState(0);
    const longestSecondsRef = useRef(0);
    const [permissionError, setPermissionError] = useState<string | null>(null);
    const [recorderNotice, setRecorderNotice] = useState<string | null>(null);
    const [uploadBusy, setUploadBusy] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState('');

    // Existing reply deletion state.
    const [deletePhase, setDeletePhase] = useState<'idle' | 'confirm' | 'deleting' | 'error'>('idle');

    const handleRecordingSeconds = useCallback((seconds: number) => {
        setRecordingSeconds(seconds);
        if (seconds > longestSecondsRef.current) longestSecondsRef.current = seconds;
    }, []);

    const handleDiscardRecording = useCallback(() => {
        setAudioBlob(null);
        setUploadError(null);
        longestSecondsRef.current = 0;
        setRecordingSeconds(0);
    }, []);

    const handleSubmitReply = useCallback(async () => {
        if (!audioBlob || uploadBusy) return;
        setUploadBusy(true);
        setUploadError(null);

        const ext = audioBlob.type.includes('mp4') || audioBlob.type.includes('m4a') ? 'm4a' : 'webm';
        const form = new FormData();
        form.set('file', audioBlob, `reply.${ext}`);
        if (longestSecondsRef.current > 0) {
            form.set('durationMs', String(Math.round(longestSecondsRef.current * 1000)));
        }

        try {
            const res = await authenticatedApi.raw(`/private-prompts/link/${encodeURIComponent(token)}/reply`, {
                method: 'POST',
                body: form,
            });
            const body = await res.json().catch(() => null);
            const parsed = ReplyResponseSchema.safeParse(body);

            if (!res.ok || !parsed.success || !parsed.data.success) {
                const code = parsed.success ? parsed.data.error?.code : undefined;
                const serverMsg = parsed.success ? parsed.data.error?.message : undefined;
                if (res.status === 409 && code === 'ALREADY_REPLIED') {
                    setUploadError('You already replied. Delete your reply first to record another.');
                } else if (res.status === 409 && code === 'AUDIO_ALREADY_USED') {
                    setUploadError('This audio file was already used. Record a fresh take to send it privately.');
                } else if (res.status === 404) {
                    setUploadError('This private prompt is no longer available.');
                } else if (res.status === 400) {
                    setUploadError(serverMsg || 'That recording could not be accepted. Please record again.');
                } else {
                    setUploadError('Could not send your reply right now. Please try again.');
                }
                return;
            }

            setAudioBlob(null);
            longestSecondsRef.current = 0;
            setRecordingSeconds(0);
            setStatusMessage('Reply sent.');
            await onReload();
        } catch {
            setUploadError('Could not send your reply right now. Please try again.');
        } finally {
            setUploadBusy(false);
        }
    }, [audioBlob, authenticatedApi, onReload, token, uploadBusy]);

    const handleDeleteReply = async () => {
        if (!view.reply) return;
        setDeletePhase('deleting');
        try {
            await authenticatedApi.deleteData(`/replies/${encodeURIComponent(view.reply.id)}`);
            setDeletePhase('idle');
            setStatusMessage('Reply deleted. You can record another reply.');
            onReplyDeleted();
        } catch {
            setDeletePhase('error');
        }
    };

    const createdLabel = new Date(view.createdAt).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
    });
    const secondsLeft = Math.max(0, LIMIT_SECONDS - recordingSeconds);

    return (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-8 md:py-12">
            <p role="status" aria-live="polite" className="sr-only">
                {statusMessage}
            </p>

            {/* Top bar: sender info + quiet Report / Block actions */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-rule/60 pb-4">
                <div className="min-w-0">
                    <MetaLabel>
                        Private prompt · {createdLabel}
                    </MetaLabel>
                    <EditorialDisplay as="h1" size="compact" className="mt-1">
                        {view.sender.name}
                    </EditorialDisplay>
                    {view.sender.handle && (
                        <p className="text-sm text-ink-muted">@{view.sender.handle.replace(/^@/, '')}</p>
                    )}
                </div>
                <div className="flex items-center gap-1">
                    <PrivateReportDialog token={token} />
                    <PrivateBlockDialog token={token} senderName={view.sender.name} onBlocked={onBlocked} />
                </div>
            </div>

            <Notice tone="neutral" icon={<Lock aria-hidden="true" />} title="Not end-to-end encrypted">
                Only you and {view.sender.name} can play this prompt or your reply, though Vox Pop and Antiphony can
                technically access the audio.{' '}
                {view.transcribe
                    ? 'Transcription is turned on for both recordings.'
                    : 'Transcription is turned off for both recordings.'}
            </Notice>

            {/* Prompt audio & text */}
            <section aria-labelledby="private-prompt-audio-heading" className="flex flex-col items-center gap-5 py-2">
                <h2 id="private-prompt-audio-heading" className="sr-only">
                    Prompt from {view.sender.name}
                </h2>
                <AudioDot
                    className={DOT_SIZE.editorialWide}
                    label="LISTEN"
                    subject={`private prompt from ${view.sender.name}`}
                    audioUrl={view.recording?.audioUrl}
                    durationMs={view.recording?.durationMs}
                    onPlay={handlePromptPlay}
                    onPlaybackError={(msg) => setPlaybackFailed(Boolean(msg))}
                    fallback={<span className="px-4 text-center text-sm text-ink-muted">Audio unavailable</span>}
                />
                {playbackFailed && (
                    <Button type="button" variant="outline" size="sm" onClick={() => void onReload()}>
                        <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
                        Refresh audio link
                    </Button>
                )}
                {view.text && (
                    <p className="max-w-prose text-center text-base leading-relaxed text-ink-strong">
                        {view.text}
                    </p>
                )}
                {view.recording?.transcript && (
                    <details className="w-full max-w-prose rounded-xl border border-rule/60 bg-surface-sunken px-4 py-3 text-sm text-ink-muted">
                        <summary className="cursor-pointer font-medium text-ink-strong">Transcript</summary>
                        <p className="mt-2 leading-relaxed">{view.recording.transcript}</p>
                    </details>
                )}
            </section>

            {/* Reply section: either the one sent reply or the recorder */}
            <section
                aria-labelledby="private-reply-heading"
                className={cn(PLATE_CLASS, 'flex flex-col gap-4 bg-surface-raised p-6')}
            >
                <div className="space-y-1 text-center">
                    <h2 id="private-reply-heading" className="font-heading text-lg font-bold text-ink-strong">
                        Your reply
                    </h2>
                    <p className="text-xs text-ink-muted">
                        Only {view.sender.name} can hear this. You can send one reply, or delete it to record another.
                    </p>
                </div>

                {view.reply ? (
                    <div className="flex flex-col gap-4">
                        <div className="flex items-baseline justify-between gap-4">
                            <MetaLabel>
                                Sent{' '}
                                {new Date(view.reply.createdAt).toLocaleDateString(undefined, {
                                    year: 'numeric',
                                    month: 'short',
                                    day: 'numeric',
                                })}
                                {view.reply.durationMs !== undefined ? ` · ${formatDuration(view.reply.durationMs)}` : ''}
                            </MetaLabel>
                            {deletePhase === 'idle' && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => setDeletePhase('confirm')}
                                >
                                    <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                                    Delete &amp; record another
                                </Button>
                            )}
                        </div>
                        <audio
                            controls
                            preload="none"
                            src={view.reply.audioUrl}
                            onPlay={() => setAudioSessionType('playback')}
                            aria-label="Your private reply"
                            className="w-full"
                        >
                            Your browser can&apos;t play this recording.
                        </audio>
                        {view.reply.transcript && (
                            <details className="rounded-xl border border-rule/60 bg-surface-sunken px-4 py-3 text-sm text-ink-muted">
                                <summary className="cursor-pointer font-medium text-ink-strong">
                                    Reply transcript
                                </summary>
                                <p className="mt-2 leading-relaxed">{view.reply.transcript}</p>
                            </details>
                        )}
                        {(deletePhase === 'confirm' || deletePhase === 'deleting' || deletePhase === 'error') && (
                            <div className="flex flex-col gap-3 rounded-xl border border-rule/60 bg-surface-sunken p-4">
                                <p className="text-sm text-ink-strong">
                                    Delete your reply? The recording and its transcript will be erased so you can record
                                    another. This can&apos;t be undone.
                                </p>
                                {deletePhase === 'error' && (
                                    <p role="alert" className="text-sm text-destructive">
                                        Could not delete your reply right now. Please try again.
                                    </p>
                                )}
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        type="button"
                                        variant="destructive"
                                        size="sm"
                                        disabled={deletePhase === 'deleting'}
                                        onClick={() => void handleDeleteReply()}
                                    >
                                        {deletePhase === 'deleting' ? 'Deleting…' : 'Delete reply'}
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        disabled={deletePhase === 'deleting'}
                                        onClick={() => setDeletePhase('idle')}
                                    >
                                        Cancel
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                ) : (
                    <div className="flex flex-col items-center gap-4 py-2">
                        {uploadError && (
                            <Alert variant="destructive" className="w-full">
                                <AlertCircle className="h-4 w-4" />
                                <AlertTitle>Could not send reply</AlertTitle>
                                <AlertDescription>{uploadError}</AlertDescription>
                            </Alert>
                        )}
                        {permissionError && (
                            <Alert variant="destructive" className="w-full">
                                <AlertCircle className="h-4 w-4" />
                                <AlertTitle>Microphone access denied</AlertTitle>
                                <AlertDescription>{permissionError}</AlertDescription>
                            </Alert>
                        )}
                        {recorderNotice && (
                            <Alert className="w-full">
                                <AlertCircle className="h-4 w-4" />
                                <AlertTitle>Recording stopped</AlertTitle>
                                <AlertDescription>{recorderNotice}</AlertDescription>
                            </Alert>
                        )}

                        <RecordingContent
                            maxDurationMs={REPLY_MAX_DURATION_MS}
                            dotClassName={DOT_SIZE.editorialWide}
                            dotTone="primary"
                            hasRecording={!!audioBlob}
                            audioBlob={audioBlob}
                            onRecordingComplete={(blob) => {
                                setAudioBlob(blob);
                                setUploadError(null);
                            }}
                            onDiscard={handleDiscardRecording}
                            onAccept={() => void handleSubmitReply()}
                            acceptLabel="Send private reply"
                            acceptIcon="send"
                            discardStyle="rerecord"
                            onRecordingStatusChange={(recording) => {
                                if (recording) {
                                    longestSecondsRef.current = 0;
                                    setUploadError(null);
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
                                        secondsLeft <= WARN_SECONDS ? 'text-primary-ink' : 'text-ink-muted',
                                    )}
                                >
                                    {formatClock(recordingSeconds)} / {formatClock(LIMIT_SECONDS)}
                                </p>
                            )}
                            <EditorialMeta as="p" aria-live="polite">
                                {recordPhase === 'recording'
                                    ? secondsLeft <= WARN_SECONDS
                                        ? `Almost out of time. Stops at ${formatClock(LIMIT_SECONDS)}.`
                                        : 'Speak clearly. Tap to stop.'
                                    : recordPhase === 'review'
                                      ? 'Listen back, re-record, or send.'
                                      : 'Tap to record your reply.'}
                            </EditorialMeta>
                        </div>

                        {audioBlob && recordPhase === 'review' && (
                            <Button
                                type="button"
                                className="min-h-11 w-full max-w-xs"
                                isLoading={uploadBusy}
                                disabled={uploadBusy}
                                onClick={() => void handleSubmitReply()}
                            >
                                {uploadBusy ? 'Sending…' : 'Send private reply'}
                            </Button>
                        )}
                    </div>
                )}
            </section>
        </div>
    );
}

function PrivateReportDialog({ token }: { token: string }) {
    const authenticatedApi = useAuthenticatedApi();
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState<ReportReason | null>(null);
    const [details, setDetails] = useState('');
    const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
    const detailsId = useId();
    const legendId = useId();

    const onOpenChange = (next: boolean) => {
        setOpen(next);
        if (!next) {
            setTimeout(() => {
                setReason(null);
                setDetails('');
                setState('idle');
            }, 200);
        }
    };

    const onSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!reason || state === 'sending') return;
        setState('sending');
        try {
            const trimmed = details.trim();
            await authenticatedApi.postData(`/private-prompts/link/${encodeURIComponent(token)}/report`, {
                reason,
                ...(trimmed ? { details: trimmed } : {}),
            });
            setState('sent');
        } catch {
            setState('error');
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogTrigger asChild>
                <button
                    type="button"
                    className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs text-ink-muted transition-colors hover:bg-surface-sunken/60 hover:text-ink-strong"
                    aria-label="Report this private prompt"
                >
                    <Flag className="h-4 w-4" aria-hidden="true" />
                    <MetaLabel className="hidden text-current sm:inline">Report</MetaLabel>
                </button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                {state === 'sent' ? (
                    <>
                        <DialogHeader>
                            <DialogTitle>Thanks for telling us</DialogTitle>
                            <DialogDescription>
                                A person at Vox Pop will review this report. They see who sent the prompt and the reason
                                you gave, and cannot play the audio.
                            </DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button type="button" onClick={() => onOpenChange(false)}>
                                Done
                            </Button>
                        </DialogFooter>
                    </>
                ) : (
                    <form onSubmit={onSubmit} className="flex flex-col gap-4">
                        <DialogHeader>
                            <DialogTitle>Report this private prompt</DialogTitle>
                            <DialogDescription>
                                Tells Vox Pop operators who sent this and why. They cannot play the audio.
                            </DialogDescription>
                        </DialogHeader>
                        <fieldset aria-labelledby={legendId} className="flex flex-col gap-2">
                            <legend id={legendId} className="mb-1 text-sm font-medium text-ink-strong">
                                What&rsquo;s wrong with it?
                            </legend>
                            {REPORT_REASONS.map((r) => (
                                <label
                                    key={r}
                                    className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-rule px-3 text-sm text-ink-strong has-[:checked]:border-ink-strong"
                                >
                                    <input
                                        type="radio"
                                        name="private-report-reason"
                                        value={r}
                                        checked={reason === r}
                                        onChange={() => setReason(r)}
                                        className="accent-current"
                                    />
                                    {REPORT_REASON_LABELS[r]}
                                </label>
                            ))}
                        </fieldset>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor={detailsId} className="text-sm font-medium text-ink-strong">
                                Anything else we should know? <span className="text-ink-muted">(optional)</span>
                            </label>
                            <Textarea
                                id={detailsId}
                                value={details}
                                onChange={(e) => setDetails(e.target.value)}
                                maxLength={REPORT_DETAILS_MAX_LENGTH}
                                rows={3}
                            />
                        </div>
                        {state === 'error' && (
                            <p role="alert" className="text-sm text-destructive">
                                The report did not send. Please try again.
                            </p>
                        )}
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                                Cancel
                            </Button>
                            <Button type="submit" disabled={!reason || state === 'sending'}>
                                {state === 'sending' ? 'Sending…' : 'Send report'}
                            </Button>
                        </DialogFooter>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}

function PrivateBlockDialog({
    token,
    senderName,
    onBlocked,
}: {
    token: string;
    senderName: string;
    onBlocked: () => void;
}) {
    const authenticatedApi = useAuthenticatedApi();
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleBlock = async () => {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
            await authenticatedApi.postData(`/private-prompts/link/${encodeURIComponent(token)}/block`, {});
            setOpen(false);
            onBlocked();
        } catch {
            setError('Could not block this sender right now. Please try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
                <button
                    type="button"
                    className="inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-xs text-ink-muted transition-colors hover:bg-surface-sunken/60 hover:text-destructive"
                    aria-label={`Block ${senderName}`}
                >
                    <ShieldBan className="h-4 w-4" aria-hidden="true" />
                    <MetaLabel className="hidden text-current sm:inline">Block</MetaLabel>
                </button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Block {senderName}?</DialogTitle>
                    <DialogDescription>
                        None of their private prompts will open for your account again, including this one. The sender
                        is not told. Blocking cannot be undone yet.
                    </DialogDescription>
                </DialogHeader>
                {error && (
                    <p role="alert" className="text-sm text-destructive">
                        {error}
                    </p>
                )}
                <DialogFooter>
                    <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
                        Cancel
                    </Button>
                    <Button type="button" variant="destructive" disabled={busy} onClick={() => void handleBlock()}>
                        {busy ? 'Blocking…' : 'Block sender'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
