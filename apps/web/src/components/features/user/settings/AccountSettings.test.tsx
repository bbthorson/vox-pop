import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import AccountSettings from './AccountSettings';
import { settingsItemsFor, getSettingsSection } from 'shared/types/settings';
import type { ProfileView } from 'shared/types/views';

/**
 * Account & security had no tests at all before the settings cleanup, which
 * meant the two most consequential paths on the whole surface — deactivating an
 * account and linking/unlinking the account's phone number — were unpinned.
 *
 * These cover the registry wiring and the phone-unlink flow. The OTP link
 * ceremony is exercised through the AuthPort in `packages/web-auth`; what
 * matters here is that the screen renders the right state for a linked vs.
 * unlinked number and calls the right endpoint.
 */

const deleteData = vi.fn();
const postData = vi.fn();
const getData = vi.fn();
const mockApi = { deleteData, postData, getData };
const signOut = vi.fn();
const toastSuccess = vi.fn();

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@vox-pop/web-auth/components/auth/auth-adapter-scope', () => ({
  useAuthState: () => ({ status: 'signed-in', user: { uid: 'user-1' } }),
  useAuthAdapter: () => ({
    signOut,
    linkPhone: vi.fn(),
    confirmLinkPhone: vi.fn(),
  }),
}));

vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => mockApi,
}));

const baseProfile: ProfileView = {
  id: 'user-1',
  handle: 'brad',
  displayName: 'Brad',
  createdAt: new Date(),
  unreadReplyCount: 0,
  newReplierCount: 0,
  tier: 'free',
} as ProfileView;

function renderAccount(profile: Partial<ProfileView> = {}) {
  return act(async () => {
    render(<AccountSettings initialData={{ ...baseProfile, ...profile }} />);
  });
}

describe('AccountSettings', () => {
  beforeEach(() => {
    deleteData.mockReset().mockResolvedValue({ phoneNumber: null });
    postData.mockReset();
    getData.mockReset().mockResolvedValue({ connected: false });
    toastSuccess.mockReset();
  });

  it('renders every web item the registry declares for the account section', async () => {
    await renderAccount();

    // The point of driving off `SETTINGS_SECTIONS`: a descriptor added there
    // shows up here without this file changing, and one dropped from the screen
    // fails this test rather than vanishing quietly.
    for (const item of settingsItemsFor(getSettingsSection('account'), 'web')) {
      expect(screen.getAllByText(item.label).length).toBeGreaterThan(0);
    }
  });

  it('uses the registry blurb rather than a re-typed one', async () => {
    await renderAccount();

    // This is the drift that motivated the registry: a hand-written screen
    // saying one thing while the registry said another, and nothing catching it.
    const identity = settingsItemsFor(getSettingsSection('account'), 'web').find((i) => i.id === 'identity')!;
    expect(screen.getByText(identity.blurb)).toBeDefined();
  });

  it('holds no email field and no second factor — sign-in is AT Protocol only', async () => {
    await renderAccount();

    expect(screen.queryByTestId('settings-email-input')).toBeNull();
    expect(screen.queryByText(/two-factor/i)).toBeNull();
    expect(screen.queryByText(/second factor/i)).toBeNull();
  });

  describe('phone number', () => {
    it('offers to add a number when none is linked', async () => {
      await renderAccount({ phoneNumber: undefined });

      expect(screen.getByText('Add phone')).toBeDefined();
      expect(screen.queryByTestId('settings-unlink-phone-button')).toBeNull();
    });

    it('shows the linked number with a way to remove it', async () => {
      await renderAccount({ phoneNumber: '+15555550100' });

      expect(screen.getByText('+15555550100')).toBeDefined();
      expect(screen.getByTestId('settings-unlink-phone-button')).toBeDefined();
    });

    it('unlinks through DELETE /users/me/phone and drops the number from the row', async () => {
      await renderAccount({ phoneNumber: '+15555550100' });

      await act(async () => {
        fireEvent.click(screen.getByTestId('settings-unlink-phone-button'));
      });

      expect(deleteData).toHaveBeenCalledWith('/users/me/phone');
      // Local state leads the router refresh — the session's own copy of the
      // number would otherwise keep the row showing it.
      await waitFor(() => expect(screen.queryByText('+15555550100')).toBeNull());
      expect(screen.getByText('Add phone')).toBeDefined();
    });

    it("surfaces the server's reason when the number is the only credential", async () => {
      deleteData.mockRejectedValue(
        new Error('Your phone number is the only way to sign in to this account. Connect a Bluesky identity first.'),
      );
      await renderAccount({ phoneNumber: '+15555550100' });

      await act(async () => {
        fireEvent.click(screen.getByTestId('settings-unlink-phone-button'));
      });

      await waitFor(() => expect(screen.getByText(/only way to sign in/)).toBeDefined());
      // Still linked — the refusal must not look like a success.
      expect(screen.getByText('+15555550100')).toBeDefined();
    });
  });

  it('no longer lists organizations, which have their own section on web', async () => {
    await renderAccount();

    expect(screen.queryByText(/not a member of any organizations/i)).toBeNull();
  });

  it('keeps account deletion behind a confirm dialog', async () => {
    await renderAccount();

    expect(screen.getByTestId('settings-delete-account-button')).toBeDefined();
    // Nothing is spent until the dialog's own destructive button is pressed.
    expect(postData).not.toHaveBeenCalled();
  });

  describe('AT Protocol prompts', () => {
    it('shows AT Protocol sign-in requirement with no connect or disconnect button for phone-only accounts', async () => {
      await renderAccount({ bluesky: undefined });

      expect(screen.getAllByText('Requires AT Protocol sign-in').length).toBeGreaterThanOrEqual(1);
      expect(screen.queryByTestId('pds-prompts-connect')).toBeNull();
      expect(screen.queryByTestId('pds-prompts-disconnect')).toBeNull();
      expect(getData).not.toHaveBeenCalled();
    });

    it('renders Connect when disconnected and posts through postData to /atproto/pds-prompts/connect', async () => {
      getData.mockResolvedValue({ connected: false });
      postData.mockResolvedValue({});
      await renderAccount({ bluesky: { did: 'did:plc:alice', handle: 'alice.bsky.social' } });

      const connectBtn = await screen.findByTestId('pds-prompts-connect');
      await act(async () => {
        fireEvent.click(connectBtn);
      });

      expect(postData).toHaveBeenCalledWith('/atproto/pds-prompts/connect', {
        returnTo: '/settings/account',
      });
    });

    it('disconnects through postData, refreshes both rows, and toasts when Atmosphere posting was also disconnected', async () => {
      getData
        .mockResolvedValueOnce({ connected: true })
        .mockResolvedValueOnce({ connected: true })
        .mockResolvedValue({ connected: false });
      postData.mockResolvedValue({ connected: false, alsoDisconnected: 'atmosphere_posting' });
      await renderAccount({ bluesky: { did: 'did:plc:alice', handle: 'alice.bsky.social' } });

      const disconnectBtn = await screen.findByTestId('pds-prompts-disconnect');
      expect(getData).toHaveBeenCalledTimes(2);

      await act(async () => {
        fireEvent.click(disconnectBtn);
      });

      expect(postData).toHaveBeenCalledWith('/atproto/pds-prompts/disconnect', {});
      await waitFor(() => expect(screen.getByTestId('pds-prompts-connect')).toBeDefined());
      await waitFor(() => expect(getData).toHaveBeenCalledTimes(4));
      expect(toastSuccess).toHaveBeenCalledWith(
        'AT Protocol prompts and Atmosphere posting disconnected.',
      );
    });
  });
});
