import '@fontsource-variable/archivo/standard.css';
import { findSkin, pickSkin, skinCss } from '@vox-pop/design-tokens/skins';

/** Dress the embed in the creator's skin, or the previewed one. Safe to call twice. */
export function applySkin(saved: string | null | undefined, preview: string | null): void {
    const skin = findSkin(pickSkin(saved, preview));
    if (!skin || document.documentElement.dataset.skin !== undefined) return;
    const style = document.createElement('style');
    style.textContent = skinCss(skin);
    document.head.append(style);
    document.documentElement.dataset.skin = '';
}
