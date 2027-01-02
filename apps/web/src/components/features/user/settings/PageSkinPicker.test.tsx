import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SKINS } from '@vox-pop/design-tokens/skins';
import { PageSkinIdSchema, getSettingsItem } from 'shared/types/settings';
import { PageSkinPicker } from './PageSkinPicker';

const patchData = vi.hoisted(() => vi.fn());
vi.mock('@vox-pop/web-auth/components/auth/use-authenticated-api', () => ({
  useAuthenticatedApi: () => ({ patchData }),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

const item = getSettingsItem('web-capture', 'page-skin');
const radio = (name: string) => screen.getByRole<HTMLInputElement>('radio', { name });

describe('PageSkinIdSchema', () => {
  it('accepts exactly the skins we ship', () => {
    expect([...PageSkinIdSchema.options].sort()).toEqual(Object.keys(SKINS).sort());
  });
});

describe('PageSkinPicker', () => {
  beforeEach(() => {
    patchData.mockResolvedValue(null);
  });

  it('saves a skin as soon as it is chosen', async () => {
    render(<PageSkinPicker item={item} handle="alice.test" initialSkin={null} />);
    expect(radio('Classic').checked).toBe(true);
    fireEvent.click(radio('Field Deck'));
    await waitFor(() => expect(patchData).toHaveBeenCalledWith('/users/me', { skin: 'field' }));
    expect(radio('Field Deck').checked).toBe(true);
  });

  it('goes back to the house look by saving null', async () => {
    render(<PageSkinPicker item={item} handle="alice.test" initialSkin="field" />);
    fireEvent.click(radio('Classic'));
    await waitFor(() => expect(patchData).toHaveBeenCalledWith('/users/me', { skin: null }));
  });

  it('puts the old choice back when saving fails', async () => {
    patchData.mockRejectedValue(new Error('offline'));
    render(<PageSkinPicker item={item} handle="alice.test" initialSkin={null} />);
    fireEvent.click(radio('Field Deck'));
    await waitFor(() => expect(radio('Classic').checked).toBe(true));
  });

  it('shows the house look for a skin we no longer ship, and links to previews', () => {
    render(<PageSkinPicker item={item} handle="alice.test" initialSkin="retired" />);
    expect(radio('Classic').checked).toBe(true);
    expect(screen.getByRole('link', { name: /Preview Field Deck/ }).getAttribute('href')).toMatch(/@alice\.test\?skin=field$/);
  });
});
