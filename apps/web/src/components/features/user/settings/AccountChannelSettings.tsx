'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@vox-pop/ui/components/ui/button';
import { IconButton } from '@vox-pop/ui/components/ui/icon-button';
import { formatDuration } from '@vox-pop/ui/lib/utils';
import { formatRelative } from '@vox-pop/ui/lib/utils/format-relative';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { PROMPT_MAX_DURATION_MS } from 'shared/types/audio-limits';
import type { AccountPrompt } from 'shared/types/channels';
import { getSettingsItem } from 'shared/types/settings';
import { useAccountChannel, useAccountChannelActions, useAccountPrompts } from '@/hooks/use-account-channel';
import { useAudioPlayback } from '@/hooks/use-audio-playback';
import { HelpText, SettingsGroup, SettingsRow } from './primitives';

const messageOf = (error: unknown) =>
  error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.';

/**
 * Your PDS: turn on looking for prompts other apps published to the creator's
 * account, and decide on each one (`specs/future/account-channel.md` § 4).
 *
 * An account that couldn't be read says so, and shows no list. It must never
 * read as "no prompts".
 */
export default function AccountChannelSettings() {
  const item = getSettingsItem('prompts-from-account', 'account-channel');
  const channel = useAccountChannel();
  const mode = channel.data?.mode ?? 'off';
  const isOn = mode === 'ask';
  const hasAccount = channel.data !== undefined;
  const prompts = useAccountPrompts(isOn);
  const { setMode, check } = useAccountChannelActions();

  // Opening this page may have made Vox Pop look, which moves "Last looked".
  const { refetch } = channel;
  const settledAt = Math.max(prompts.dataUpdatedAt, prompts.errorUpdatedAt);
  useEffect(() => {
    if (settledAt > 0) void refetch();
  }, [settledAt, refetch]);

  if (channel.isError && !hasAccount) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">Couldn&apos;t load this setting.</p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          Try again
        </Button>
      </div>
    );
  }
  if (!hasAccount) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const lastLooked = formatRelative(channel.data?.lastCheckedAt);
  const changeMode = () =>
    setMode.mutate(isOn ? 'off' : 'ask', { onError: (error) => toast.error(messageOf(error)) });

  return (
    <div className="space-y-6">
      <section className="space-y-4 rounded-xl border border-border bg-card/50 p-5">
        <SettingsRow
          label={item.label}
          blurb={item.blurb}
          right={
            <Button
              size="sm"
              variant={isOn ? 'outline' : 'default'}
              disabled={setMode.isPending}
              onClick={changeMode}
            >
              {isOn ? 'Turn off' : 'Turn on'}
            </Button>
          }
        />
        {isOn ? (
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">{lastLooked ? `Last looked ${lastLooked}` : 'Not looked yet'}</p>
            <Button
              size="sm"
              variant="outline"
              disabled={check.isPending || prompts.isLoading}
              onClick={() => check.mutate()}
            >
              {check.isPending ? 'Checking…' : 'Check now'}
            </Button>
          </div>
        ) : (
          <HelpText>Prompts already collecting replies carry on when this is off.</HelpText>
        )}
      </section>

      {isOn && <FoundPrompts prompts={prompts} />}
    </div>
  );
}

function FoundPrompts({ prompts }: { prompts: ReturnType<typeof useAccountPrompts> }) {
  const { playingId, play } = useAccountAudio();

  if (prompts.isError && !prompts.data) {
    return (
      <div role="alert" className="rounded-lg border border-warning/20 bg-warning/10 p-3 text-sm text-warning">
        Couldn&apos;t reach your account. Prompts already collecting aren&apos;t affected.
      </div>
    );
  }
  if (!prompts.data) return <p className="text-sm text-muted-foreground">Looking at your account…</p>;

  const items = prompts.data.pages.flatMap((page) => page.items);
  return (
    <SettingsGroup
      title="On your account"
      description="Collecting replies gives a prompt a public page on Vox Pop. Callers hear it only if you choose it."
    >
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {prompts.hasNextPage ? 'Nothing to decide on among your newest prompts.' : 'Nothing to decide on.'}
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((prompt) => (
            <FoundPrompt
              key={prompt.uri}
              prompt={prompt}
              playing={playingId === prompt.uri}
              onPlay={() => void play(prompt)}
            />
          ))}
        </ul>
      )}
      {prompts.isFetchNextPageError && (
        <p role="alert" className="text-sm text-warning">
          Couldn&apos;t reach your account to show older prompts.
        </p>
      )}
      {prompts.hasNextPage && (
        <Button
          size="sm"
          variant="outline"
          disabled={prompts.isFetchingNextPage}
          onClick={() => void prompts.fetchNextPage()}
        >
          {prompts.isFetchingNextPage ? 'Loading…' : 'Show older'}
        </Button>
      )}
    </SettingsGroup>
  );
}

