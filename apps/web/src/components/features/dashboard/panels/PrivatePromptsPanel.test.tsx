import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PrivatePromptSentView } from 'shared/types/private-prompts';
import { PrivatePromptsPanel } from './PrivatePromptsPanel';

function makeSent(overrides: Partial<PrivatePromptSentView> = {}): PrivatePromptSentView {
    return {
        id: 'pp-1',
        link: 'https://voxpop.audio/private/tok-1',
        text: 'What did you think of the show?',
        recipient: { did: 'did:plc:abc123def456ghi789jkl012', handle: 'alice.bsky.social' },
        transcribe: true,
        createdAt: '2026-12-26T12:00:00.000Z',
        expiresAt: '2027-01-25T12:00:00.000Z',
        openedAt: null,
        playedAt: null,
        recording: null,
        reply: null,
        ...overrides,
    };
}

describe('PrivatePromptsPanel', () => {
    it('renders loading skeletons while loading the first page', () => {
        render(
            <PrivatePromptsPanel
                prompts={[]}
                selectedPromptId={null}
                onSelectPrompt={vi.fn()}
                isLoading
                isError={false}
                onRetry={vi.fn()}
                hasNextPage={false}
                isFetchingNextPage={false}
                onLoadMore={vi.fn()}
            />,
        );

        expect(screen.getByLabelText('Loading private prompts')).toBeDefined();
    });

    it('renders an error state with retry action', () => {
        const onRetry = vi.fn();
        render(
            <PrivatePromptsPanel
                prompts={[]}
                selectedPromptId={null}
                onSelectPrompt={vi.fn()}
                isLoading={false}
                isError
                onRetry={onRetry}
                hasNextPage={false}
                isFetchingNextPage={false}
                onLoadMore={vi.fn()}
            />,
        );

        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('renders an empty state linking to /prompts/new/private', () => {
        render(
            <PrivatePromptsPanel
                prompts={[]}
                selectedPromptId={null}
                onSelectPrompt={vi.fn()}
                isLoading={false}
                isError={false}
                onRetry={vi.fn()}
                hasNextPage={false}
                isFetchingNextPage={false}
                onLoadMore={vi.fn()}
            />,
        );

        expect(screen.getByText('No private prompts yet')).toBeDefined();
        expect(screen.getByRole('link', { name: 'New private prompt' }).getAttribute('href')).toBe(
            '/prompts/new/private',
        );
    });

    it('renders recipient labels, status badges, preview text, and Load more', () => {
        const onSelectPrompt = vi.fn();
        const onLoadMore = vi.fn();
        const items = [
            makeSent({ id: 'pp-1', recipient: { did: 'did:plc:1', handle: 'alice.test' }, openedAt: null }),
            makeSent({
                id: 'pp-2',
                text: '',
                recipient: { did: 'did:plc:abcdefghijklmnopqrstuvwxyz', handle: null },
                openedAt: '2026-12-26T13:00:00.000Z',
                playedAt: '2026-12-26T13:05:00.000Z',
                reply: {
                    id: 'r-1',
                    audioUrl: 'https://api.antiphony.test/audio/r-1?sig=1',
                    createdAt: '2026-12-26T13:10:00.000Z',
                },
            }),
        ];

        render(
            <PrivatePromptsPanel
                prompts={items}
                selectedPromptId="pp-1"
                onSelectPrompt={onSelectPrompt}
                isLoading={false}
                isError={false}
                onRetry={vi.fn()}
                hasNextPage
                isFetchingNextPage={false}
                onLoadMore={onLoadMore}
            />,
        );

        expect(screen.getByText('@alice.test')).toBeDefined();
        expect(screen.getByText('Unopened')).toBeDefined();
        expect(screen.getByText('Replied')).toBeDefined();
        expect(screen.getByText('Voice prompt')).toBeDefined();
        expect(screen.getByText('did:plc:abcdef…uvwxyz')).toBeDefined();

        fireEvent.click(screen.getByText('Voice prompt'));
        expect(onSelectPrompt).toHaveBeenCalledWith('pp-2');

        fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
        expect(onLoadMore).toHaveBeenCalledTimes(1);
    });
});
