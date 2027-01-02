import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lightTokens, darkTokens } from './dist/tokens.js';
import { PAGE_THEMES, THEME_FONTS, STATUS, contrast, findTheme, parseTheme, pickTheme, themeColors, themeCss, themeProblems } from './src/page-themes.mjs';

const read = (file) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');

function hexOf(fragment) {
    const [h, s, l] = fragment.match(/[\d.]+/g).map(Number);
    const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
    const f = (n) => {
        const k = (n + h / 30) % 12;
        return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`;
}

/** Text and the grounds it lands on, and the ratio it needs. */
function unreadable(colors) {
    const grounds = ['background', 'card', 'muted'];
    const text = ['foreground', 'primary-ink', 'muted-foreground', 'ink-strong', 'ink-muted', 'ink-subtle', 'destructive', 'success', 'warning', 'info'];
    const pairs = [
        ...text.flatMap((t) => grounds.map((g) => [t, g, 4.5])),
        ...grounds.map((g) => ['input', g, 3]),
        // The dot's label sits on its empty face.
        ['ink-subtle', 'dot-empty', 4.5],
        ...['primary', 'accent', 'destructive', 'success', 'warning', 'info'].map((fill) => [`${fill}-foreground`, fill, 4.5]),
    ];
    return pairs.filter(([a, b, min]) => contrast(colors[a], colors[b]) < min).map(([a, b]) => `${a} on ${b}`);
}

for (const [id, theme] of Object.entries(PAGE_THEMES)) {
    test(`${id}: all text, controls and fills clear AA in both schemes`, () => {
        assert.deepEqual(themeProblems(theme), []);
        for (const palette of [theme.light, theme.dark ?? theme.light]) {
            assert.deepEqual(unreadable(themeColors(palette, theme.lines)), []);
        }
    });
}

test('any accent ends up readable when the ink reads on its grounds', () => {
    const grounds = [
        { paper: '#ffffff', surface: '#ffffff', ink: '#1a1a1a' },
        { paper: '#101418', surface: '#1b2026', ink: '#f2f4f6' },
        { paper: '#ffe1ec', surface: '#ffffff', ink: '#3a0018' },
    ];
    for (const base of grounds) {
        for (const accent of ['#e8ff00', '#0047ff', '#808080', '#ff3b30', '#000000', '#ffffff']) {
            for (const lines of ['soft', 'ink']) {
                assert.deepEqual(unreadable(themeColors({ ...base, accent }, lines)), [], `${accent} on ${base.paper}`);
            }
        }
    }
});

test('an ink that does not read is reported', () => {
    const theme = { ...PAGE_THEMES.field, dark: undefined, light: { ...PAGE_THEMES.field.light, ink: '#999999' } };
    assert.ok(themeProblems(theme).length > 0);
});

test('a page theme cannot carry CSS', () => {
    const bad = '#fff}body{display:none';
    for (const theme of [
        { ...PAGE_THEMES.field, light: { ...PAGE_THEMES.field.light, accent: bad } },
        { ...PAGE_THEMES.field, corners: bad },
        { ...PAGE_THEMES.field, depth: '__proto__' },
        { ...PAGE_THEMES.field, fonts: { heading: bad, body: 'archivo' } },
    ]) {
        assert.throws(() => themeCss(theme));
    }
    assert.equal(findTheme('constructor'), null);
    assert.equal(findTheme(null), null);
});

test('a page theme from outside keeps only what a page theme holds', () => {
    const { field } = PAGE_THEMES;
    assert.deepEqual(parseTheme(JSON.parse(JSON.stringify(field))), field);
    const extra = parseTheme({ ...field, css: 'x', light: { ...field.light, css: 'x' }, name: `  ${'n'.repeat(99)}` });
    assert.deepEqual(extra, { ...field, name: 'n'.repeat(40) });
    assert.equal(parseTheme({ ...field, name: 3 }).name, 'Untitled');
    assert.equal('dark' in parseTheme({ ...field, dark: undefined }), false);
    for (const bad of [null, 'field', [], {}, { ...field, light: null }, { ...field, dark: {} }, { ...field, corners: 'x' }, { ...field, fonts: { heading: 'rubik', body: 'rubik' } }]) {
        assert.equal(parseTheme(bad), null);
    }
});

test('a page theme can dress one element, leaving the page alone', () => {
    const selectors = [...themeCss(PAGE_THEMES.field, '#box').matchAll(/([^{}]+)\{/g)].map(([, s]) => s);
    assert.deepEqual(selectors, ['html #box', 'html.dark #box']);
});

test('every font has its share card file', () => {
    for (const font of [...Object.values(THEME_FONTS.heading), ...Object.values(THEME_FONTS.body)]) {
        assert.ok(existsSync(fileURLToPath(new URL(`../../apps/public/public${font.card.path}`, import.meta.url))), font.card.path);
    }
});

test('a preview beats the saved page theme, and unknown ids are ignored', () => {
    assert.equal(pickTheme('field'), 'field');
    assert.equal(pickTheme(null, 'field'), 'field');
    assert.equal(pickTheme('field', 'house'), null);
    assert.equal(pickTheme('field', 'nope'), 'field');
    assert.equal(pickTheme('retired', null), null);
    assert.equal(pickTheme(undefined), null);
});

test('a page theme only sets variables that exist', () => {
    const known = `${read('./src/tokens.css')}${read('./src/shape.css')}${read('./src/theme.css')}${read('../../apps/public/src/components/layout/SiteLogo.tsx')}`;
    for (const [, name] of themeCss(PAGE_THEMES.field).matchAll(/[{;]--([a-z-]+):/g)) {
        assert.ok(known.includes(`--${name}:`) || known.includes(`var(--${name}`), `--${name}`);
    }
});

test('the status colours are the house ones', () => {
    for (const [scheme, tokens] of [['light', lightTokens], ['dark', darkTokens]]) {
        for (const [name, hex] of Object.entries(STATUS[scheme])) assert.equal(hex, hexOf(tokens[name]), `${scheme} ${name}`);
    }
});
