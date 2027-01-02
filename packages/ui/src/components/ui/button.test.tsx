import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button } from './button';

const classesOf = (name: string) => screen.getByRole('button', { name }).className.split(/\s+/);

describe('Button', () => {
    it('takes its shape from the shape tokens', () => {
        render(<Button>Save</Button>);
        expect(classesOf('Save')).toEqual(expect.arrayContaining(['rounded-control', 'shadow-control']));
    });

    it('lets a caller replace the corner, shadow and border width', () => {
        // Needs `cn` to know the token names; otherwise both classes survive and
        // the stylesheet's order decides.
        render(
            <Button variant="outline" className="rounded-full border-0">
                Pill
            </Button>,
        );
        render(<Button className="shadow-none">Flat</Button>);
        expect(classesOf('Pill')).toEqual(expect.arrayContaining(['rounded-full', 'border-0', 'border-input']));
        expect(classesOf('Pill')).not.toContain('rounded-control');
        expect(classesOf('Pill')).not.toContain('border-(length:--control-outline-border)');
        expect(classesOf('Flat')).not.toContain('shadow-control');
    });

    it('is disabled and busy while loading', () => {
        render(<Button isLoading>Send</Button>);
        const button = screen.getByRole('button', { name: 'Send' });
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute('aria-busy', 'true');
    });
});
