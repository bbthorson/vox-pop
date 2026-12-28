'use client';

import { useMemo } from 'react';
import { z } from 'zod';
import { ApiError } from '@vox-pop/bff-client/client';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import {
    PrivatePromptSentViewSchema,
    type PrivatePromptSentView,
} from 'shared/types/private-prompts';
import { useAuthedInfiniteQuery, useAuthedQuery } from '@/hooks/use-authed-query';

const PrivatePromptPageSchema = z.object({
    items: z.array(PrivatePromptSentViewSchema),
    nextCursor: z.string().nullable(),
});

interface UsePrivatePromptsOptions {
    enabled: boolean;
    selectedId: string | null;
}

export function usePrivatePrompts({ enabled, selectedId }: UsePrivatePromptsOptions) {
    const authenticatedApi = useAuthenticatedApi();

    const listQuery = useAuthedInfiniteQuery({
        queryKey: ['private-prompts'],
        queryFn: async ({ pageParam }) => {
            const params = new URLSearchParams({ limit: '20' });
            if (pageParam) params.set('cursor', pageParam);
            return authenticatedApi.getData(`/private-prompts?${params.toString()}`, {
                schema: PrivatePromptPageSchema,
            });
        },
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        initialPageParam: undefined as string | undefined,
        enabled,
    });

    const prompts: PrivatePromptSentView[] = useMemo(
        () => listQuery.data?.pages.flatMap((page) => page.items) ?? [],
        [listQuery.data],
    );

    const foundInList = useMemo(
        () => (selectedId ? prompts.find((p) => p.id === selectedId) ?? null : null),
        [prompts, selectedId],
    );

    const detailQuery = useAuthedQuery({
        queryKey: ['private-prompt', selectedId],
        queryFn: async () => {
            if (!selectedId) return null;
            try {
                return await authenticatedApi.getData(
                    `/private-prompts/${encodeURIComponent(selectedId)}`,
                    { schema: PrivatePromptSentViewSchema },
                );
            } catch (err: unknown) {
                if (err instanceof ApiError && err.status === 404) return null;
                throw err;
            }
        },
        enabled: enabled && !!selectedId && !foundInList,
    });

    const selectedPrompt = foundInList ?? detailQuery.data ?? null;

    return {
        prompts,
        selectedPrompt,
        isLoading: listQuery.isLoading || (enabled && listQuery.isAuthHydrating),
        isError: listQuery.isError,
        refetch: listQuery.refetch,
        hasNextPage: listQuery.hasNextPage,
        isFetchingNextPage: listQuery.isFetchingNextPage,
        fetchNextPage: listQuery.fetchNextPage,
        isLoadingSelected:
            !!selectedId &&
            !foundInList &&
            (detailQuery.isLoading || (enabled && detailQuery.isAuthHydrating)),
    };
}
