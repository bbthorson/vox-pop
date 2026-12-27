import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivatePromptReceivedView } from 'shared/types/private-prompts';
import { ApiError } from '@vox-pop/bff-client/client';

const authMocks = vi.hoisted(() => {
    const SIGNED_OUT = Object.freeze({ status: 'signed-out' as const });
    const state: { current: unknown } = { current: SIGNED_OUT };
    const signOut = vi.fn(async () => {
        state.current = SIGNED_OUT;
        return { ok: true as const, value: undefined };
    });
    const adapter = {
        subscribe: (cb: (s: unknown) => void) => {
            cb(state.current);
            return () => {};
        },
        getState: () => state.current,
        signOut,
    };
    return { SIGNED_OUT, state, signOut, adapter };
});

vi.mock('@vox-pop/web-auth/lib/auth/http-otp-adapter', () => ({
    getHttpOtpAdapter: () => authMocks.adapter,
}));

const apiMocks = vi.hoisted(() => ({
    getData: vi.fn(),
    postData: vi.fn(),
    deleteData: vi.fn(),
    raw: vi.fn(),
}));
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => apiMocks,
}));

const responderMocks = vi.hoisted(() => ({
    startAtprotoSignIn: vi.fn(),
    takeAtprotoReturn: vi.fn(() => null as { code: string } | { error: string } | null),
    finishAtprotoSignIn: vi.fn(async () => ({ ok: true as const })),
}));
vi.mock('@/lib/atproto-responder', () => responderMocks);

const dotCapture = vi.hoisted(() => ({
    onPlay: undefined as (() => void) | undefined,
    onRecordingComplete: undefined as ((blob: Blob) => void) | undefined,
}));

vi.mock('@vox-pop/brand-ui', () => ({
    MotionProviderMax: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    DOT_SIZE: { editorialWide: 'size-40' },
    EditorialDisplay: ({ children, as: Tag = 'h1' }: { children: React.ReactNode; as?: React.ElementType }) => (
        <Tag>{children}</Tag>
    ),
    EditorialLede: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
    EditorialMeta: ({ children, as: Tag = 'p' }: { children: React.ReactNode; as?: React.ElementType }) => (
        <Tag>{children}</Tag>
    ),
    AudioDot: ({ onPlay, subject }: { onPlay?: () => void; subject?: string }) => {
        dotCapture.onPlay = onPlay;
        return (
            <button type="button" onClick={() => onPlay?.()}>
                Play {subject}
            </button>
        );
    },
    RecordingContent: ({
        onRecordingComplete,
        onPhaseChange,
        onAccept,
    }: {
        onRecordingComplete: (blob: Blob) => void;
        onPhaseChange?: (phase: 'idle' | 'recording' | 'review') => void;
        onAccept?: () => void;
    }) => {
        dotCapture.onRecordingComplete = onRecordingComplete;
        return (
            <div>
                <button
                    type="button"
                    onClick={() => {
                        onRecordingComplete(new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }));
                        onPhaseChange?.('review');
                    }}
                >
                    Simulate recording
                </button>
                {onAccept && (
                    <button type="button" onClick={onAccept}>
                        Accept recording
                    </button>
                )}
            </div>
        );
    },
}));

const { PrivatePromptView } = await import('./PrivatePromptView');

const SENDER = { name: 'Brad', handle: 'brad.test' };
const SIGNED_IN = Object.freeze({
    status: 'signed-in' as const,
    user: { uid: 'sara', phoneNumber: null, atprotoHandle: 'sara.test' },
});

function makeReceived(overrides: Partial<PrivatePromptReceivedView> = {}): PrivatePromptReceivedView {
    return {
        sender: SENDER,
        text: 'Tell me about your week',
        transcribe: true,
        createdAt: '2026-12-26T00:00:00.000Z',
        recording: {
            id: 'post-1',
            audioUrl: 'https://api.antiphony.test/audio/prompt?sig=abc',
            durationMs: 12000,
            transcript: 'Hello Sara',
            createdAt: '2026-12-26T00:00:00.000Z',
        },
        reply: null,
        ...overrides,
    };
}

