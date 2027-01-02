/**
 * Page themes: whole looks for the prompt page, the embed and the share card.
 *
 * A page theme is plain data: four colours per scheme, two fonts and three named
 * choices of shape. Everything else is worked out here, so a page theme is small
 * enough for a person to make and can be stored as JSON. It can't carry CSS:
 * colours must be `#rrggbb`, and every other value has to name an entry in one of
 * the lists below. `themeCss` throws on anything else, so a page theme that came from a
 * user is safe to put in a page.
 *
 * Contrast is handled, not trusted. Text that isn't the page theme's own ink is moved
 * towards that ink until it clears 4.5:1, and an accent too pale to read as text
 * (a yellow on paper) stays a fill while the ink takes over links and outlines.
 * What can't be fixed that way, an ink that doesn't read on its own ground, is
 * reported by `themeProblems`.
 *
 * The house look is not a page theme. No page theme means no `data-page-theme` and no extra CSS.
 *
 * Build-free `.mjs`, for the reason given in `classes.mjs`; the embed's Vite dev
 * server also serves it straight to the browser.
 */

/**
 * Fonts a page theme may name, by what they can do: Arvo has no light weights for body
 * text and Rubik's headings would need a bold file we don't ship. Each app loads
 * the files for the ones it offers. `variation` drives width on a variable face;
 * `voice` is the weight and width of the quietest and loudest caption words (the
 * house ones when absent); `card` is the static file the share card draws with,
 * from apps/public's `public/fonts`.
 *
 * The Rubik family has two names because apps/public loads the variable face and
 * apps/embed the static one.
 */
export const THEME_FONTS = {
    heading: {
        archivo: {
            label: 'Archivo Condensed',
            family: "'Archivo Variable', system-ui, sans-serif",
            variation: "'wdth' 75",
            card: { name: 'Archivo', path: '/fonts/Archivo-CondensedBold.ttf' },
        },
        arvo: {
            label: 'Arvo',
            family: "'Arvo', Georgia, serif",
            card: { name: 'Arvo', path: '/fonts/Arvo-Bold.ttf' },
        },
    },
    body: {
        archivo: {
            label: 'Archivo',
            family: "'Archivo Variable', system-ui, sans-serif",
            voice: { weight: [300, 800], width: [75, 112] },
            card: { name: 'Archivo', path: '/fonts/Archivo-Regular.ttf' },
        },
        rubik: {
            label: 'Rubik',
            family: "'Rubik Variable', 'Rubik', system-ui, sans-serif",
            card: { name: 'Rubik', path: '/fonts/Rubik-Regular.ttf' },
        },
    },
};

const CORNERS = { rounded: null, tight: '10px', square: '0px' };

/** `soft` keeps the house shadows, `offset` is a hard drop in ink. */
const DEPTHS = {
    soft: null,
    flat: () => 'none',
    offset: (px, color = 'ink-strong') => `${px}px ${px}px 0 hsl(var(--${color}))`,
};

/** `soft` keeps the house hairlines, `ink` outlines everything in the ink. */
const LINES = { soft: null, ink: '1.5px' };

/** The page themes we ship. */
export const PAGE_THEMES = {
    field: {
        name: 'Field Deck',
        light: { paper: '#fffdf3', surface: '#fffdf3', ink: '#12110d', accent: '#e8ff00' },
        dark: { paper: '#12110d', surface: '#1d1b15', ink: '#fffdf3', accent: '#e8ff00' },
        fonts: { heading: 'archivo', body: 'archivo' },
        corners: 'tight',
        lines: 'ink',
        depth: 'offset',
    },
};

/** The shipped page theme with this id, or null. Safe on any string, such as a query parameter. */
export function findTheme(id) {
    return typeof id === 'string' && Object.hasOwn(PAGE_THEMES, id) ? PAGE_THEMES[id] : null;
}

/**
 * The id of the page theme to draw, or null for the house look. `preview` (the page's
 * `?theme=`) beats the creator's `saved` choice, and `house` previews no page theme.
 * An id we don't know, or no longer ship, is ignored.
 */
export function pickTheme(saved, preview) {
    if (preview === 'house') return null;
    return [preview, saved].find((id) => findTheme(id)) ?? null;
}

/* ── Colour ─────────────────────────────────────────────────────────────── */

function rgb(hex) {
    if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) throw new Error('Theme colours must be #rrggbb');
    return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

const toHex = (channels) => `#${channels.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

/** `amount` of `b` mixed into `a`, 0 to 1. */
function mix(a, b, amount) {
    const to = rgb(b);
    return toHex(rgb(a).map((c, i) => c + (to[i] - c) * amount));
}

function luminance(hex) {
    const [r, g, b] = rgb(hex).map((c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two `#rrggbb` colours. */
