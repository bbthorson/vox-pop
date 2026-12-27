import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiMocks = vi.hoisted(() => ({
    raw: vi.fn(),
}));

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
    useAuthenticatedApi: () => apiMocks,
}));

const shareMocks = vi.hoisted(() => ({
    copyText: vi.fn(async () => 'copied' as const),
}));

vi.mock('@/lib/prompt-share', () => shareMocks);

vi.mock('sonner', () => ({
    toast: { error: vi.fn(), success: vi.fn() },
}));

vi.mock('@vox-pop/brand-ui', () => ({
    EditorialDisplay: ({ children, as: Tag = 'h1' }: { children: React.ReactNode; as?: React.ElementType }) => (
        <Tag>{children}</Tag>
    ),
    EditorialLede: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
    EditorialMeta: ({ children, as: Tag = 'p' }: { children: React.ReactNode; as?: React.ElementType }) => (
        <Tag>{children}</Tag>
    ),
    RecordingContent: ({
        onRecordingComplete,
        onDiscard,
        onPhaseChange,
    }: {
        onRecordingComplete: (blob: Blob) => void;
        onDiscard: () => void;
        onPhaseChange?: (phase: 'idle' | 'recording' | 'review') => void;
    }) => (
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
            <button
                type="button"
                onClick={() => {
                    onDiscard();
                    onPhaseChange?.('idle');
                }}
            >
                Simulate discard
            </button>
        </div>
    ),
}));

const { default: CreatePrivatePromptForm } = await import('./CreatePrivatePromptForm');

function Wrapper({ children }: { children: React.ReactNode }) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('CreatePrivatePromptForm', () => {
    beforeEach(() => {
        apiMocks.raw.mockReset();
        shareMocks.copyText.mockReset().mockResolvedValue('copied');
    });

    it('pre-fills recipient from initialRecipient and shows non-E2EE disclosure', () => {
        render(<CreatePrivatePromptForm initialRecipient="  alice.bsky.social  " />, { wrapper: Wrapper });

        const input = screen.getByTestId('private-recipient-input') as HTMLInputElement;
        expect(input.value).toBe('alice.bsky.social');
        expect(screen.getByText(/not end-to-end encrypted/i)).toBeDefined();
    });

    it('reuses Idempotency-Key across failed retries and rotates it after edits', async () => {
        let uuidCount = 0;
        vi.stubGlobal('crypto', {
            randomUUID: () => `uuid-${++uuidCount}`,
        });

        apiMocks.raw
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ success: false, error: { message: 'Temporary error' } }), {
                    status: 502,
                    headers: { 'content-type': 'application/json' },
                }),
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        success: true,
                        data: { id: 'pp-1', link: 'https://voxpop.audio/private/tok-1' },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
            );

        render(<CreatePrivatePromptForm initialRecipient="alice.bsky.social" />, { wrapper: Wrapper });

        fireEvent.click(screen.getByRole('button', { name: 'Simulate recording' }));
        fireEvent.change(screen.getByTestId('private-note-input'), { target: { value: 'Hello Alice' } });
        fireEvent.click(screen.getByTestId('private-submit-button'));

        expect(await screen.findByText(/Could not create the private prompt right now/)).toBeDefined();
        const firstInit = apiMocks.raw.mock.calls[0]?.[1] as RequestInit;
        expect((firstInit.headers as Record<string, string>)['Idempotency-Key']).toBe('uuid-1');
        expect(firstInit.body).toBeInstanceOf(FormData);
        const form = firstInit.body as FormData;
        expect(form.get('recipient')).toBe('alice.bsky.social');
        expect(form.get('text')).toBe('Hello Alice');
        expect(form.get('transcribe')).toBe('true');
        expect(form.get('file')).toBeInstanceOf(File);

        // Retry with unchanged payload reuses the exact same key.
        fireEvent.click(screen.getByTestId('private-submit-button'));
        expect(await screen.findByTestId('private-prompt-created')).toBeDefined();
        const retryInit = apiMocks.raw.mock.calls[1]?.[1] as RequestInit;
        expect((retryInit.headers as Record<string, string>)['Idempotency-Key']).toBe('uuid-1');

        // Post-create copy link and Sent deep link.
        const linkInput = screen.getByTestId('created-private-link-input') as HTMLInputElement;
        expect(linkInput.value).toBe('https://voxpop.audio/private/tok-1');
        fireEvent.click(screen.getByTestId('copy-private-link-button'));
        await waitFor(() => expect(shareMocks.copyText).toHaveBeenCalledWith('https://voxpop.audio/private/tok-1'));
        expect(screen.getByRole('link', { name: 'View in Sent' }).getAttribute('href')).toBe(
            '/?tab=prompts&promptScope=private&privatePromptId=pp-1',
        );

        // Send another resets the form and clears the key.
        fireEvent.click(screen.getByRole('button', { name: 'Send another' }));
        expect((screen.getByTestId('private-recipient-input') as HTMLInputElement).value).toBe('');
    });

    it('rotates Idempotency-Key when the user edits a field after a failure', async () => {
        let uuidCount = 0;
        vi.stubGlobal('crypto', {
            randomUUID: () => `uuid-${++uuidCount}`,
        });

        apiMocks.raw
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        success: false,
                        error: { code: 'RECIPIENT_NOT_FOUND', message: 'No account with that handle' },
                    }),
                    { status: 400, headers: { 'content-type': 'application/json' } },
                ),
            )
            .mockResolvedValueOnce(
                new Response(
                    JSON.stringify({
                        success: true,
                        data: { id: 'pp-2', link: 'https://voxpop.audio/private/tok-2' },
                    }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                ),
            );

        render(<CreatePrivatePromptForm initialRecipient="bad.handle" />, { wrapper: Wrapper });

        fireEvent.click(screen.getByRole('button', { name: 'Simulate recording' }));
        fireEvent.click(screen.getByTestId('private-submit-button'));

        expect(await screen.findByText(/couldn't find that AT Protocol account/i)).toBeDefined();
        expect((apiMocks.raw.mock.calls[0]?.[1]?.headers as Record<string, string>)['Idempotency-Key']).toBe('uuid-1');

        fireEvent.change(screen.getByTestId('private-recipient-input'), { target: { value: 'good.handle' } });
        fireEvent.click(screen.getByTestId('private-submit-button'));

        expect(await screen.findByTestId('private-prompt-created')).toBeDefined();
        expect((apiMocks.raw.mock.calls[1]?.[1]?.headers as Record<string, string>)['Idempotency-Key']).toBe('uuid-2');
    });
});
