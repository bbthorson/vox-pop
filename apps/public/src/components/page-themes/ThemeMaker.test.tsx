import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PAGE_THEMES, type PageTheme } from '@vox-pop/design-tokens/page-themes';
import { themeFromHash, themeToHash } from '@/lib/theme-link';
import { ThemeMaker } from './ThemeMaker';

// The preview has its own parts' tests; here only the page theme it is given matters.
vi.mock('./ThemePreview', () => ({ ThemePreview: ({ theme }: { theme: PageTheme }) => <pre data-testid="theme">{JSON.stringify(theme)}</pre> }));

const shown = (): unknown => JSON.parse(screen.getByTestId('theme').textContent ?? '');
const mine: PageTheme = { ...PAGE_THEMES.field, name: 'Ça & 100%', corners: 'square' };

describe('ThemeMaker', () => {
    beforeEach(() => {
        window.history.replaceState(null, '', '/page-themes');
        document.documentElement.classList.remove('dark');
    });

    it('opens the page theme in the link, and keeps the link up to date', () => {
        window.history.replaceState(null, '', themeToHash(mine));
        render(<ThemeMaker />);
        expect(shown()).toEqual(mine);

        fireEvent.click(screen.getByRole('radio', { name: 'Tight' }));
        expect(shown()).toEqual({ ...mine, corners: 'tight' });
        expect(themeFromHash(window.location.hash)).toEqual({ ...mine, corners: 'tight' });
    });

    it('still opens a link from when themes were called skins', () => {
        window.history.replaceState(null, '', themeToHash(mine).replace('#theme=', '#skin='));
        render(<ThemeMaker />);
        expect(shown()).toEqual(mine);
    });

    it('says so when the link is broken, and keeps a working page theme', () => {
        window.history.replaceState(null, '', '#theme=%7Bnope');
        render(<ThemeMaker />);
        expect(screen.getByRole('status')).toHaveTextContent('can read');
        expect(shown()).toEqual(PAGE_THEMES.field);
    });

    it('takes a typed colour only once it is whole', () => {
        render(<ThemeMaker />);
        const accent = screen.getByLabelText('Accent');
        fireEvent.change(accent, { target: { value: '#00' } });
        expect(shown()).toEqual(PAGE_THEMES.field);
        fireEvent.change(accent, { target: { value: '0047FF' } });
        expect(shown()).toMatchObject({ light: { accent: '#0047ff' }, dark: PAGE_THEMES.field.dark });
    });

    it('edits the dark colours while showing dark', () => {
        render(<ThemeMaker />);
        fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
        expect(document.documentElement).toHaveClass('dark');
        fireEvent.change(screen.getByLabelText('Accent'), { target: { value: '#ff8800' } });
        expect(shown()).toMatchObject({ light: PAGE_THEMES.field.light, dark: { accent: '#ff8800' } });
    });

    it('will not hand over a page theme nobody can read', () => {
        render(<ThemeMaker />);
        fireEvent.click(screen.getByRole('radio', { name: 'Light' }));
        fireEvent.change(screen.getByLabelText('Text'), { target: { value: '#dddddd' } });
        expect(screen.getByText('Hard to read')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Copy link' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    });

    it('opens a page theme file, and refuses one that is not a page theme', async () => {
        render(<ThemeMaker />);
        const input = screen.getByLabelText('Open a theme file');
        fireEvent.change(input, { target: { files: [new File([JSON.stringify(mine)], 'a.json')] } });
        await waitFor(() => expect(shown()).toEqual(mine));
        fireEvent.change(input, { target: { files: [new File(['hello'], 'b.json')] } });
        await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('can read'));
        expect(shown()).toEqual(mine);
    });
});