export function contrast(a, b) {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
}

const worst = (color, grounds) => Math.min(...grounds.map((ground) => contrast(color, ground)));

/** Move `color` towards `ink` in small steps until it reads at `ratio` on every ground. */
function readable(color, ink, grounds, ratio) {
    for (let amount = 0; amount < 1; amount += 0.04) {
        const candidate = mix(color, ink, amount);
        if (worst(candidate, grounds) >= ratio) return candidate;
    }
    return ink;
}

/** Whichever candidate reads best on `fill`; black or white if none clears 4.5:1. */
function textOn(fill, candidates) {
    const best = (list) => list.reduce((a, b) => (contrast(b, fill) > contrast(a, fill) ? b : a));
    const own = best(candidates);
    return contrast(own, fill) >= 4.5 ? own : best([own, '#000000', '#ffffff']);
}

/**
 * The house status colours, as hex. Red must still mean "wrong" in every page theme, so
 * these are ours, moved towards the page theme's ink only as far as its ground needs.
 * `page-themes.test.mjs` asserts they match `tokens.ts`.
 */
export const STATUS = {
    light: { destructive: '#b81e1e', success: '#0c6e64', warning: '#9a5404', info: '#0e69aa' },
    dark: { destructive: '#f36868', success: '#41c8b1', warning: '#f6aa28', info: '#2bb3f3' },
};

/** Every colour a themed page uses, as `#rrggbb`, worked out from its four. */
export function themeColors(palette, lines = 'soft') {
    const { paper, surface, ink, accent } = palette;
    const sunken = mix(paper, ink, 0.07);
    const grounds = [paper, surface, sunken];
    const accentInk = worst(accent, grounds) >= 4.5 ? accent : ink;
    const status = STATUS[luminance(paper) > 0.18 ? 'light' : 'dark'];
    const rule = lines === 'ink' ? ink : mix(paper, ink, 0.22);
    const colors = {
        background: paper,
        foreground: ink,
        card: surface,
        'card-foreground': ink,
        popover: surface,
        'popover-foreground': ink,
        primary: accent,
        'primary-foreground': textOn(accent, [ink, paper]),
        'primary-ink': accentInk,
        secondary: sunken,
        'secondary-foreground': ink,
        muted: sunken,
        'muted-foreground': readable(mix(ink, paper, 0.3), ink, grounds, 4.5),
        accent,
        'accent-foreground': textOn(accent, [ink, paper]),
        border: lines === 'ink' ? ink : mix(paper, ink, 0.14),
        input: lines === 'ink' ? ink : readable(mix(paper, ink, 0.4), ink, grounds, 3),
        ring: accentInk,
        'surface-raised': surface,
        'surface-sunken': sunken,
        // Darker than the page in both schemes, so an empty dot reads as a hollow.
        'dot-empty': luminance(paper) > 0.18 ? sunken : mix(paper, '#000000', 0.5),
        'ink-strong': ink,
        'ink-muted': readable(mix(ink, paper, 0.25), ink, grounds, 4.5),
        'ink-subtle': readable(mix(ink, paper, 0.42), ink, grounds, 4.5),
        'accent-warm': accentInk,
        rule,
    };
    for (const [name, value] of Object.entries(status)) {
        colors[name] = readable(value, ink, grounds, 4.5);
        colors[`${name}-foreground`] = textOn(colors[name], [paper, ink]);
    }
    return colors;
}

