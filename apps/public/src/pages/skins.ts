import type { APIRoute } from 'astro';

/**
 * The page theme maker's first address. A real redirect, so the browser carries
 * the link's fragment, which holds the theme, over to the new one.
 */
export const prerender = false;

export const GET: APIRoute = ({ redirect }) => redirect('/page-themes', 308);
