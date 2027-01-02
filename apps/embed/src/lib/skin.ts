import '@fontsource-variable/archivo/standard.css';
import { findSkin, skinCss } from '@vox-pop/design-tokens/skins';

/**
 * Dress the embed in one of our skins. In its own chunk, loaded only when the
 * URL names a skin, so an ordinary embed doesn't pay for it.
 */
export function applySkin(id: string): void {
    const skin = findSkin(id);
    if (!skin) return;
    const style = document.createElement('style');
    style.textContent = skinCss(skin);
    document.head.append(style);
    document.documentElement.dataset.skin = '';
}