function FoundPrompt({ prompt, playing, onPlay }: { prompt: AccountPrompt; playing: boolean; onPlay: () => void }) {
  // Per row, so deciding on one leaves the others usable.
  const { collect, dismiss, restore } = useAccountChannelActions();
  const title = prompt.title || 'Untitled prompt';
  const busy = collect.isPending || dismiss.isPending;
  const onError = (error: unknown) => toast.error(messageOf(error));

  const details = [new Date(prompt.createdAt).toLocaleDateString(undefined, { dateStyle: 'medium' })];
  if (prompt.durationMs !== undefined) details.push(formatDuration(prompt.durationMs / 1000));

  return (
    <li className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="flex items-start gap-3">
        <IconButton onClick={onPlay} aria-label={playing ? `Stop ${title}` : `Play ${title}`}>
          {playing ? <Pause /> : <Play />}
        </IconButton>
        <div className="min-w-0">
          <p className="line-clamp-2 break-words text-sm font-medium text-foreground">{title}</p>
          <p className="mt-1 text-xs text-muted-foreground">{details.join(' · ')}</p>
          {prompt.blocked === 'too-long' && (
            <p className="mt-1 text-xs text-warning">
              Too long to collect replies. Prompts can be up to {PROMPT_MAX_DURATION_MS / 1000} seconds.
            </p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {!prompt.blocked && (
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              collect.mutate(prompt, { onError, onSuccess: () => toast.success(`Collecting replies on “${title}”`) })
            }
          >
            {collect.isPending ? 'Starting…' : 'Collect replies'}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            dismiss.mutate(prompt, {
              onError,
              onSuccess: () =>
                toast.success('Removed from this list', {
                  action: { label: 'Undo', onClick: () => restore.mutate(prompt, { onError }) },
                }),
            })
          }
        >
          Not this one
        </Button>
      </div>
    </li>
  );
}

/**
 * Plays audio from the account. The bytes come through the BFF with the
 * session, which an `<audio src>` can't send, so each is fetched once and played
 * from memory.
 */
function useAccountAudio() {
  const api = useAuthenticatedApi();
  const onError = useCallback(() => toast.error("Couldn't play this prompt."), []);
  const { playingId, toggle, stop } = useAudioPlayback({ onError });
  const urls = useRef(new Map<string, string>());
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const wanted = useRef<string | null>(null);

  useEffect(() => {
    const held = urls.current;
    return () => {
      wanted.current = null;
      for (const url of held.values()) URL.revokeObjectURL(url);
      held.clear();
    };
  }, []);

  const play = async (prompt: AccountPrompt) => {
    if (loadingId === prompt.uri) return;
    if (playingId === prompt.uri) return stop();
    wanted.current = prompt.uri;
    let url = urls.current.get(prompt.audioCid);
    if (!url) {
      setLoadingId(prompt.uri);
      try {
        const blob = await api.getBlob(`/users/me/channels/account/audio/${encodeURIComponent(prompt.audioCid)}`);
        // Another row was pressed, or the page closed, while this one loaded.
        if (wanted.current !== prompt.uri) return;
        url = URL.createObjectURL(blob);
        urls.current.set(prompt.audioCid, url);
      } catch {
        onError();
        return;
      } finally {
        setLoadingId(null);
      }
    }
    toggle(prompt.uri, url);
  };

  return { playingId, play };
}
