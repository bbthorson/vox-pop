import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_THEMES } from '@vox-pop/design-tokens/page-themes';
import { PageThemeIdSchema, getSettingsItem } from 'shared/types/settings';
import { PageThemePicker } from './PageThemePicker';

const patchData = vi.hoisted(() => vi.fn());
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({ patchData }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

const item = getSettingsItem('web-capture', 'page-theme');
const radio = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name });

describe('PageThemeIdSchema', () => {
  it('accepts exactly the page themes we ship', () => {
    expect([...PageThemeIdSchema.options].sort()).toEqual(Object.keys(PAGE_THEMES).sort());
  });
});

describe('PageThemePicker', () => {
  beforeEach(() => {
    patchData.mockResolvedValue(null);
  });

  it('saves a page theme as soon as it is chosen', async () => {
    render(<PageThemePicker item={item} handle="alice.test" initialTheme={null} />);
    expect(radio('Classic').checked).toBe(true);
    fireEvent.click(radio('Field Deck'));
    await waitFor(() => expect(patchData).toHaveBeenCalledWith('/users/me', { skin: 'field' }));
    expect(radio('Field Deck').checked).toBe(true);
  });

  it('goes back to the house look by saving null', async () => {
    render(<PageThemePicker item={item} handle="alice.test" initialTheme="field" />);
    fireEvent.click(radio('Classic'));
    await waitFor(() => expect(patchData).toHaveBeenCalledWith('/users/me', { skin: null }));
  });

  it('puts the old choice back when saving fails', async () => {
    patchData.mockRejectedValue(new Error('offline'));
    render(<PageThemePicker item={item} handle="alice.test" initialTheme={null} />);
    fireEvent.click(radio('Field Deck'));
    await waitFor(() => expect(radio('Classic').checked).toBe(true));
  });

  it('shows the house look for a page theme we no longer ship, and links to previews', () => {
    render(<PageThemePicker item={item} handle="alice.test" initialTheme="retired" />);
    expect(radio('Classic').checked).toBe(true);
    expect(screen.getByRole('link', { name: /Preview Field Deck/ }).getAttribute('href')).toMatch(/@alice\.test\?theme=field$/);
  });
});
