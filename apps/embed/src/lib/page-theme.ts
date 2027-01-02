import '@fontsource-variable/archivo/standard.css';
import { findTheme, pickTheme, themeCss } from '@vox-pop/design-tokens/page-themes';

/** Dress the embed in the creator's page theme, or the previewed one. Safe to call twice. */
export function applyTheme(saved: string | null | undefined, preview: string | null): void {
    const theme = findTheme(pickTheme(saved, preview));
    if (!theme || document.documentElement.dataset.pageTheme !== undefined) return;
    const style = document.createElement('style');
    style.textContent = themeCss(theme);
    document.head.append(style);
    document.documentElement.dataset.pageTheme = '';
}
