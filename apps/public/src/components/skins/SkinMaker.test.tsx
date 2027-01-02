import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SKINS, type Skin } from '@vox-pop/design-tokens/skins';
import { skinFromHash, skinToHash } from '@/lib/skin-link';
import { SkinMaker } from './SkinMaker';

// The preview has its own parts' tests; here only the skin it is given matters.
vi.mock('./SkinPreview', () => ({ SkinPreview: ({ skin }: { skin: Skin }) => <pre data-testid="skin">{JSON.stringify(skin)}</pre> }));

const shown = (): unknown => JSON.parse(screen.getByTestId('skin').textContent ?? '');
const mine: Skin = { ...SKINS.field, name: 'Ça & 100%', corners: 'square' };

describe('SkinMaker', () => {
    beforeEach(() => {
        window.history.replaceState(null, '', '/skins');
        document.documentElement.classList.remove('dark');
    });

    it('opens the skin in the link, and keeps the link up to date', () => {
        window.history.replaceState(null, '', skinToHash(mine));
        render(<SkinMaker />);
        expect(shown()).toEqual(mine);

        fireEvent.click(screen.getByRole('radio', { name: 'Tight' }));
        expect(shown()).toEqual({ ...mine, corners: 'tight' });
        expect(skinFromHash(window.location.hash)).toEqual({ ...mine, corners: 'tight' });
    });

    it('says so when the link is broken, and keeps a working skin', () => {
        window.history.replaceState(null, '', '#skin=%7Bnope');
        render(<SkinMaker />);
        expect(screen.getByRole('status')).toHaveTextContent('can read');
        expect(shown()).toEqual(SKINS.field);
    });

    it('takes a typed colour only once it is whole', () => {
        render(<SkinMaker />);
        const accent = screen.getByLabelText('Accent');
        fireEvent.change(accent, { target: { value: '#00' } });
        expect(shown()).toEqual(SKINS.field);
        fireEvent.change(accent, { target: { value: '0047FF' } });
        expect(shown()).toMatchObject({ light: { accent: '#0047ff' }, dark: SKINS.field.dark });
    });

    it('edits the dark colours while showing dark', () => {
        render(<SkinMaker />);
        fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
        expect(document.documentElement).toHaveClass('dark');
        fireEvent.change(screen.getByLabelText('Accent'), { target: { value: '#ff8800' } });
        expect(shown()).toMatchObject({ light: SKINS.field.light, dark: { accent: '#ff8800' } });
    });

    it('will not hand over a skin nobody can read', () => {
        render(<SkinMaker />);
        fireEvent.click(screen.getByRole('radio', { name: 'Light' }));
        fireEvent.change(screen.getByLabelText('Text'), { target: { value: '#dddddd' } });
        expect(screen.getByText('Hard to read')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Copy link' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    });

    it('opens a skin file, and refuses one that is not a skin', async () => {
        render(<SkinMaker />);
        const input = screen.getByLabelText('Open a skin file');
        fireEvent.change(input, { target: { files: [new File([JSON.stringify(mine)], 'a.json')] } });
        await waitFor(() => expect(shown()).toEqual(mine));
        fireEvent.change(input, { target: { files: [new File(['hello'], 'b.json')] } });
        await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('can read'));
        expect(shown()).toEqual(mine);
    });
});
