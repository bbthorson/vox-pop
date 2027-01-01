import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountPrompt, SourceChannelView } from 'shared/types/channels';
import { AccountPromptsStrip } from '@/components/features/dashboard/AccountPromptsStrip';
import AccountChannelSettings from './AccountChannelSettings';

const { api, toast } = vi.hoisted(() => ({
  api: { getData: vi.fn(), putData: vi.fn(), postData: vi.fn(), deleteData: vi.fn(), getBlob: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({ useAuthenticatedApi: () => api }));
vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({ useAuthState: () => ({ status: 'signed-in' }) }));
vi.mock('sonner', () => ({ toast }));

const PROMPTS = '/users/me/channels/account/prompts';
const prompt = (title: string, over: Partial<AccountPrompt> = {}): AccountPrompt => ({
  uri: `at://did:plc:a/dev.antiphony.audio.post/${title}`,
  cid: `cid-${title}`,
  title,
  createdAt: '2026-12-30T12:00:00.000Z',
  durationMs: 42_000,
  audioCid: `audio-${title}`,
  ...over,
});

let mode: SourceChannelView['mode'];
/** What each read of the list answers. An error is an account that can't be reached. */
let account: Record<string, { items: AccountPrompt[]; nextCursor: string | null } | Error>;

const unreachable = () => new Error("Couldn't reach your account");

beforeEach(() => {
  mode = 'ask';
  account = { '': { items: [], nextCursor: null } };
  api.getData.mockReset().mockImplementation(async (path: string) => {
    if (path === '/users/me/channels') {
      return { inbound: [], outbound: [], sources: [{ type: 'atproto-account', mode, lastCheckedAt: new Date().toISOString() }] };
    }
    const answer = account[path.slice(PROMPTS.length)];
    if (!path.startsWith(PROMPTS) || !answer) throw new Error(`unexpected ${path}`);
    if (answer instanceof Error) throw answer;
    return answer;
  });
  for (const verb of [api.putData, api.postData, api.deleteData]) verb.mockReset().mockResolvedValue({});
  toast.success.mockReset();
  toast.error.mockReset();
});

const show = (ui: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

describe('AccountChannelSettings', () => {
  it('is off by default, reads nothing, and turns on', async () => {
    mode = 'off';
    show(<AccountChannelSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on' }));
    await waitFor(() => expect(api.putData).toHaveBeenCalledWith('/users/me/channels/account', { mode: 'ask' }));
    expect(api.getData.mock.calls.every(([path]) => path === '/users/me/channels')).toBe(true);
  });

  it('collects one prompt and dismisses another, with an undo', async () => {
    account[''] = { items: [prompt('one'), prompt('two')], nextCursor: null };
    show(<AccountChannelSettings />);
    const row = async (title: string) => within((await screen.findByText(title)).closest('li')!);

    expect((await row('one')).getByText(/0:42/)).toBeDefined();
    fireEvent.click((await row('one')).getByRole('button', { name: 'Collect replies' }));
    await waitFor(() => expect(screen.queryByText('one')).toBeNull());
    expect(api.postData).toHaveBeenCalledWith('/prompts/register-pds', {
      uri: prompt('one').uri,
      cid: 'cid-one',
      source: 'account',
    });

    fireEvent.click((await row('two')).getByRole('button', { name: 'Not this one' }));
    await waitFor(() => expect(screen.queryByText('two')).toBeNull());
    expect(screen.getByText('Nothing to decide on.')).toBeDefined();
    toast.success.mock.calls.at(-1)![1].action.onClick();
    await waitFor(() => expect(api.deleteData).toHaveBeenCalledWith(expect.stringContaining('/dismissals?uri=at%3A')));
  });

  it('keeps a prompt in the list when collecting fails, and says why', async () => {
    account[''] = { items: [prompt('one')], nextCursor: null };
    api.postData.mockRejectedValue(new Error('This prompt was edited. Check again.'));
    show(<AccountChannelSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Collect replies' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This prompt was edited. Check again.'));
    expect(screen.getByText('one')).toBeDefined();
  });

  it('lists a long prompt with the reason, and nothing to collect', async () => {
    account[''] = { items: [prompt('long', { durationMs: 300_000, blocked: 'too-long' })], nextCursor: null };
    show(<AccountChannelSettings />);
    expect(await screen.findByText(/Prompts can be up to 90 seconds/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Collect replies' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Not this one' })).toBeDefined();
  });

  it('says the account could not be reached, never that there is nothing', async () => {
    account[''] = unreachable();
    show(<AccountChannelSettings />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't reach your account/);
    expect(screen.queryByText(/Nothing to decide on/)).toBeNull();
  });

  it('replaces an old list when a check fails', async () => {
    account[''] = { items: [prompt('one')], nextCursor: null };
    account['?refresh=true'] = unreachable();
    show(<AccountChannelSettings />);
    await screen.findByText('one');
    account[''] = unreachable();
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.queryByText('one')).toBeNull();
  });

  it('shows older prompts, and keeps the list when that fails', async () => {
    account[''] = { items: [prompt('new')], nextCursor: 'c1' };
    account['?cursor=c1'] = unreachable();
    show(<AccountChannelSettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show older' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/older prompts/);
    expect(screen.getByText('new')).toBeDefined();

    account['?cursor=c1'] = { items: [prompt('old')], nextCursor: null };
    fireEvent.click(screen.getByRole('button', { name: 'Show older' }));
    expect(await screen.findByText('old')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });
});

describe('AccountPromptsStrip', () => {
  const settled = () => waitFor(() => expect(api.getData).toHaveBeenCalledWith(PROMPTS, expect.anything()));

  it('counts the prompts that could collect replies', async () => {
    account[''] = { items: [prompt('one'), prompt('two'), prompt('long', { blocked: 'too-long' })], nextCursor: null };
    show(<AccountPromptsStrip />);
    const link = await screen.findByRole('link');
    expect(link.textContent).toBe("2 prompts on your account aren't collecting replies.");
    expect(link.getAttribute('href')).toBe('/settings/your-pds');
  });

  it.each([
    ['nothing was found', () => ({ items: [], nextCursor: null })],
    ['the account could not be reached', unreachable],
  ])('stays away when %s', async (_name, answer) => {
    account[''] = answer();
    const { container } = show(<AccountPromptsStrip />);
    await settled();
    expect(container.innerHTML).toBe('');
  });

  it('asks for nothing while the channel is off', async () => {
    mode = 'off';
    const { container } = show(<AccountPromptsStrip />);
    await waitFor(() => expect(api.getData).toHaveBeenCalledWith('/users/me/channels', expect.anything()));
    expect(container.innerHTML).toBe('');
    expect(api.getData).not.toHaveBeenCalledWith(PROMPTS, expect.anything());
  });
});
