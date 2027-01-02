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

    it('gives an empty dot the same outline and shadow as a filled one, on a sunken face', () => {
        const filled = classesOf(<DotMark variant="filled" />);
        const empty = classesOf(<DotMark variant="empty" />);
        expect(empty).toContain('bg-dot-empty');
        expect(empty.filter((c) => c !== 'bg-dot-empty')).toEqual(
            filled.filter((c) => c !== 'bg-surface-raised' && !c.startsWith('has-[[data-progress]]')),
        );
    });

    it('keeps a ring at full strength, because it means "your turn"', () => {
        expect(classesOf(<DotMark variant="ring" />)).toContain('border-primary-ink');
    });

    it('lets a small dot drop the shadow', () => {
        expect(classesOf(<DotMark size={6} className="shadow-none" />)).not.toContain('shadow-dot');
    });
});
