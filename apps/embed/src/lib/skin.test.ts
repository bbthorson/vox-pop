// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { applySkin } from './skin';

describe('applySkin', () => {
    afterEach(() => {
        delete document.documentElement.dataset.skin;
        document.head.innerHTML = '';
    });

    it('dresses the page in a skin we ship', () => {
        applySkin('field', null);
        expect(document.documentElement.dataset.skin).toBe('');
        expect(document.querySelector('style')?.textContent).toContain('html[data-skin]');
    });

    it('lets a preview override the saved skin', () => {
        applySkin('field', 'house');
        expect(document.documentElement.dataset.skin).toBeUndefined();
    });

    it('leaves the house look alone for an unknown name', () => {
        applySkin('constructor', null);
        expect(document.documentElement.dataset.skin).toBeUndefined();
        expect(document.querySelector('style')).toBeNull();
    });
});
