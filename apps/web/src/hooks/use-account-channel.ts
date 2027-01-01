'use client';

import { useInfiniteQuery, useMutation, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import {
    AccountPromptPageSchema,
    ChannelsResponseSchema,
    type AccountChannelMode,
    type AccountPrompt,
    type AccountPromptPage,
} from 'shared/types/channels';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { useAuthedQuery } from './use-authed-query';

/**
 * The account channel (`specs/future/account-channel.md`): prompts the creator
 * published to their own AT Protocol account from other apps.
 */

const CHANNEL_KEY = ['account-channel'] as const;
const PROMPTS_KEY = ['account-prompts'] as const;
const PROMPTS_PATH = '/users/me/channels/account/prompts';
/** The server reads the account at most this often; asking sooner changes nothing. */
const STALE_MS = 5 * 60 * 1000;

/** How the channel is set and when it last looked. */
export function useAccountChannel() {
    const api = useAuthenticatedApi();
    return useAuthedQuery({
        queryKey: CHANNEL_KEY,
        staleTime: STALE_MS,
        queryFn: async () => {
            const channels = await api.getData('/users/me/channels', { schema: ChannelsResponseSchema });
            return channels.sources.find((source) => source.type === 'atproto-account') ?? null;
        },
    });
}

/** Prompts the creator hasn't decided on. Fails when the account can't be read. */
export function useAccountPrompts(enabled: boolean) {
    const api = useAuthenticatedApi();
    return useInfiniteQuery({
        queryKey: PROMPTS_KEY,
        enabled,
        staleTime: STALE_MS,
        // The server remembers a failed look, so an immediate retry gets the same answer.
        retry: false,
        initialPageParam: undefined as string | undefined,
        queryFn: ({ pageParam }) =>
            api.getData(pageParam ? `${PROMPTS_PATH}?cursor=${encodeURIComponent(pageParam)}` : PROMPTS_PATH, {
                schema: AccountPromptPageSchema,
            }),
        getNextPageParam: (last) => last.nextCursor ?? undefined,
    });
}

export function useAccountChannelActions() {
    const api = useAuthenticatedApi();
    const queryClient = useQueryClient();

    const setPages = (update: (items: AccountPrompt[]) => AccountPrompt[]) =>
        queryClient.setQueryData<InfiniteData<AccountPromptPage, string | undefined>>(
            PROMPTS_KEY,
            (data) => data && { ...data, pages: data.pages.map((page) => ({ ...page, items: update(page.items) })) },
        );
    const remove = (uri: string) => setPages((items) => items.filter((item) => item.uri !== uri));

    const setMode = useMutation({
        mutationFn: (mode: AccountChannelMode) => api.putData('/users/me/channels/account', { mode }),
        onSuccess: async () => {
            queryClient.removeQueries({ queryKey: PROMPTS_KEY });
            await queryClient.invalidateQueries({ queryKey: CHANNEL_KEY });
        },
    });

    /** Look now, whatever the last look said. */
    const check = useMutation({
        mutationFn: () => api.getData(`${PROMPTS_PATH}?refresh=true`, { schema: AccountPromptPageSchema }),
        onSuccess: (page) => queryClient.setQueryData(PROMPTS_KEY, { pages: [page], pageParams: [undefined] }),
        // Show the failure in place of the last list. This reads what the
        // server just remembered, so it doesn't ask the account again.
        onError: () => queryClient.resetQueries({ queryKey: PROMPTS_KEY }),
        onSettled: () => queryClient.invalidateQueries({ queryKey: CHANNEL_KEY }),
    });

    const collect = useMutation({
        mutationFn: (prompt: AccountPrompt) =>
            api.postData('/prompts/register-pds', { uri: prompt.uri, cid: prompt.cid, source: 'account' }),
        onSuccess: (_data, prompt) => {
            remove(prompt.uri);
            return queryClient.invalidateQueries({ queryKey: ['prompts'] });
        },
    });

    const dismiss = useMutation({
        mutationFn: (prompt: AccountPrompt) =>
            api.postData('/users/me/channels/account/dismissals', { uri: prompt.uri }),
        onSuccess: (_data, prompt) => remove(prompt.uri),
    });

    const restore = useMutation({
        mutationFn: (prompt: AccountPrompt) =>
            api.deleteData(`/users/me/channels/account/dismissals?uri=${encodeURIComponent(prompt.uri)}`),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: PROMPTS_KEY }),
    });

    return { setMode, check, collect, dismiss, restore };
}
