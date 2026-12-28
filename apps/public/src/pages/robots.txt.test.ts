import { describe, expect, it } from 'vitest';
import type { APIContext } from 'astro';
import { GET } from './robots.txt';

describe('robots.txt', () => {
    it('disallows /private/ alongside /api/ and /account', async () => {
        const res = await GET({} as APIContext);
        const text = await res.text();
        expect(text).toContain('Disallow: /api/');
        expect(text).toContain('Disallow: /account');
        expect(text).toContain('Disallow: /private/');
    });
});
