import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { DotMark } from './DotMark';

const classesOf = (ui: React.ReactElement) =>
    (render(ui).container.firstElementChild as HTMLElement).className.split(/\s+/);

describe('DotMark', () => {
    it('draws its outline and shadow from the shape tokens, and stays a circle', () => {
        expect(classesOf(<DotMark variant="filled" />)).toEqual(
            expect.arrayContaining([
                'rounded-full',
                'border-(length:--dot-border)',
                'border-primary-ink/(--dot-filled-edge)',
                'shadow-dot',
            ]),
        );
    });

    it('keeps a ring at full strength, because it means "your turn"', () => {
        expect(classesOf(<DotMark variant="ring" />)).toContain('border-primary-ink');
    });

    it('lets a small dot drop the shadow', () => {
        expect(classesOf(<DotMark size={6} className="shadow-none" />)).not.toContain('shadow-dot');
    });
});
