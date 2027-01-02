// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { applyTheme } from './page-theme';

describe('applyTheme', () => {
    afterEach(() => {
        delete document.documentElement.dataset.pageTheme;
        document.head.innerHTML = '';
    });

    it('dresses the page in a page theme we ship', () => {
        applyTheme('field', null);
        expect(document.documentElement.dataset.pageTheme).toBe('');
        expect(document.querySelector('style')?.textContent).toContain('html[data-page-theme]');
    });

    it('lets a preview override the saved page theme', () => {
        applyTheme('field', 'house');
        expect(document.documentElement.dataset.pageTheme).toBeUndefined();
    });

    it('leaves the house look alone for an unknown name', () => {
        applyTheme('constructor', null);
        expect(document.documentElement.dataset.pageTheme).toBeUndefined();
        expect(document.querySelector('style')).toBeNull();
    });
});
