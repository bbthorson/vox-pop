import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PrivatePromptSentView } from 'shared/types/private-prompts';

const apiMocks = vi.hoisted(() => ({
    deleteData: vi.fn(),
}));

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => apiMocks,
}));

const shareMocks = vi.hoisted(() => ({
    copyText: vi.fn(async () => 'copied' as const),
}));

vi.mock('@/lib/prompt-share', () => shareMocks);

vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock('@vox-pop/brand-ui', () => ({
    DOT_SIZE: { panel: 'size-32' },
    AudioDot: ({
        subject,
        onPlaybackError,
    }: {
        subject?: string;
        onPlaybackError?: (msg: string | null) => void;
    }) => (
        <button type="button" onClick={() => onPlaybackError?.('expired')}>
            Audio {subject}
        </button>
    ),
}));

const { PrivatePromptDetailPanel } = await import('./PrivatePromptDetailPanel');

function makeSent(overrides: Partial<PrivatePromptSentView> = {}): PrivatePromptSentView {
    return {
        id: 'pp-1',
        link: 'https://voxpop.audio/private/tok-1',
        text: 'Quick question for you',
        recipient: { did: 'did:plc:alice', handle: 'alice.test' },
        transcribe: true,
        createdAt: '2026-12-26T12:00:00.000Z',
        expiresAt: '2027-01-25T12:00:00.000Z',
        openedAt: null,
        playedAt: null,
        recording: {
            id: 'pp-1',
            audioUrl: 'https://api.antiphony.test/audio/pp-1?sig=abc',
            durationMs: 8000,
            transcript: 'Hey Alice, how are you?',
            createdAt: '2026-12-26T12:00:00.000Z',
        },
        reply: null,
        ...overrides,
    };
}

function renderWithClient(ui: React.ReactElement) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const removeSpy = vi.spyOn(queryClient, 'removeQueries');
    const result = render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
    return { ...result, invalidateSpy, removeSpy };
}

describe('PrivatePromptDetailPanel', () => {
    beforeEach(() => {
        apiMocks.deleteData.mockReset().mockResolvedValue({ deleted: true });
        shareMocks.copyText.mockReset().mockResolvedValue('copied');
    });

    it('renders empty state when no prompt is selected', () => {
        renderWithClient(
            <PrivatePromptDetailPanel prompt={null} onBack={vi.fn()} onDeleted={vi.fn()} />,
        );
        expect(screen.getByText('Select a private prompt')).toBeDefined();
    });

    it('copies link, displays unopened timeline with expiry, and never mentions blocking', async () => {
        renderWithClient(
            <PrivatePromptDetailPanel prompt={makeSent()} onBack={vi.fn()} onDeleted={vi.fn()} />,
        );

        expect(screen.getByRole('heading', { name: '@alice.test' })).toBeDefined();
        expect(screen.getByText(/Not opened yet · expires/)).toBeDefined();
        expect(screen.getByText('No reply yet.')).toBeDefined();
        expect(screen.queryByText(/block/i)).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
        await waitFor(() => expect(shareMocks.copyText).toHaveBeenCalledWith('https://voxpop.audio/private/tok-1'));
    });

    it('shows transcription-off notice and invalidates audio caches on playback error', async () => {
        const { invalidateSpy } = renderWithClient(
            <PrivatePromptDetailPanel
                prompt={makeSent({
                    transcribe: false,
                    recording: {
                        id: 'pp-1',
                        audioUrl: 'https://api.antiphony.test/audio/pp-1?sig=abc',
                        createdAt: '2026-12-26T12:00:00.000Z',
                    },
                })}
                onBack={vi.fn()}
                onDeleted={vi.fn()}
            />,
        );

        expect(screen.getByText('Transcription is off for this prompt.')).toBeDefined();
        fireEvent.click(screen.getByRole('button', { name: /Audio your private prompt/ }));

        await waitFor(() => {
            expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['private-prompts'] });
            expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['private-prompt', 'pp-1'] });
        });
    });

    it('deletes the prompt after confirmation, clears caches, and calls onDeleted', async () => {
        const onDeleted = vi.fn();
        const { invalidateSpy, removeSpy } = renderWithClient(
            <PrivatePromptDetailPanel prompt={makeSent()} onBack={vi.fn()} onDeleted={onDeleted} />,
        );

        fireEvent.click(screen.getByRole('button', { name: 'Delete private prompt' }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete prompt' }));

        await waitFor(() => expect(apiMocks.deleteData).toHaveBeenCalledWith('/private-prompts/pp-1'));
        expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['private-prompts'] });
        expect(removeSpy).toHaveBeenCalledWith({ queryKey: ['private-prompt', 'pp-1'] });
        expect(onDeleted).toHaveBeenCalledTimes(1);
    });
});
