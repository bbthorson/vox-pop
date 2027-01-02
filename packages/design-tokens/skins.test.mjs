import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { lightTokens, darkTokens } from './dist/tokens.js';
import { SKINS, STATUS, contrast, findSkin, pickSkin, skinColors, skinCss, skinProblems } from './src/skins.mjs';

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

for (const [id, skin] of Object.entries(SKINS)) {
    test(`${id}: all text, controls and fills clear AA in both schemes`, () => {
        assert.deepEqual(skinProblems(skin), []);
        for (const palette of [skin.light, skin.dark ?? skin.light]) {
            assert.deepEqual(unreadable(skinColors(palette, skin.lines)), []);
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
                assert.deepEqual(unreadable(skinColors({ ...base, accent }, lines)), [], `${accent} on ${base.paper}`);
            }
        }
    }
});

test('an ink that does not read is reported', () => {
    const skin = { ...SKINS.field, dark: undefined, light: { ...SKINS.field.light, ink: '#999999' } };
    assert.ok(skinProblems(skin).length > 0);
});

test('a skin cannot carry CSS', () => {
    const bad = '#fff}body{display:none';
    for (const skin of [
        { ...SKINS.field, light: { ...SKINS.field.light, accent: bad } },
        { ...SKINS.field, corners: bad },
        { ...SKINS.field, depth: '__proto__' },
        { ...SKINS.field, fonts: { heading: bad, body: 'archivo' } },
    ]) {
        assert.throws(() => skinCss(skin));
    }
    assert.equal(findSkin('constructor'), null);
    assert.equal(findSkin(null), null);
});

test('a preview beats the saved skin, and unknown ids are ignored', () => {
    assert.equal(pickSkin('field'), 'field');
    assert.equal(pickSkin(null, 'field'), 'field');
    assert.equal(pickSkin('field', 'house'), null);
    assert.equal(pickSkin('field', 'nope'), 'field');
    assert.equal(pickSkin('retired', null), null);
    assert.equal(pickSkin(undefined), null);
});

test('a skin only sets variables that exist', () => {
    const known = `${read('./src/tokens.css')}${read('./src/shape.css')}${read('./src/theme.css')}${read('../../apps/public/src/components/layout/SiteLogo.tsx')}`;
    for (const [, name] of skinCss(SKINS.field).matchAll(/[{;]--([a-z-]+):/g)) {
        assert.ok(known.includes(`--${name}:`) || known.includes(`var(--${name}`), `--${name}`);
    }
});

test('the status colours are the house ones', () => {
    for (const [scheme, tokens] of [['light', lightTokens], ['dark', darkTokens]]) {
        for (const [name, hex] of Object.entries(STATUS[scheme])) assert.equal(hex, hexOf(tokens[name]), `${scheme} ${name}`);
    }
});