/** `#rrggbb` as the bare `H S% L%` the tokens hold. */
function hslFragment(hex) {
    const [r, g, b] = rgb(hex).map((c) => c / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const d = max - min;
    const l = (max + min) / 2;
    const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
    let h = 0;
    if (d !== 0) {
        if (max === r) h = ((g - b) / d + 6) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
    }
    const n = (v) => Number(v.toFixed(2));
    return `${n(h * 60)} ${n(s * 100)}% ${n(l * 100)}%`;
}

/* ── CSS ────────────────────────────────────────────────────────────────── */

function pick(list, key, what) {
    if (typeof key !== 'string' || !Object.hasOwn(list, key)) throw new Error(`Unknown theme ${what}`);
    return list[key];
}

const block = (selector, vars) =>
    `${selector}{${Object.entries(vars).map(([name, value]) => `--${name}:${value}`).join(';')}}`;

const colorVars = (palette, lines) =>
    Object.fromEntries(Object.entries(themeColors(palette, lines)).map(([name, hex]) => [name, hslFragment(hex)]));

function shapeVars(theme) {
    const corner = pick(CORNERS, theme.corners, 'corners');
    const line = pick(LINES, theme.lines, 'lines');
    const depth = pick(DEPTHS, theme.depth, 'depth');
    const heading = pick(THEME_FONTS.heading, theme.fonts?.heading, 'heading font');
    const body = pick(THEME_FONTS.body, theme.fonts?.body, 'body font');
    return {
        'font-arvo': heading.family,
        'font-rubik': body.family,
        'heading-variation': heading.variation ?? 'normal',
        ...(body.voice && {
            'voice-weight-quiet': body.voice.weight[0],
            'voice-weight-loud': body.voice.weight[1],
            'voice-width-quiet': body.voice.width[0],
            'voice-width-loud': body.voice.width[1],
        }),
        ...(corner && { radius: corner, 'radius-plate': corner, 'radius-control': corner, 'radius-card': corner }),
        // The header's logo (apps/public SiteHeader) wears the page theme too.
        'logo-tile': 'hsl(var(--primary))',
        'logo-dots': 'hsl(var(--primary-foreground))',
        ...(line && {
            'logo-edge': 'hsl(var(--primary-ink))',
            'control-fill-border': line,
            'control-outline-border': line,
            'card-border': line,
            'plate-border': line,
            'plate-border-strong': line,
            'dot-border': '2.5px',
            'dot-filled-edge': '100%',
            'dot-string': '2.5px',
        }),
        ...(depth && {
            'shadow-control': depth(3),
            'shadow-control-hover': depth(4),
            'shadow-control-active': depth(1),
            'shadow-control-danger': depth(3),
            'shadow-control-danger-hover': depth(4),
            'shadow-control-quiet': 'none',
            'shadow-card': depth(4),
            'shadow-card-hover': depth(5),
            'shadow-editorial': depth(4),
            'shadow-plate': depth(4),
            'shadow-plate-raised': depth(6),
            // The dots are outlined in the accent's ink, so their shadow is too.
            'shadow-dot': depth(5, 'primary-ink'),
            'shadow-dot-control': depth(3, 'primary-ink'),
            'drop-shadow-dot-glyph': '0 0 0 #0000',
        }),
    };
}

/**
 * The stylesheet for a page theme. Put it in the page and set `data-page-theme` on `<html>`.
 *
 * Each rule names `.theme-editorial` as well as the root, because the register
 * sets the same variables on a nested element and would win there. A page theme with no
 * `dark` looks the same in both schemes.
 *
 * `within` dresses one element instead of the page, for the page theme maker's preview.
 * It goes into the stylesheet as it is, so it must be a selector from our own code,
 * specific enough to beat the register's classes, such as an id.
 */
export function themeCss(theme, within) {
    const scope = (root) => (within ? `${root} ${within}` : `${root}[data-page-theme],${root}[data-page-theme] .theme-editorial`);
    const light = block(scope('html'), { ...colorVars(theme.light, theme.lines), ...shapeVars(theme) });
    if (!theme.dark) return light;
    return light + block(scope('html.dark'), colorVars(theme.dark, theme.lines));
}

export const THEME_NAME_MAX = 40;

/**
 * A page theme from outside (a file, a link, someone's repo), or null if it isn't one.
 * Returns a new object holding only the fields we know, so nothing extra rides
 * along. It can still be hard to read: check `themeProblems` before offering it.
 */
export function parseTheme(value) {
    if (typeof value !== 'object' || value === null) return null;
    const palette = (from) => {
        const { paper, surface, ink, accent } = from;
        return { paper, surface, ink, accent };
    };
    try {
        const theme = {
            name: (typeof value.name === 'string' && value.name.trim().slice(0, THEME_NAME_MAX)) || 'Untitled',
            light: palette(value.light),
            ...(value.dark && { dark: palette(value.dark) }),
            fonts: { heading: value.fonts.heading, body: value.fonts.body },
            corners: value.corners,
            lines: value.lines,
            depth: value.depth,
        };
        themeCss(theme);
        return theme;
    } catch {
        return null;
    }
}

/** What is wrong with a page theme's colours that can't be worked around, in words. Empty when it's fine. */
export function themeProblems(theme) {
    const problems = [];
    for (const scheme of ['light', 'dark']) {
        const palette = theme[scheme];
        if (!palette) continue;
        const c = themeColors(palette, theme.lines);
        for (const [what, ground] of [['the page', c.background], ['a card', c.card], ['a shaded area', c.muted]]) {
            // 7, not 4.5: softer text is made by mixing the ink with the page, and needs the room.
            if (contrast(palette.ink, ground) < 7) problems.push(`${scheme}: the ink is too close to ${what}`);
        }
    }
    return problems;
}
