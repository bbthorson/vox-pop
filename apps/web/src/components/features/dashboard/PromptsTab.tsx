'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import type { PromptView } from 'shared/types/views';
import { Segment } from '@vox-pop/ui/components/ui/Segment';
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout';
import { useDashboardData } from '@/hooks/use-dashboard-data';
import { usePrivatePrompts } from '@/hooks/use-private-prompts';
import { useDashboardTab } from '@/contexts/DashboardTabContext';
import { useUrlSyncedSelection } from '@/hooks/use-url-synced-selection';
import { useUrlSyncedViewState } from '@/hooks/use-url-synced-view-state';
import {
    DEFAULT_PROMPT_SCOPE,
    DEFAULT_PROMPT_SORT,
    DEFAULT_PROMPT_STATUS,
    PROMPT_SCOPE_OPTIONS,
    promptScopeFromParam,
    promptSortFromParam,
    promptStatusFromParam,
    type PromptScope,
    type PromptSortKey,
    type PromptStatusFilter,
} from 'shared/types/prompts';
import { DetailPaneSkeleton } from '@/components/layout/PaneSkeleton';
import { AccountPromptsStrip } from './AccountPromptsStrip';
import { useActiveOrgId } from './active-org';
import { PromptListPanel } from './panels/PromptListPanel';
import { PrivatePromptsPanel } from './panels/PrivatePromptsPanel';

// Loaded on demand like the Inbox's and Relationships' detail panes, so none of
// the three is in the dashboard's initial bundle (`docs/ux-audit-2026-07.md`
// C12). The list pane stays static: it is what paints first.
const PromptDetailPanel = dynamic(
    () => import('./panels/PromptDetailPanel').then((m) => m.PromptDetailPanel),
    { loading: () => <DetailPaneSkeleton /> },
);
const PrivatePromptDetailPanel = dynamic(
    () => import('./panels/PrivatePromptDetailPanel').then((m) => m.PrivatePromptDetailPanel),
    { loading: () => <DetailPaneSkeleton /> },
);

interface PromptsTabProps {
    initialPrompts: PromptView[];
    activePromptId?: string | null;
    /**
     * `activePromptId` was just created via `/prompts/new` (the URL carried
     * `?share=1`). Leads that prompt's detail pane with the share callout.
     */
    justPublished?: boolean;
    /**
     * List arrangement from the URL (`?promptSort=`, `?promptStatus=`,
     * `?promptQ=`, `?promptScope=`), validated server-side in `page.tsx`.
     *
     * Tab-scoped param names rather than the bare `sort`/`q` the Inbox uses for
     * its own: all three tabs are mounted at once (hidden with CSS, so each
     * keeps its state across switches), so a shared `q` would mean typing in
     * this tab's search box also drove the Inbox's — which is a live network
     * call to `/replies/search`, not just a hidden re-render.
     */
    initialSort?: PromptSortKey;
    initialStatus?: PromptStatusFilter;
    initialQuery?: string;
    initialScope?: PromptScope;
    initialPrivatePromptId?: string | null;
}

/**
 * Prompts tab — per-prompt analytics + management, plus the personal-only
 * `Prompts | Private` switch for sent one-to-one private prompts.
 *
 * **Ungated during pre-beta build-up.** Will move behind `tier === 'creator_pro'`
 * in the consolidated pre-beta gating pass — see [docs/feature-gates.md](../../../../../../docs/feature-gates.md).
 *
 * Data flows: `dashboard/page.tsx` seeds the shared `['prompts', '']` React
 * Query cache server-side (via `queryClient.setQueryData` + `<HydrationBoundary>`,
 * matching the People + Replies tabs' pattern). `useDashboardData()` reads
 * synchronously off the dehydrated state on first render — no `useEffect`
 * needed, no loading flash. `initialPrompts` is still passed in as a
 * belt-and-suspenders fallback for the (now unreachable in practice) case
 * where the hook reports empty.
 */