describe('PrivatePromptView', () => {
    beforeEach(() => {
        authMocks.state.current = authMocks.SIGNED_OUT;
        responderMocks.takeAtprotoReturn.mockReturnValue(null);
        responderMocks.finishAtprotoSignIn.mockResolvedValue({ ok: true });
        apiMocks.getData.mockResolvedValue(makeReceived());
        apiMocks.postData.mockResolvedValue({ done: true });
        apiMocks.deleteData.mockResolvedValue({ deleted: true });
        apiMocks.raw.mockResolvedValue(
            new Response(JSON.stringify({ success: true, data: { id: 'reply-1' } }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );
    });

    it('shows sender, non-E2EE disclosure, and ATProto-only sign-in when signed out', async () => {
        render(<PrivatePromptView token="tok-1" initialSender={SENDER} />);

        expect(await screen.findByText(/Brad sent you a private prompt/)).toBeInTheDocument();
        expect(screen.getByText(/not end-to-end encrypted/i)).toBeInTheDocument();
        expect(screen.queryByText(/phone number/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/text code/i)).not.toBeInTheDocument();

        fireEvent.change(screen.getByLabelText('AT Protocol handle'), { target: { value: '@sara.test' } });
        fireEvent.click(screen.getByRole('button', { name: 'Continue with AT Protocol' }));

        expect(responderMocks.startAtprotoSignIn).toHaveBeenCalledWith('sara.test', '/private/tok-1');
    });

    it('redeems an ATProto return code before opening the prompt', async () => {
        authMocks.state.current = SIGNED_IN;
        responderMocks.takeAtprotoReturn.mockReturnValue({ code: 'oauth-code' });

        render(<PrivatePromptView token="tok-1" initialSender={SENDER} />);

        await waitFor(() => expect(responderMocks.finishAtprotoSignIn).toHaveBeenCalledWith('oauth-code'));
        expect(await screen.findByText('Tell me about your week')).toBeInTheDocument();
    });

    it('shows an unavailable state with switch-account button when opening returns 404', async () => {
        authMocks.state.current = SIGNED_IN;
        apiMocks.getData.mockRejectedValueOnce(new ApiError(404, 'Not found'));

        render(<PrivatePromptView token="tok-1" initialSender={SENDER} />);

        expect(await screen.findByText("This private prompt isn't available")).toBeInTheDocument();
        expect(screen.getByText(/@sara\.test/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Use a different AT Protocol account' }));
        await waitFor(() => expect(authMocks.signOut).toHaveBeenCalledTimes(1));
    });

    it('fires the played beacon exactly once when played multiple times', async () => {
        authMocks.state.current = SIGNED_IN;
        render(<PrivatePromptView token="tok-1" initialSender={SENDER} />);

        const playBtn = await screen.findByRole('button', { name: /Play private prompt/ });
        expect(screen.getByText(/Not end-to-end encrypted/i)).toBeInTheDocument();

        fireEvent.click(playBtn);
        fireEvent.click(playBtn);
        act(() => {
            dotCapture.onPlay?.();
        });

        await waitFor(() =>
            expect(apiMocks.postData).toHaveBeenCalledWith('/private-prompts/link/tok-1/played', {}),
        );
        expect(apiMocks.postData).toHaveBeenCalledTimes(1);
    });

    it('uploads a multipart reply and reloads the prompt', async () => {
        authMocks.state.current = SIGNED_IN;
        apiMocks.getData
            .mockResolvedValueOnce(makeReceived({ reply: null }))
            .mockResolvedValueOnce(
                makeReceived({
                    reply: {
                        id: 'reply-1',
                        audioUrl: 'https://api.antiphony.test/audio/reply?sig=xyz',
                        durationMs: 5000,
                        createdAt: '2026-12-26T01:00:00.000Z',
                    },
                }),
            );

        render(<PrivatePromptView token="tok-1" initialSender={SENDER} />);
        await screen.findByText('Tell me about your week');

        fireEvent.click(screen.getByRole('button', { name: 'Simulate recording' }));
        fireEvent.click(screen.getByRole('button', { name: 'Send private reply' }));

        await waitFor(() => expect(apiMocks.raw).toHaveBeenCalledTimes(1));
        const [path, init] = apiMocks.raw.mock.calls[0] as [string, RequestInit];
        expect(path).toBe('/private-prompts/link/tok-1/reply');
        expect(init.method).toBe('POST');
        expect(init.body).toBeInstanceOf(FormData);
        expect((init.body as FormData).get('file')).toBeInstanceOf(File);

        expect(await screen.findByLabelText('Your private reply')).toBeInTheDocument();
    });

    it('deletes an existing reply after confirmation and re-shows the recorder', async () => {
        authMocks.state.current = SIGNED_IN;
        apiMocks.getData.mockResolvedValueOnce(
            makeReceived({
                reply: {
                    id: 'reply-99',
                    audioUrl: 'https://api.antiphony.test/audio/reply?sig=xyz',
                    createdAt: '2026-12-26T01:00:00.000Z',
                },
            }),
        );

        render(<PrivatePromptView token="tok-1" initialSender={SENDER} />);
        await screen.findByLabelText('Your private reply');

        fireEvent.click(screen.getByRole('button', { name: /Delete & record another/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete reply' }));

        await waitFor(() => expect(apiMocks.deleteData).toHaveBeenCalledWith('/replies/reply-99'));
        expect(await screen.findByRole('button', { name: 'Simulate recording' })).toBeInTheDocument();
    });

    it('submits a report with reason and details', async () => {
        authMocks.state.current = SIGNED_IN;
        render(<PrivatePromptView token="tok-1" initialSender={SENDER} />);
        await screen.findByText('Tell me about your week');

        fireEvent.click(screen.getByRole('button', { name: 'Report this private prompt' }));
        fireEvent.click(screen.getAllByRole('radio')[0]);
        fireEvent.change(screen.getByLabelText(/Anything else/i), { target: { value: 'Unwanted message' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send report' }));

        await waitFor(() =>
            expect(apiMocks.postData).toHaveBeenCalledWith(
                '/private-prompts/link/tok-1/report',
                expect.objectContaining({ details: 'Unwanted message' }),
            ),
        );
        expect(await screen.findByText('Thanks for telling us')).toBeInTheDocument();
    });

    it('confirms and blocks the sender, replacing the prompt view', async () => {
        authMocks.state.current = SIGNED_IN;
        render(<PrivatePromptView token="tok-1" initialSender={SENDER} />);
        await screen.findByText('Tell me about your week');

        fireEvent.click(screen.getByRole('button', { name: 'Block Brad' }));
        fireEvent.click(screen.getByRole('button', { name: 'Block sender' }));

        await waitFor(() => expect(apiMocks.postData).toHaveBeenCalledWith('/private-prompts/link/tok-1/block', {}));
        expect(await screen.findByText('Sender blocked')).toBeInTheDocument();
        expect(screen.queryByText('Tell me about your week')).not.toBeInTheDocument();
    });
});
