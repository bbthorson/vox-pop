/**
 * The names of the radii and shadows `theme.css` adds to Tailwind, for the `cn`
 * helpers.
 *
 * Same problem as `font-sizes.mjs`: `tailwind-merge` only knows Tailwind's own
 * names. It reads `shadow-control` as a shadow COLOUR and does not know
 * `rounded-control` at all, so a caller's `shadow-none` or `rounded-full` would
 * not replace them and the stylesheet's order would pick the winner.
 *
 * Build-free `.mjs`, for the reason given in `font-sizes.mjs`.
 * `tokens.lockstep.test.mjs` asserts these match `theme.css`.
 */
export const RADIUS_NAMES = ['plate', 'control', 'card'];
export const SHADOW_NAMES = [
    'editorial',
    'control',
    'control-hover',
    'control-active',
    'control-danger',
    'control-danger-hover',
    'control-quiet',
    'card',
    'card-hover',
    'plate',
    'plate-raised',
    'dot',
    'dot-control',
];