export function PromptsTab({
    initialPrompts,
    activePromptId: initialPromptId,
    justPublished = false,
    initialSort,
    initialStatus,
    initialQuery,
    initialScope,
    initialPrivatePromptId,
}: PromptsTabProps) {
    const orgId = useActiveOrgId();
    const isPersonal = orgId === null;

    const [selectedPromptId, setSelectedPromptId, resetPromptSelection] =
        useUrlSyncedSelection('promptId', initialPromptId ?? null);
    const [selectedPrivatePromptId, setSelectedPrivatePromptId, resetPrivateSelection] =
        useUrlSyncedSelection('privatePromptId', isPersonal ? (initialPrivatePromptId ?? null) : null);

    // Sort / status / search / scope, mirrored to the URL so an arrangement
    // survives a refresh and can be linked to. Safe to derive from the URL
    // without an SSR-hydration hazard, unlike the Inbox's filters: all act
    // client-side over already-hydrated state, or gate a client-only query.
    const [view, setView] = useUrlSyncedViewState({
        params: { sort: 'promptSort', status: 'promptStatus', query: 'promptQ', scope: 'promptScope' },
        initial: {
            sort: initialSort ?? DEFAULT_PROMPT_SORT,
            status: initialStatus ?? DEFAULT_PROMPT_STATUS,
            query: initialQuery ?? '',
            scope: isPersonal ? (initialScope ?? DEFAULT_PROMPT_SCOPE) : DEFAULT_PROMPT_SCOPE,
        },
        defaults: {
            sort: DEFAULT_PROMPT_SORT,
            status: DEFAULT_PROMPT_STATUS,
            query: '',
            scope: DEFAULT_PROMPT_SCOPE,
        },
        parse: (sp) => ({
            sort: promptSortFromParam(sp.get('promptSort')),
            status: promptStatusFromParam(sp.get('promptStatus')),
            query: sp.get('promptQ') ?? '',
            scope: isPersonal ? promptScopeFromParam(sp.get('promptScope')) : DEFAULT_PROMPT_SCOPE,
        }),
    });

    const activeScope: PromptScope = isPersonal ? view.scope : 'prompts';

    // Reset-to-list on bottom-nav tab tap, mirroring RepliesTab. `switchTab`
    // strips `?promptId=`, `?promptScope=`, and `?privatePromptId=` from the
    // URL, so without this the selection/scope state and URL disagree.
    // The mount-skip guard keeps direct deep-links intact on first paint.
    const listScrollRef = useRef<HTMLDivElement>(null);
    const { resetNonce } = useDashboardTab();
    const seenNonceRef = useRef(resetNonce);
    useEffect(() => {
        if (resetNonce === seenNonceRef.current) return;
        seenNonceRef.current = resetNonce;
        resetPromptSelection();
        resetPrivateSelection();
        setView({ scope: DEFAULT_PROMPT_SCOPE });
        listScrollRef.current?.scrollTo({ top: 0 });
    }, [resetNonce, resetPromptSelection, resetPrivateSelection, setView]);

    // Which prompt (if any) should lead with the post-publish share callout.
    // Bound to an ID rather than a bare boolean so navigating to a *different*
    // prompt drops the callout without needing an effect to chase the change.
    const [sharePromptId, setSharePromptId] = useState<string | null>(
        justPublished ? (initialPromptId ?? null) : null,
    );

    // `?share=1` is a one-shot signal, not durable view state: React holds it
    // from here on, so strip it from the URL. Without this, a refresh (or
    // copying the address bar to another device) would re-suggest sharing a
    // prompt that was published some time ago. `replaceState` — this is
    // cleanup of the entry the user already landed on, not a navigation.
    useEffect(() => {
        if (!justPublished || typeof window === 'undefined') return;
        const params = new URLSearchParams(window.location.search);
        if (!params.has('share')) return;
        params.delete('share');
        const qs = params.toString();
        window.history.replaceState(
            null,
            '',
            `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`,
        );
    }, [justPublished]);

    const dismissShareCallout = useCallback(() => setSharePromptId(null), []);

    // Selection is passed straight into the hook so the detail panel's reply
    // list is a THREAD read (`GET /prompts/:id/replies`) — complete and
    // server-paginated. The hook no-ops until a prompt is selected.
    const { allPrompts, activePrompt, isErrorPrompts, refetchPrompts, replies, isLoadingReplies } =
        useDashboardData({ activePromptId: selectedPromptId });
    const prompts = allPrompts.length > 0 ? allPrompts : initialPrompts;

    const privateData = usePrivatePrompts({
        enabled: isPersonal && activeScope === 'private',
        selectedId: selectedPrivatePromptId,
    });

    // Fall back to the hook's deep-link fetch (`GET /prompts/:id`, fired only
    // when the id isn't in the list) when the selected prompt isn't in the list
    // read.
    const selectedPrompt = useMemo(
        () => prompts.find(p => p.record.id === selectedPromptId) ?? activePrompt ?? null,
        [prompts, selectedPromptId, activePrompt],
    );

    const handleSelectPrompt = (promptId: string) => setSelectedPromptId(promptId);
    const handleClearSelection = () => setSelectedPromptId(null);
    const handleSelectPrivatePrompt = (id: string) => setSelectedPrivatePromptId(id);
    const handleClearPrivateSelection = () => setSelectedPrivatePromptId(null);

    const listContent =
        activeScope === 'private' ? (
            <PrivatePromptsPanel
                scrollRef={listScrollRef}
                prompts={privateData.prompts}
                selectedPromptId={selectedPrivatePromptId}
                onSelectPrompt={handleSelectPrivatePrompt}
                isLoading={privateData.isLoading}
                isError={privateData.isError}
                onRetry={() => void privateData.refetch()}
                hasNextPage={Boolean(privateData.hasNextPage)}
                isFetchingNextPage={privateData.isFetchingNextPage}
                onLoadMore={() => void privateData.fetchNextPage()}
            />
        ) : (
            <PromptListPanel
                scrollRef={listScrollRef}
                notice={isPersonal ? <AccountPromptsStrip /> : undefined}
                prompts={prompts}
                selectedPromptId={selectedPromptId}
                onSelectPrompt={handleSelectPrompt}
                isError={isErrorPrompts}
                onRetry={() => refetchPrompts()}
                query={view.query}
                onQueryChange={(query) => setView({ query })}
                sortKey={view.sort}
                onSortKeyChange={(sort) => setView({ sort })}
                statusFilter={view.status}
                onStatusFilterChange={(status) => setView({ status })}
            />
        );

    const hasMobileDetail =
        activeScope === 'private' ? Boolean(selectedPrivatePromptId) : Boolean(selectedPrompt);

    return (
        <WorkspaceLayout
            activeMobilePane={hasMobileDetail ? 'detail' : 'list'}
            onEscape={
                activeScope === 'private'
                    ? selectedPrivatePromptId
                        ? handleClearPrivateSelection
                        : undefined
                    : selectedPrompt
                      ? handleClearSelection
                      : undefined
            }
            listPane={
                isPersonal ? (
                    <div className="flex h-full flex-col">
                        <div className="shrink-0 border-b border-border/50 px-4 py-2">
                            <Segment
                                options={[...PROMPT_SCOPE_OPTIONS]}
                                value={activeScope}
                                onChange={(scope) => setView({ scope })}
                                ariaLabel="Prompt scope"
                            />
                        </div>
                        <div className="min-h-0 flex-1">{listContent}</div>
                    </div>
                ) : (
                    listContent
                )
            }
            detailPane={
                activeScope === 'private' ? (
                    <PrivatePromptDetailPanel
                        prompt={privateData.selectedPrompt}
                        isLoading={privateData.isLoadingSelected}
                        onBack={handleClearPrivateSelection}
                        onDeleted={handleClearPrivateSelection}
                    />
                ) : (
                    <PromptDetailPanel
                        prompt={selectedPrompt}
                        replies={replies}
                        isLoadingReplies={isLoadingReplies}
                        onBack={handleClearSelection}
                        justPublished={!!selectedPromptId && selectedPromptId === sharePromptId}
                        onDismissJustPublished={dismissShareCallout}
                    />
                )
            }
        />
    );
}
